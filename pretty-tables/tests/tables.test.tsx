import { expect, test } from 'claude-code/testing'

import { inline, layout, segment, width } from '../hooks/table'
import type { Line, Table } from '../hooks/table'

const REPLY = [
  'Here is the comparison:',
  '',
  '| Name | Score | Notes |',
  '| :--- | ----: | :---: |',
  '| **Alpha** | 9 | `fast` |',
  '| Beta | 10 | a \\| pipe |',
  '',
  'And some code:',
  '',
  '```md',
  '| not | a table |',
  '| --- | --- |',
  '```',
].join('\n')

const plain = (line: Line) => line.map(s => s.text).join('')

const message = (text: string, columns = 80) =>
  ({
    plugin: 'pretty-tables',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'msg-1',
    viewport: { columns, rows: 40 },
    props: { text, isFirstOfReply: true },
  }) as const

test('a reply splits into markdown and tables, fences left alone', () => {
  const parts = segment(REPLY)
  expect(parts.map(p => p.kind)).toEqual(['markdown', 'table', 'markdown'])
  const table = parts[1]
  if (table?.kind !== 'table') throw new Error('no table')
  expect(table.table.aligns).toEqual(['left', 'right', 'center'])
  expect(table.table.rows[1]?.[2]?.map(s => s.text).join('')).toBe('a | pipe')
  expect(parts[2]?.kind === 'markdown' && parts[2].text).toContain('| not | a table |')
})

test('inline markdown becomes styled spans', () => {
  expect(inline('**bold** and `code` [link](https://x.y)')).toEqual([
    { text: 'bold', bold: true },
    { text: ' and ' },
    { text: 'code', code: true },
    { text: ' ' },
    { text: 'link', link: true },
  ])
  expect(inline('snake_case_name').map(s => s.text).join('')).toBe('snake_case_name')
})

test('a grid fits its room and lines up', () => {
  const parts = segment(REPLY)
  const table = (parts[1] as { table: Table }).table
  const lines = layout(table, 80).map(plain)
  expect(lines[0]).toBe('┌───────┬───────┬──────────┐')
  expect(lines[1]).toBe('│ Name  │ Score │  Notes   │')
  expect(lines[3]).toBe('│ Alpha │     9 │   fast   │')
  expect(new Set(lines.map(width)).size).toBe(1)
})

test('a wide table wraps its cells to the room', () => {
  const long = 'word '.repeat(30).trim()
  const table = (segment(`| a | b |\n|---|---|\n| ${long} | short |`)[0] as { table: Table }).table
  const lines = layout(table, 40).map(plain)
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(40)
  expect(lines.length).toBeGreaterThan(5)
})

test('too many columns for the room become cards', () => {
  const head = Array.from({ length: 12 }, (_, i) => `Column${i}`)
  const md = `| ${head.join(' | ')} |\n|${' --- |'.repeat(12)}\n| ${head.map(() => 'value').join(' | ')} |`
  const table = (segment(md)[0] as { table: Table }).table
  const lines = layout(table, 40).map(plain)
  expect(lines[1]).toMatch(/^Column0\s+value$/)
})

test('the terminal draws the grid in place of the reply', async ($, on) => {
  on('state.get', () => ({ value: { value: false, version: 1 } }))
  const ui = await $.ui.mount(message(REPLY))
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('Here is the comparison:')
  expect((await ui.find({ type: 'Text', text: /┌/ }))?.text).toBe('┌───────┬───────┬──────────┐')
  await ui.unmount()
})

test('a reply without a table is left to the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount(message('just words'))
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})
