import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { branchFrom, onModsRow } from './register'

const text = (node: unknown): string[] => {
  if (typeof node !== 'object' || node === null) return []
  const n = node as { type?: string; children?: unknown[] }
  if (n.type === 'Text') return (n.children ?? []).filter(c => typeof c === 'string') as string[]
  return (n.children ?? []).flatMap(text)
}

const drawFooter = (on: On) =>
  on('ui.render', { component: 'PromptHint' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.hint}</Text>
  })

const footer = async ($: Engine) => {
  const ui = await $.ui.mount({ plugin: 'git-branch', surface: 'terminal', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: 'focus' } })
  const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()

  return rows
}

const ran = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

test('the branch shows and follows a checkout', async ($, on) => {
  drawFooter(on)
  let current = 'main'
  on('process.run', (_, e) => (e.argv.includes('symbolic-ref') ? ran(0, `${current}\n`) : ran(1, '')))
  on('tool.call', () => ({ result: {} }))
  on('session.start', () => ({ cwd: '/repo' }))

  await $.session.start({ cwd: '/repo' } as never)
  expect(await footer($)).toEqual(['focus', '⎇ main'])

  current = 'feature/footer'
  await $.tool.call({ tool: 'Bash', command: 'git checkout feature/footer' })
  expect(await footer($)).toEqual(['focus', '⎇ feature/footer'])
})

test('a detached HEAD shows its commit; no repository shows nothing', () => {
  expect(branchFrom(0, 'abc1234\n')).toBe('abc1234')
  expect(branchFrom(128, '')).toBe(null)
  expect(branchFrom(0, '  ')).toBe(null)
})

test('the branch sits left of the session name', () => {
  const native = { type: 'Text', children: ['focus'] }
  const drawn = onModsRow(onModsRow(native as never, 'my session', 'right', 0), '⎇ main', 'right', -1)
  expect(text(drawn)).toEqual(['focus', '⎇ main', 'my session'])
})
