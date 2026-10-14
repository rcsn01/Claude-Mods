import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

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
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const text = describe(await read($, model), await read($, effort))

    return text === null ? next(e) : next({ ...e, props: { ...e.props, modes: [...e.props.modes, text] } })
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
