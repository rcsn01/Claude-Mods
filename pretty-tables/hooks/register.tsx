import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { layout, segment } from './table'
import type { Line } from './table'

// Session-wide switch, flipped by /tables: true draws Claude Code's own tables.
const isOff = atom({ plugin: 'pretty-tables', key: 'isOff' } as const, false)

// Cells kept free at the right of a reply, beside the reply's own indent.
const MARGIN = 2

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tables',
      description: 'Toggle box-drawn markdown tables (pretty-tables)',
    })

    return next(e)
  })

  on('command.run', { command: 'tables' }, async $ => {
    let nowOff = false
    await update($, isOff, was => (nowOff = !was))

    return {
      text: nowOff
        ? 'pretty-tables off: tables draw as Claude Code draws them.'
        : 'pretty-tables on: tables draw as box-drawn grids.',
    }
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isSummary === true) return next(e)

    const parts = segment(e.props.text)
    if (!parts.some(part => part.kind === 'table')) return next(e)
    if (await read($, isOff)) return next(e)

    const { Box, Markdown, Text } = $.ui.resolve(e)
    const room = Math.max(20, (e.viewport?.columns ?? 80) - MARGIN)

    const drawLine = (line: Line) => (
      <Text wrap="truncate-end">
        {line
          .filter(span => span.text !== '')
          .map(span => (
            <Text
              bold={span.bold}
              italic={span.italic}
              strikethrough={span.strike}
              underline={span.link}
              dimColor={span.dim}
              color={span.code ? 'permission' : undefined}
            >
              {span.text}
            </Text>
          ))}
      </Text>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {parts.map(part =>
          part.kind === 'markdown' ? (
            <Markdown text={part.text} />
          ) : (
            <Box flexDirection="column">{layout(part.table, room).map(drawLine)}</Box>
          ),
        )}
      </Box>
    )
  })
}
