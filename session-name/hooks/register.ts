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

const name = atom({ plugin: 'session-name', key: 'name' } as const, null)
const transcript = atom({ plugin: 'session-name', key: 'transcript' } as const, null)

const MAX_LENGTH = 40

export const clip = (text: string) => (text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1).trimEnd()}…` : text)

// A /rename title wins over the one the engine generated; the last of each kind is the current one.
export const titleFrom = (lines: string) => {
  let custom: string | null = null
  let generated: string | null = null

  for (const line of lines.split('\n')) {
    if (line.trim() === '') {
      continue
    }
    try {
      const entry = JSON.parse(line) as { type?: unknown; customTitle?: unknown; aiTitle?: unknown }
      if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') {
        custom = entry.customTitle
      } else if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') {
        generated = entry.aiTitle
      }
    } catch {
      // A line cut short or not an entry: skip it.
    }
  }

  const title = (custom ?? generated)?.trim()

  return title ? title : null
}

const setName = async ($: EngineInterface, value: string | null | undefined) => {
  const next = value?.trim() ? value.trim() : null
  if (next !== null && (await read($, name)) !== next) {
    await update($, name, () => next)
  }
}

const rememberTranscript = async ($: EngineInterface, path: string) => {
  if (path !== '' && (await read($, transcript)) !== path) {
    await update($, transcript, () => path)
  }
}

// grep keeps the read small however long the transcript has grown.
const readTitle = async ($: EngineInterface) => {
  const path = await read($, transcript)
  if (path === null) {
    return
  }

  try {
    const { exitCode, stdout } = await $.process.run(['grep', '-E', '"type":"(custom-title|ai-title)"', path], { timeoutMs: 5000 })
    if (exitCode === 0) {
      await setName($, titleFrom(stdout))
    }
  } catch {
    // No grep or no transcript yet: keep what is shown.
  }
}

export const register: Register = on => {
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const value = await read($, name)

    // Place 0 on the right: just left of model-effort's place 1.
    return onModsRow(await next(e), value === null ? null : clip(value), 'right', 0)
  })

  on('classic.SessionStart', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id === undefined) {
      await rememberTranscript($, e.transcript_path)
      await setName($, e.session_title)
      await readTitle($)
    }

    return result
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id === undefined) {
      await rememberTranscript($, e.transcript_path)
      await setName($, e.session_title)
    }

    return result
  })

  // The generated title lands during the first turn.
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    await rememberTranscript($, e.transcript_path)
    await readTitle($)

    return result
  })

  // /rename, with a name or one generated for you.
  on('command.run', { command: 'rename' }, async ($, e, next) => {
    const result = await next(e)
    await readTitle($)

    return result
  })
}
