import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { clip, titleFrom } from './register'

// The engine's hint line; the mods' row follows it.
const drawFooter = (on: On) =>
  on('ui.render', { component: 'PromptHint' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.hint}</Text>
  })

const footer = async ($: Engine) => {
  const ui = await $.ui.mount({ plugin: 'session-name', surface: 'terminal', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: 'focus' } })
  const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()

  return rows
}

// Nothing sits beneath the plugin: these stand for the engine's classic hooks.
const answerClassic = (on: On) => {
  on('classic.SessionStart', () => ({}))
  on('classic.Stop', () => ({}))
}

const transcriptLines = (...entries: object[]) => entries.map(entry => JSON.stringify(entry)).join('\n')

test('the name shows once the session has one, and follows /rename', async ($, on) => {
  drawFooter(on)
  answerClassic(on)
  let stdout = ''
  on('process.run', () => ({ value: { exitCode: stdout === '' ? 1 : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.run', () => ({ text: '' }))

  await $.classic.SessionStart({ source: 'startup', transcript_path: '/t.jsonl' })
  expect(await footer($)).toEqual(['focus'])

  stdout = transcriptLines({ type: 'ai-title', aiTitle: 'Session name plugin' })
  await $.classic.Stop({ stop_hook_active: false })
  expect(await footer($)).toEqual(['focus', 'Session name plugin'])

  stdout = transcriptLines({ type: 'ai-title', aiTitle: 'Session name plugin' }, { type: 'custom-title', customTitle: 'footer work' })
  await $.command.run({ command: 'rename', args: 'footer work', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(await footer($)).toEqual(['focus', 'footer work'])
})

test('the engine-given title is used as is', async ($, on) => {
  drawFooter(on)
  answerClassic(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))

  await $.classic.SessionStart({ source: 'resume', transcript_path: '/t.jsonl', session_title: 'Resumed work' })
  expect(await footer($)).toEqual(['focus', 'Resumed work'])
})

test('titles read from the transcript', () => {
  expect(titleFrom('')).toBe(null)
  expect(titleFrom(transcriptLines({ type: 'ai-title', aiTitle: 'a' }, { type: 'ai-title', aiTitle: 'b' }))).toBe('b')
  expect(titleFrom(transcriptLines({ type: 'custom-title', customTitle: 'mine' }, { type: 'ai-title', aiTitle: 'later' }))).toBe('mine')
  expect(titleFrom('{"type":"custom-title","customTi')).toBe(null)
  expect(clip('x'.repeat(50))).toBe(`${'x'.repeat(39)}…`)
})
