import { expect, test } from 'claude-code/testing'

import { matchPhase, parseScript } from '../hooks/register'

const written: Record<string, string> = {}
const files: Record<string, string> = {}

/** lets the module's writes finish */
const settle = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}

type On = Parameters<Parameters<typeof test>[1]>[1]
const seed = (on: On) => {
  let now = 1_700_000_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('process.run', (_, e) => ({
    value: { exitCode: 0, stdout: (e.argv as string[])[0] === '/usr/bin/printenv' ? '/home/me\n' : '', stderr: '',
             isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.cwd', () => ({ value: '/home/me/proj' }))
  on('fs.write', (_, e) => {
    written[e.path] = e.text
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    if (e.path in files) return { value: files[e.path]! }
    throw new Error(`no file ${e.path}`)
  })
  on('fs.list', () => ({ value: [] }))
}

type Data = { runs: { runId: string; name: string; status: string; def?: { phases: { title: string }[]; via?: string };
  agents: { label: string; phase: string; status: string; answer?: string }[] }[] }
const data = (): Data => {
  const t = written['/home/me/.claude/workflow-dashboard/sess-1/data.js'] ?? ''
  if (!t) throw new Error('no data.js yet; written: ' + Object.keys(written).join(', '))
  return JSON.parse(t.replace(/^window\.__workflowDashboard\(/, '').replace(/\);\s*$/, ''))
}

const REVIEW = `export const meta = {
  name: 'review-changes',
  description: "Review changed files across dimensions, verify each finding",
  phases: [{ title: 'Review' }, { title: 'Verify', detail: 'one skeptic per finding tries to refute it' },
           { title: 'Report', detail: 'node report.js writes the summary' }],
}
const x = await agent('...', { label: 'review:bugs' })`

const WRAPPER = `export const meta = { name: 'nightly', description: 'Runs the review', phases: [] }
return await workflow({ scriptPath: '/home/me/proj/.claude/workflows/review.js' }, args)`

test('an agent goes under the phase its label names', () => {
  const phases = parseScript(REVIEW, '/x/review.js')!.phases
  expect(matchPhase('review:bugs', phases)).toBe('Review')
  expect(matchPhase('Verify 3', phases)).toBe('Verify')
  expect(matchPhase('report', phases)).toBe('Report')
  expect(matchPhase('something else', phases)).toBe('')
  expect(matchPhase('find:list', [{ title: 'Find', detail: '', kind: 'script' }])).toBe('Find')
})

test('a script says its name, description and steps, whichever quotes it uses', () => {
  const d = parseScript(REVIEW, '/x/review.js')!
  expect(d.name).toBe('review-changes')
  expect(d.description).toBe('Review changed files across dimensions, verify each finding')
  expect(d.phases.map(p => `${p.title}:${p.kind}`).join(',')).toBe('Review:agents,Verify:agents,Report:script')
  const w = parseScript(WRAPPER, '/x/nightly.js')!
  expect(w.phases.length).toBe(0)
  expect(w.childPath).toBe('/home/me/proj/.claude/workflows/review.js')
  expect(parseScript('const x = 1', '/x/none.js')).toBe(undefined)
})

test('any workflow run: its steps come from its script, its agents go under them, and its notification ends it', async ($, on) => {
  files['/sess/scripts/nightly.js'] = WRAPPER
  files['/home/me/proj/.claude/workflows/review.js'] = REVIEW
  seed(on)
  on('tool.call', () => ({
    result: { status: 'async_launched', taskId: 'task-9', runId: 'wf_abc123', workflowName: 'nightly',
              scriptPath: '/sess/scripts/nightly.js' } as never,
  }))
  on('agent.spawn', () => ({ agentId: 'ag-1', model: 'claude-opus-5-5' }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.tool.call({ tool: 'Workflow', name: 'nightly', args: { since: '7d' } } as never)
  await settle()
  let d = data()
  expect(d.runs[0]?.name).toBe('nightly')
  expect(d.runs[0]?.def?.via).toBe('review-changes')
  expect(d.runs[0]?.def?.phases.map(p => p.title).join(',')).toBe('Review,Verify,Report')

  await $.agent.spawn({ prompt: 'Find bugs in the diff', description: 'review:bugs',
                        workflow: { runId: 'wf_abc123', agentIndex: 1 } } as never)
  await settle()
  d = data()
  expect(d.runs[0]?.agents[0]?.phase).toBe('Review')
  expect(d.runs[0]?.agents[0]?.status).toBe('running')

  await $.turn.complete({ answer: 'found 2 bugs', durationMs: 5, isAborted: false, turnId: 't', agentId: 'ag-1', reason: 'answer' } as never)
  await settle()
  expect(data().runs[0]?.agents[0]?.status).toBe('done')
  expect(data().runs[0]?.agents[0]?.answer).toBe('found 2 bugs')

  await $.prompt.submit({ text: '<task-notification><task-id>task-9</task-id><status>completed</status></task-notification>',
                          origin: { kind: 'task-notification' } } as never)
  await settle()
  expect(data().runs[0]?.status).toBe('completed')
})

test('an inline script with no file still gets its steps', async ($, on) => {
  seed(on)
  on('tool.call', () => ({ result: { status: 'async_launched', taskId: 'task-1', runId: 'wf_inline' } as never }))
  await $.tool.call({ tool: 'Workflow', script: REVIEW } as never)
  await settle()
  const run = data().runs.find(r => r.runId === 'wf_inline')!
  expect(run.name).toBe('review-changes')
  expect(run.def?.phases.length).toBe(3)
})
