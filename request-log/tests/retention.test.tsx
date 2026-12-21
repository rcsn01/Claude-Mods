import { expect, test } from 'claude-code/testing'

const ok = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
const file = (name: string, mtimeMs = 0) => ({ name, kind: 'file' as const, size: 1, mtimeMs, isLink: false })
const dir = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })

const ROOT = '/home/me/.claude/request-log'
const OLD = '11111111-1111-1111-1111-111111111111'
const FRESH = '22222222-2222-2222-2222-222222222222'
const DAY = 24 * 60 * 60 * 1000

const answer = async function* (_: unknown, e: { turnId: string; index: number }) {
  return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' }
}

test('a growing conversation rewrites only the chunk that changed', async ($, on) => {
  const writes: string[] = []
  let count = 41
  on('clock.now', () => ({ value: 1_700_000_000_000 }))
  on('process.run', () => ok('/home/me\n'))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } as never }))
  on('session.messages', () => ({
    value: Array.from({ length: count }, (_, i) => ({ role: 'user', content: [{ type: 'text', text: `m${i}` }] })) as never,
  }))
  on('fs.write', (_, e) => {
    writes.push(e.path)
    return { value: undefined }
  })
  on('turn.step', answer as never)

  for (const index of [0, 1]) {
    for await (const _ of $.turn.step({ turnId: 't1', index, model: 'claude-opus-5-5', messageCount: count })) {
      // drain
    }
    count += 1
  }
  const conv = (k: number) => writes.filter(p => p === `${ROOT}/sess-1/conv/main-0/${k}.js`).length
  expect(conv(0)).toBe(1)
  expect(conv(1)).toBe(2)
})

test('session start removes stale sessions and request files off the list', async ($, on) => {
  const now = Date.parse('2026-12-18T00:00:00Z')
  const removed: string[] = []
  const listing: Record<string, ReturnType<typeof file>[]> = {
    [`${ROOT}/sess-1/req`]: [file('99.js'), file('100.js'), file('101.js'), file('notes.txt')],
    [ROOT]: [dir(OLD), dir(FRESH), dir('keep-me'), file('stray.js')],
    [`${ROOT}/${OLD}`]: [file('data.js', now - 20 * DAY), dir('req') as never],
    [`${ROOT}/${OLD}/req`]: [file('1.js', now - 20 * DAY)],
    [`${ROOT}/${FRESH}`]: [file('data.js', now - DAY)],
  }
  on('clock.now', () => ({ value: now }))
  on('process.run', () => ok('/home/me\n'))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } as never }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('state.get', (_, e, next) => (e.key === 'seq' ? { value: { value: 600, version: 1 } } : next(e)) as never)
  on('fs.read', () => ({ value: '<html></html>' }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', (_, e) => ({ value: listing[e.path] ?? [] }))
  on('fs.remove', (_, e) => {
    removed.push(e.path)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // the sweep runs unawaited; give it a moment to finish
  for (let i = 0; i < 50 && !removed.includes(`${ROOT}/${OLD}`); i++) await new Promise(r => setTimeout(r, 5))

  expect(removed).toContain(`${ROOT}/sess-1/req/99.js`)
  expect(removed).toContain(`${ROOT}/sess-1/req/100.js`)
  expect(removed).not.toContain(`${ROOT}/sess-1/req/101.js`)
  expect(removed).not.toContain(`${ROOT}/sess-1/req/notes.txt`)
  expect(removed).toContain(`${ROOT}/${OLD}/req/1.js`)
  expect(removed).toContain(`${ROOT}/${OLD}/req`)
  expect(removed).toContain(`${ROOT}/${OLD}/data.js`)
  expect(removed).toContain(`${ROOT}/${OLD}`)
  expect(removed.some(p => p.includes(FRESH) || p.includes('keep-me') || p.includes('stray'))).toBe(false)
})
