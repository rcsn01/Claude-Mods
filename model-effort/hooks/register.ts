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

const model = atom({ plugin: 'model-effort', key: 'model' } as const, null)
const effort = atom({ plugin: 'model-effort', key: 'effort' } as const, null)

// claude-opus-5-5[1m] → Opus 5.5 1M; an id it does not recognise is shown as given.
export const prettyModel = (id: string) => {
  const match = /^(?:claude-)?([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(id)

  if (match === null) {
    return id
  }

  const [, family = '', major, minor, isLong] = match
  const version = minor === undefined ? major : `${major}.${minor}`

  return `${family[0]?.toUpperCase()}${family.slice(1)} ${version}${isLong ? ' 1M' : ''}`
}

export const describe = (name: string | null, level: string | null) =>
  name === null ? null : level === null ? prettyModel(name) : `${prettyModel(name)} · ${level}`

const setModel = async ($: EngineInterface, id: string) => {
  if ((await read($, model)) !== id) {
    await update($, model, () => id)
  }
}

const setEffort = async ($: EngineInterface, level: string | null) => {
  if ((await read($, effort)) !== level) {
    await update($, effort, () => level)
  }
}

export const register: Register = on => {
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const text = describe(await read($, model), await read($, effort))

    return onModsRow(await next(e), text, 'right', 1)
  })

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await setModel($, await $.session.model())

    // Until the first request says otherwise, the effort configured in settings.
    const { effortLevel } = (await $.settings.read()) as { effortLevel?: unknown }
    if ((await read($, effort)) === null && typeof effortLevel === 'string') {
      await setEffort($, effortLevel)
    }

    return result
  })

  // /model, /effort, /fast and the config menu all run as commands.
  on('command.run', async ($, e, next) => {
    const result = await next(e)
    await setModel($, await $.session.model())

    return result
  })

  // Each main-thread request names the model and effort actually sent, a fallback or a downgrade included.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      await setModel($, e.model)
      await setEffort($, e.effort === undefined ? null : String(e.effort))
    }

    return yield* next(e)
  })
}
