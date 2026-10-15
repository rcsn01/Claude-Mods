import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderNode, SessionContextUsage } from 'claude-code'

// The mods share one row under the engine's hint line, which stays the footer's first row.
const MODS_ROW = 'claude-mods-row'

type Side = 'left' | 'right'

const placeOf = (node: RenderNode) => (typeof node === 'object' && node.type === 'Box' ? String(node.props?.key ?? '') : '')

const group = (items: RenderNode[]): RenderElement => ({
  type: 'Box',
  props: { flexDirection: 'row', columnGap: 2 },
  children: [...items].sort((a, b) => placeOf(a).localeCompare(placeOf(b))),
})

// Each item is keyed by its place on its side, so the order holds whichever mod draws first.
export const onModsRow = (below: RenderElement, text: string | null, side: Side, place: number): RenderElement => {
  if (text === null) {
    return below
  }

  const item: RenderElement = {
    type: 'Box',
    props: { key: `${MODS_ROW}-${side}-${place}` },
    children: [{ type: 'Text', props: { dimColor: true }, children: [text] }],
  }
  const at = side === 'left' ? 0 : 1

  // Another mod drew the row first: join its side.
  if (below.type === 'Box' && below.props?.key === MODS_ROW) {
    const [native, row] = below.children ?? []

    if (native !== undefined && typeof row === 'object' && row.type === 'Box' && row.children?.length === 2) {
      const sides = row.children.map((g, i) => (i === at && typeof g === 'object' && g.type === 'Box' ? group([...(g.children ?? []), item]) : g))

      return { ...below, children: [native, { ...row, children: sides }] }
    }
  }

  return {
    type: 'Box',
    props: { key: MODS_ROW, flexDirection: 'column', flexGrow: 1 },
    children: [
      below,
      {
        type: 'Box',
        props: { flexDirection: 'row', justifyContent: 'space-between', width: '100%', columnGap: 2 },
        children: side === 'left' ? [group([item]), group([])] : [group([]), group([item])],
      },
    ],
  }
}

const line = atom({ plugin: 'context-meter', key: 'line' } as const, null)

const BAR_WIDTH = 10

const compact = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`

export const describe = (context: SessionContextUsage) => {
  if (context.tokens === undefined || context.percent === undefined) {
    return `— / ${compact(context.window)}`
  }

  const filled = Math.min(BAR_WIDTH, Math.floor((context.percent / 100) * BAR_WIDTH))
  const bar = '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled)
  const warn = context.percent >= 80 ? ' ⚠' : ''

  return `${bar} ${context.percent}% · ${compact(context.tokens)} / ${compact(context.window)}${warn}`
}

// Never throws: a failed reading must not fail the tool call or compaction it follows.
const refresh = async ($: EngineInterface) => {
  try {
    const { context } = await $.session.usage()
    const text = describe(context)
    await update($, line, () => text)
  } catch {
    // Keep the last reading on screen.
  }
}

export const register: Register = on => {
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const text = await read($, line)

    return onModsRow(await next(e), text, 'left', 1)
  })

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // Clears the status line the first version of this mod pinned.
    $.ui.status(undefined)
    await refresh($)

    return result
  })

  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  }).catch(($, e, next) => next(e))
}
