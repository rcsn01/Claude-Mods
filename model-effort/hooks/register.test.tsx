import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { prettyModel } from './register'

const drawFooter = (on: On, drawn: (readonly string[])[]) =>
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    drawn.push(e.props.modes)
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.modes.join(' & ')}</Text>
  })

const footer = async ($: Engine, drawn: (readonly string[])[], surface: 'terminal' | 'desktop' = 'terminal') => {
  const ui = await $.ui.mount({ plugin: 'model-effort', surface, component: 'SessionMode', props: { modes: [] } })
  await ui.unmount()

  return drawn.at(-1)
}

test('the request names the model and effort shown', async ($, on) => {
  const drawn: (readonly string[])[] = []
  drawFooter(on, drawn)
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: { model: e.model, input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    }
  })

  expect(await footer($, drawn)).toEqual([])

  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 1 })) {
    // drain
  }
  expect(await footer($, drawn, 'desktop')).toEqual(['Opus 5.5 · high'])

  for await (const _ of $.turn.step({ turnId: 't', index: 1, model: 'claude-haiku-5-5', effort: 'low', messageCount: 2, agentId: 'sub' })) {
    // drain
  }
  expect(await footer($, drawn)).toEqual(['Opus 5.5 · high'])
})

test('model ids read as names', () => {
  expect(prettyModel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(prettyModel('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5 1M')
  expect(prettyModel('claude-fable-5-1')).toBe('Fable 5.1')
  expect(prettyModel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(prettyModel('us.anthropic.claude-opus-5-5-v1:0')).toBe('us.anthropic.claude-opus-5-5-v1:0')
})
