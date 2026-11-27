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

const branch = atom({ plugin: 'git-branch', key: 'branch' } as const, null)

const TICK = 5000
const MAX_LENGTH = 40

export const clip = (text: string) => (text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1).trimEnd()}…` : text)

// A detached HEAD shows its short commit; outside a repository nothing shows.
export const branchFrom = (exitCode: number, stdout: string) => {
  const name = stdout.trim()

  return exitCode === 0 && name !== '' ? clip(name) : null
}

// In a linked worktree the git dir differs from the shared one; the worktree is named by its folder.
export const worktreeFrom = (exitCode: number, stdout: string) => {
  const [top, gitDir, commonDir] = stdout.trim().split('\n')

  if (exitCode !== 0 || !top || !gitDir || !commonDir || gitDir === commonDir) {
    return null
  }

  return clip(top.split('/').filter(Boolean).pop() ?? '')
}

export const labelFrom = (branchName: string | null, worktree: string | null) =>
  branchName === null ? null : worktree === null || worktree === '' ? `⎇ ${branchName}` : `⎇ ${branchName} · wt ${worktree}`

const refresh = async ($: EngineInterface) => {
  let next: string | null = null

  try {
    const head = await $.process.run(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], { timeoutMs: 3000 })
    next = branchFrom(head.exitCode, head.stdout)
    if (next === null) {
      const commit = await $.process.run(['git', 'rev-parse', '--short', 'HEAD'], { timeoutMs: 3000 })
      next = branchFrom(commit.exitCode, commit.stdout)
    }
    if (next !== null) {
      const dirs = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'], { timeoutMs: 3000 })
      next = labelFrom(next, worktreeFrom(dirs.exitCode, dirs.stdout))
    }
  } catch {
    // No git: show nothing.
  }

  if ((await read($, branch)) !== next) {
    await update($, branch, () => next)
  }
}

export const register: Register = on => {
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const value = await read($, branch)

    // Place -1 on the right, so it keeps its spot left of any place-0 item.
    return onModsRow(await next(e), value, 'right', -1)
  })

  // A checkout can happen anywhere, in this session or outside it, so poll as well.
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    $.clock.every(TICK, () => void refresh($))
    await refresh($)

    return result
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  })
}
