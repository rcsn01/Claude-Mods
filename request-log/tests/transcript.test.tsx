import { expect, test } from 'claude-code/testing'

const ok = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

test('the system prompt and tool schemas come from the transcript', async ($, on) => {
  let now = Date.parse('2026-11-27T05:00:00.000Z')
  const written: Record<string, string> = {}
  const transcript = '/home/me/.claude/projects/-repo/sess-1.jsonl'
  const apiRequest = JSON.stringify({
    type: 'api-request',
    timestamp: '2026-11-27T05:00:01.000Z',
    querySource: 'repl_main_thread',
    shapeHash: 'abc123',
    params: { model: 'claude-opus-5-5', max_tokens: 128000 },
    cacheControl: [{ path: ['system', 1], value: { type: 'ephemeral', ttl: '1h' } }],
  })
  const shape = JSON.stringify({
    type: 'api-request-shape',
    shapeHash: 'abc123',
    shape: {
      system: [{ type: 'text', text: 'header' }, { type: 'text', text: 'You are an agent.' }],
      tools: [{ name: 'Bash', description: 'Runs commands', input_schema: { type: 'object', properties: { command: { type: 'string' } } } }],
    },
  })

  on('clock.now', () => ({ value: (now += 1000) }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } as never }))
  on('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] as never }))
  on('process.run', (_, e) => {
    const [cmd] = e.argv
    if (cmd === '/usr/bin/printenv') return ok('/home/me\n')
    if (cmd === '/usr/bin/tail') return ok(`{"type":"user"}\n${apiRequest}\n`)
    if (cmd === '/usr/bin/grep') return ok(`${shape}\n`)
    return ok('')
  })
  on('fs.list', () => ({ value: [{ name: '-repo', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }))
  on('fs.exists', (_, e) => ({ value: e.path === transcript }))
  on('fs.write', (_, e) => {
    written[e.path] = e.text
    return { value: undefined }
  })
  on('turn.step', async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'hello',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: 'claude-opus-5-5', input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    }
  })

  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })) {
    // drain
  }

  const detail = written['/home/me/.claude/request-log/sess-1/req/1.js'] ?? ''
  expect(detail).toContain('"source":"transcript"')
  expect(detail).toContain('"max_tokens":128000')
  const sys = Object.entries(written).find(([p]) => p.includes('/parts/system-'))?.[1] ?? ''
  expect(sys).toContain('You are an agent.')
  expect(sys).toContain('cache ephemeral 1h')
  const tools = Object.entries(written).find(([p]) => p.includes('/parts/tools-'))?.[1] ?? ''
  expect(tools).toContain('"input_schema"')
})
