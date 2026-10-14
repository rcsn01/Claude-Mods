import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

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

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const text = await read($, line)

    return text === null ? next(e) : next({ ...e, props: { ...e.props, modes: [...e.props.modes, text] } })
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
