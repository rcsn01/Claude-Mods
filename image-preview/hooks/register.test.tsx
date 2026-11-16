import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { cellsFor, imageIds, sizeFrom } from './register'

const ran = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

const band = async ($: Engine) => {
  const ui = await $.ui.mount({
    plugin: 'image-preview',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 19 }, view: {} } as never,
  })
  const images = await ui.findAll({ type: 'Image' })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()

  return { images: images.map(i => (i.props as { source: { file: string } }).source.file), texts }
}

test('a pasted image shows above the prompt until it is sent', async ($, on) => {
  const argvs: string[][] = []
  on('process.run', (_, e) => {
    argvs.push([...e.argv])
    if (e.argv[0] === 'mktemp') return ran(0, '/tmp/ip\n')
    if (e.argv.includes('-g')) return ran(0, 'pixelWidth: 640\n  pixelHeight: 320\n')
    return ran(0)
  })
  on('prompt.change', (_, e) => ({ text: e.text, cursor: e.cursor }))
  on('prompt.submit', () => ({}) as never)

  await $.prompt.change({ text: 'look at [Image #1]', cursor: 18, origin: { kind: 'engine' } })
  const shown = await band($)
  expect(shown.images.length).toBe(1)
  expect(shown.images[0]).toMatch(/^\/tmp\/ip\/preview-1-/)
  expect(shown.texts).toContain('[Image #1]')
  expect(argvs.some(a => a[0] === 'osascript')).toBe(true)

  // Deleting the token drops its preview.
  await $.prompt.change({ text: 'look at ', cursor: 8, origin: { kind: 'engine' } })
  expect((await band($)).images.length).toBe(0)
})

test('a recalled draft reads nothing from the clipboard', async ($, on) => {
  let calls = 0
  on('process.run', () => {
    calls += 1
    return ran(0)
  })
  on('prompt.change', (_, e) => ({ text: e.text, cursor: e.cursor }))

  await $.prompt.change({ text: '[Image #3]', cursor: 10, origin: { kind: 'history' } })
  expect(calls).toBe(0)
})

test('helpers', () => {
  expect(imageIds('a [Image #1] b [Image #12]')).toEqual([1, 12])
  expect(cellsFor(640, 320)).toEqual({ columns: 40, rows: 10 })
  expect(cellsFor(300, 600)).toEqual({ columns: 12, rows: 12 })
  expect(sizeFrom('pixelWidth: 10\npixelHeight: 5')).toEqual({ width: 10, height: 5 })
  expect(sizeFrom('nope')).toBe(null)
})
