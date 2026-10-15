import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { describe } from './register'

const MINUTE = 60_000

const answerSteps = (on: On) =>
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: { model: e.model, input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 },
    }
  })

// The engine's hint line; the mods' row follows it.
const drawFooter = (on: On) =>
  on('ui.render', { component: 'PromptHint' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.hint}</Text>
  })

test('a request warms the cache and the countdown runs down to cold', async ($, on) => {
  const clock = mock.clock(on)
  answerSteps(on)
  drawFooter(on)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))

  const footer = async () => {
    const ui = await $.ui.mount({ plugin: 'cache-warmth', surface: 'terminal', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: 'focus' } })
    const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()

    return rows
  }

  expect(await footer()).toEqual(['focus'])

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'm', messageCount: 1 })) {
    // drain
  }
  expect(await footer()).toEqual(['focus', 'cache 60m left'])

  await clock.advance(57 * MINUTE)
  expect(await footer()).toEqual(['focus', 'cache 3:00 left ⚠'])

  await clock.advance(4 * MINUTE)
  expect(await footer()).toEqual(['focus', 'cache cold'])
})

test('a subagent request leaves the main cache timer alone', async ($, on) => {
  mock.clock(on)
  answerSteps(on)
  drawFooter(on)

  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'm', messageCount: 1, agentId: 'sub' })) {
    // drain
  }
  const ui = await $.ui.mount({ plugin: 'cache-warmth', surface: 'desktop', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: 'focus' } })
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['focus'])
  await ui.unmount()
})

test('the countdown text', () => {
  expect(describe(42 * MINUTE + 1)).toBe('cache 43m left')
  expect(describe(4 * MINUTE + 5000)).toBe('cache 4:05 left ⚠')
  expect(describe(0)).toBe('cache cold')
})
