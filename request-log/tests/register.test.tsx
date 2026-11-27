import { expect, test } from 'claude-code/testing'

test('a model request lands in the dashboard data file', async ($, on) => {
  let now = 1_700_000_000_000
  const written: Record<string, string> = {}
  on('clock.now', () => ({ value: (now += 1500) }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: '/home/me\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0.0123 } } as never,
  }))
  on('session.messages', () => ({
    value: [
      { role: 'user', content: [{ type: 'text', text: 'ping' }] },
    ] as never,
  }))
  on('fs.write', (_, e) => {
    written[e.path] = e.text
    return { value: undefined }
  })
  // Stands in for the engine's own response to the request.
  on('turn.step', async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'hi',
      toolUses: [],
      stopReason: 'end_turn',
      usage: {
        model: 'claude-opus-5-5',
        input_tokens: 12,
        output_tokens: 34,
        cache_read_input_tokens: 9000,
        cache_creation_input_tokens: 1000,
      },
    }
  })

  on('prompt.compose', () => ({
    sections: [{ id: 'intro', scope: 'shared', text: 'You are Claude Code.' }],
  }))
  on('tool.describe', (_, e) => ({ description: `desc of ${e.tool}` }))
  await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: ['Bash'], outputStyle: null, traits: [] })
  await $.tool.describe({ tool: 'Bash', description: 'raw', provider: { plugin: 'engine', tier: 'core' } } as never)

  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })) {
    // drain
  }
  const detail = written['/home/me/.claude/request-log/sess-1/req/1.js']
  expect(detail).toContain('"answer":"hi"')
  expect(detail).toContain('"conv":"main-0"')
  expect(detail).toContain('"total":1')
  expect(written['/home/me/.claude/request-log/sess-1/conv/main-0.js']).toContain('"text":"ping"')
  expect(detail).toContain('"seq":1')
  const partFiles = Object.keys(written).filter(p => p.includes('/parts/'))
  const sys = partFiles.find(p => p.includes('/parts/system-'))
  const tools = partFiles.find(p => p.includes('/parts/tools-'))
  expect(written[sys ?? '']).toContain('You are Claude Code.')
  expect(written[tools ?? '']).toContain('desc of Bash')
  expect(detail).toContain('"system":"system-')
  const data = written['/home/me/.claude/request-log/sess-1/data.js']
  expect(data).toContain('"cacheRead":9000')
  expect(data).toContain('"output":34')
  expect(data).toContain('"costUsd":0.0123')
})
