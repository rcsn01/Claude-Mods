import { expect, test } from 'claude-code/testing'
import type { RenderElement } from 'claude-code'

import { describe, onModsRow } from './register'

test('a tool call shows the window fill on the row under the footer', async ($, on) => {
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 84_000, window: 200_000, percent: 42 }, rateLimits: [] } }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }))
  on('ui.render', { component: 'PromptHint' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.hint}</Text>
  })

  await $.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'context-meter', surface, component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: 'focus' } })
    expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['focus', '████░░░░░░ 42% · 84k / 200k'])
    await ui.unmount()
  }
})

test('before the first response it shows only the window', () => {
  expect(describe({ window: 1_000_000 })).toBe('— / 1.0M')
})

test('it warns from 80%', () => {
  expect(describe({ tokens: 170_000, window: 200_000, percent: 85 })).toBe('████████░░ 85% · 170k / 200k ⚠')
})

test('every mod joins its side of the one row under the footer', () => {
  const native: RenderElement = { type: 'engine', ref: 1 }
  const drawn = onModsRow(onModsRow(onModsRow(native, 'Opus 5.5 · high', 'right', 1), 'cache 60m left', 'left', 2), '9%', 'left', 1)
  const text = (children: string[]) => children.map(t => ({ children: [{ children: [t] }] }))

  expect(drawn).toMatchObject({
    children: [native, { children: [{ children: text(['9%', 'cache 60m left']) }, { children: text(['Opus 5.5 · high']) }] }],
  })
  expect(onModsRow(native, null, 'left', 1)).toBe(native)
})
