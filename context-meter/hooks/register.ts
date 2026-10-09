import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage } from 'claude-code'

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
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const text = await read($, line)

    return text === null ? next(e) : next({ ...e, props: { ...e.props, modes: [...e.props.modes, text] } })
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
