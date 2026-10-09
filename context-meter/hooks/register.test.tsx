import { expect, test } from 'claude-code/testing'

import { describe } from './register'

test('a tool call adds the window fill to the footer modes', async ($, on) => {
  const drawn: (readonly string[])[] = []

  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 84_000, window: 200_000, percent: 42 }, rateLimits: [] } }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }))
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    drawn.push(e.props.modes)
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.modes.join(' & ')}</Text>
  })

  await $.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'context-meter', surface, component: 'SessionMode', props: { modes: ['focus'] } })
    expect(drawn.at(-1)).toEqual(['focus', '████░░░░░░ 42% · 84k / 200k'])
    await ui.unmount()
  }
})

test('before the first response it shows only the window', () => {
  expect(describe({ window: 1_000_000 })).toBe('— / 1.0M')
})

test('it warns from 80%', () => {
  expect(describe({ tokens: 170_000, window: 200_000, percent: 85 })).toBe('████████░░ 85% · 170k / 200k ⚠')
})
