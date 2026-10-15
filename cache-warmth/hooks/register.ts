import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderNode } from 'claude-code'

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

const lastRequestAt = atom({ plugin: 'cache-warmth', key: 'lastRequestAt' } as const, null)
const line = atom({ plugin: 'cache-warmth', key: 'line' } as const, null)
const hasWarned = atom({ plugin: 'cache-warmth', key: 'hasWarned' } as const, false)

const MINUTE = 60_000
const WARN_AT = 5 * MINUTE
const TICK = 5000

export const describe = (remainingMs: number) => {
  if (remainingMs <= 0) {
    return 'cache cold'
  }

  if (remainingMs < WARN_AT) {
    const seconds = Math.ceil(remainingMs / 1000)

    return `cache ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left ⚠`
  }

  return `cache ${Math.ceil(remainingMs / MINUTE)}m left`
}

const refresh = async ($: EngineInterface, ttlMs: number) => {
  const at = await read($, lastRequestAt)

  if (at === null) {
    return
  }

  const remaining = at + ttlMs - (await $.clock.now())
  const text = describe(remaining)

  if ((await read($, line)) !== text) {
    await update($, line, () => text)
  }

  // A 5m TTL starts inside the warning window, so warn only on the longer one.
  if (ttlMs > WARN_AT && remaining > 0 && remaining < WARN_AT && !(await read($, hasWarned))) {
    await update($, hasWarned, () => true)
    $.ui.toast('Prompt cache goes cold in under 5 minutes')
  }
}

export const register: Register = (on, options) => {
  const ttlMs = options.ttl === '5m' ? 5 * MINUTE : 60 * MINUTE

  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const text = await read($, line)

    return onModsRow(await next(e), text, 'left', 2)
  })

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    $.clock.every(TICK, () => void refresh($, ttlMs))
    await refresh($, ttlMs)

    return result
  })

  // Each main-thread request reads the cache and restarts its TTL; a subagent's requests use a cache of their own.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await update($, lastRequestAt, () => now)
      await update($, hasWarned, () => false)
      await refresh($, ttlMs)
    }

    return yield* next(e)
  })

  // /clear starts a new conversation with nothing cached.
  on('session.end', async ($, e, next) => {
    await update($, lastRequestAt, () => null)
    await update($, line, () => null)

    return next(e)
  })
}
