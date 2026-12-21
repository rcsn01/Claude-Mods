import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { RequestRow } from '../types'

const KEEP = 500
/** characters kept per content block in a request's detail file */
const BLOCK_CHARS = 20_000
/** messages per conversation chunk file, conv/<conv>/<chunk>.js */
const CHUNK = 40
/** other sessions' folders untouched this long are removed at session start */
const RETAIN_MS = 14 * 24 * 60 * 60 * 1000
const SESSION_DIR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const requests = atom({ plugin: 'request-log', key: 'requests' } as const, [], {
  shape: 'requests-2',
})
const seqAtom = atom({ plugin: 'request-log', key: 'seq' } as const, 0)

// The dashboard is a static page in ~/.claude/request-log/<session>/ that
// re-loads the sibling data.js every second, and req/<seq>.js for the
// request selected. This module writes both after every model request.

let webDir: string | undefined
/** messages each loop had sent at its previous request, to tell what is new */
const sentBefore = new Map<string, number>()

const findWebDir = async ($: EngineInterface): Promise<string> => {
  if (webDir) return webDir
  const home = (await $.process.run(['/usr/bin/printenv', 'HOME'])).stdout.trim()
  const id = await $.session.id()
  webDir = `${home}/.claude/request-log/${id}`
  return webDir
}

const cut = (s: string): string =>
  s.length > BLOCK_CHARS ? `${s.slice(0, BLOCK_CHARS)}\n… [${s.length - BLOCK_CHARS} more characters]` : s

const json = (v: unknown): string => {
  try {
    return JSON.stringify(v, null, 2) ?? ''
  } catch {
    return String(v)
  }
}

type Block = { type: string; text?: string; name?: string; isError?: boolean }

const simplify = (raw: unknown): Block => {
  const b = (raw ?? {}) as Record<string, unknown>
  const type = String(b.type ?? 'unknown')
  switch (type) {
    case 'text':
      return { type, text: cut(String(b.text ?? '')) }
    case 'thinking':
      return { type, text: cut(String(b.thinking ?? '')) }
    case 'redacted_thinking':
      return { type, text: '[redacted thinking]' }
    case 'tool_use':
    case 'server_tool_use':
      return { type, name: String(b.name ?? ''), text: cut(json(b.input)) }
    case 'tool_result': {
      const c = b.content
      const text = typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.map(x => {
              const y = (x ?? {}) as Record<string, unknown>
              return y.type === 'text' ? String(y.text ?? '') : `[${String(y.type)}]`
            }).join('\n')
          : ''
      return { type, text: cut(text), isError: b.is_error === true }
    }
    case 'image':
    case 'document':
      return { type, text: `[${type}]` }
    default:
      return { type, text: cut(json(b)) }
  }
}

/**
 * What a request sent: the first `total` messages of conversation `conv`,
 * the ones from `before` on being new in this request. The messages are in
 * `chunks` files conv/<conv>/<k>.js of CHUNK messages each (a detail without
 * `chunks` predates them: one file, conv/<conv>.js).
 */
type Sent = { total: number; before: number; conv?: string; chunks?: number; note?: string }

/** bumped per loop each time its conversation shrinks (a compaction) */
const generation = new Map<string, number>()
/** per conversation, the hash of each chunk file as last written */
const chunkHashes = new Map<string, string[]>()

const readSent = async ($: EngineInterface, agentId: string | undefined, key: string): Promise<Sent> => {
  const got = agentId === undefined
    ? await $.session.messages({ as: 'api' })
    : await $.session.messages({ as: 'api', agentId })
  if (!Array.isArray(got)) return { total: 0, before: 0, note: got.deny }
  let before = sentBefore.get(key) ?? 0
  let gen = generation.get(key) ?? 0
  if (before > got.length) {
    // compacted: earlier requests keep the file of the generation they sent
    gen += 1
    generation.set(key, gen)
    before = 0
  }
  sentBefore.set(key, got.length)
  const conv = `${key.replace(/[^A-Za-z0-9_-]/g, '_')}-${gen}`
  const messages = got.map(m => ({ role: m.role, blocks: m.content.map(simplify) }))
  const dir = await findWebDir($)
  // Only chunks whose content changed are written: as a conversation grows,
  // that is its last chunk, not the whole of it again each request.
  const chunks = Math.ceil(messages.length / CHUNK)
  const known = chunkHashes.get(conv) ?? []
  chunkHashes.set(conv, known)
  for (let k = 0; k < chunks; k++) {
    const start = k * CHUNK
    const text = JSON.stringify({ conv, start, messages: messages.slice(start, start + CHUNK) })
    const h = hash(text)
    if (known[k] === h) continue
    await $.fs.write(`${dir}/conv/${conv}/${k}.js`, `window.__conversation(${text});\n`)
    known[k] = h
  }
  return { total: got.length, before, conv, chunks }
}

// ---- retention ----

/** removes a folder and everything in it; a link is removed, not followed */
const removeTree = async ($: EngineInterface, path: string): Promise<void> => {
  for (const entry of await $.fs.list(path)) {
    const p = `${path}/${entry.name}`
    if (entry.kind === 'dir') await removeTree($, p)
    else await $.fs.remove(p)
  }
  await $.fs.remove(path)
}

/**
 * Removes this session's request files that fell off the list, and other
 * sessions' folders whose files are all older than RETAIN_MS.
 */
const prune = async ($: EngineInterface): Promise<void> => {
  const dir = await findWebDir($)
  const seq = await read($, seqAtom)
  for (const f of await $.fs.list(`${dir}/req`).catch(() => [])) {
    const m = /^(\d+)\.js$/.exec(f.name)
    if (f.kind === 'file' && m && Number(m[1]) <= seq - KEEP) {
      await $.fs.remove(`${dir}/req/${f.name}`).catch(() => undefined)
    }
  }

  const root = dir.slice(0, dir.lastIndexOf('/'))
  const id = await $.session.id()
  const cutoff = (await $.clock.now()) - RETAIN_MS
  for (const entry of await $.fs.list(root).catch(() => [])) {
    if (entry.kind !== 'dir' || entry.name === id || !SESSION_DIR.test(entry.name)) continue
    const p = `${root}/${entry.name}`
    try {
      // data.js is rewritten after every request, so the newest file says when the session was last used
      const last = Math.max(0, ...(await $.fs.list(p)).map(f => f.mtimeMs))
      if (last < cutoff) await removeTree($, p)
    } catch {
      // best effort: what could not be removed is tried again next session
    }
  }
}

// ---- the request's other parts ----
// The system prompt, tool definitions and params come from the transcript
// (transcriptParts, below); tool.describe is the fallback for tools where the
// transcript has no record (a subagent's requests). Each distinct version is
// written once, to parts/<hash>.js, and a request names the hashes it went out with.

const toolDescriptions = new Map<string, { description: string; deferred: boolean; provider: string }>()
const writtenParts = new Set<string>()

const hash = (s: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${h.toString(16).padStart(8, '0')}-${s.length.toString(36)}`
}

/** writes a part once per content; resolves its hash */
const writePart = async ($: EngineInterface, kind: string, data: unknown): Promise<string> => {
  const text = JSON.stringify(data)
  const id = `${kind}-${hash(text)}`
  if (!writtenParts.has(id)) {
    const dir = await findWebDir($)
    await $.fs.write(`${dir}/parts/${id}.js`, `window.__part(${JSON.stringify({ id, kind })}, ${text});\n`)
    writtenParts.add(id)
  }
  return id
}

type Parts = { system?: string; context?: string; tools?: string; toolCount?: number; params?: unknown; source?: string }

// ---- the request as Claude Code itself recorded it ----
// The session transcript (~/.claude/projects/<project>/<session>.jsonl) carries
// an `api-request` line per main-thread request (its params, shapeHash and
// cache marks) and an `api-request-shape` line per distinct system prompt +
// tool list. Those are read here; the file can pass what $.fs.read takes, so
// only the needed lines are pulled out with tail and grep.

let transcriptPath: string | undefined
type Shape = { system: { type: string; text?: string }[]; tools: Record<string, unknown>[] }
const shapes = new Map<string, Shape>()

const findTranscript = async ($: EngineInterface): Promise<string | undefined> => {
  if (transcriptPath && (await $.fs.exists(transcriptPath))) return transcriptPath
  const home = (await $.process.run(['/usr/bin/printenv', 'HOME'])).stdout.trim()
  const id = await $.session.id()
  const root = `${home}/.claude/projects`
  for (const entry of await $.fs.list(root)) {
    if (entry.kind !== 'dir') continue
    const p = `${root}/${entry.name}/${id}.jsonl`
    if (await $.fs.exists(p)) return (transcriptPath = p)
  }
  return undefined
}

type ApiRequestLine = {
  type: string
  timestamp: string
  querySource?: string
  shapeHash: string
  params?: Record<string, unknown>
  cacheControl?: { path: (string | number)[]; value: Record<string, unknown> }[]
}

const latestApiRequest = async ($: EngineInterface, file: string, since: number): Promise<ApiRequestLine | undefined> => {
  const r = await $.process.run(['/usr/bin/tail', '-c', '400000', file])
  const lines = r.stdout.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]
    if (!l || !l.includes('"type":"api-request"')) continue
    try {
      const j = JSON.parse(l) as ApiRequestLine
      if (j.type !== 'api-request') continue
      return Date.parse(j.timestamp) >= since - 5000 ? j : undefined
    } catch {
      // a line cut by tail's window
    }
  }
  return undefined
}

const shapeFor = async ($: EngineInterface, file: string, hash: string): Promise<Shape | undefined> => {
  const known = shapes.get(hash)
  if (known) return known
  const r = await $.process.run(['/usr/bin/grep', '-F', `"shapeHash":"${hash}"`, file])
  for (const l of r.stdout.split('\n')) {
    if (!l.includes('"type":"api-request-shape"')) continue
    try {
      const j = JSON.parse(l) as { shape: Shape }
      shapes.set(hash, j.shape)
      return j.shape
    } catch {
      // keep looking
    }
  }
  return undefined
}

const transcriptParts = async ($: EngineInterface, model: string, since: number): Promise<Parts | undefined> => {
  const file = await findTranscript($)
  if (!file) return undefined
  const req = await latestApiRequest($, file, since)
  if (!req) return undefined
  const shape = await shapeFor($, file, req.shapeHash)
  const parts: Parts = { source: 'transcript', params: req.params }
  if (shape) {
    const marks = new Map<string, string>()
    for (const c of req.cacheControl ?? []) {
      if (c.path[0] === 'system') marks.set(String(c.path[1]), Object.values(c.value).join(' '))
    }
    parts.system = await writePart($, 'system', {
      model,
      tools: shape.tools.map(t => String(t.name)),
      sections: shape.system.map((b, i) => ({
        id: `block ${i}`,
        scope: marks.has(String(i)) ? `cache ${marks.get(String(i))}` : 'uncached',
        text: b.text ?? JSON.stringify(b),
      })),
    })
    parts.tools = await writePart(
      $,
      'tools',
      shape.tools.map(t => {
        const { name, description, ...rest } = t
        return { name: String(name), description: String(description ?? ''), deferred: false, provider: '', schema: rest }
      }),
    )
    parts.toolCount = shape.tools.length
  }
  return parts
}

const captureParts = async ($: EngineInterface): Promise<Parts> => {
  const parts: Parts = {}
  try {
    const names = [...toolDescriptions.keys()]
    const tools = names.map(name => {
      const d = toolDescriptions.get(name)
      return d ? { name, ...d } : { name, description: '(description not captured yet)', deferred: false, provider: '?' }
    })
    if (tools.length) {
      parts.tools = await writePart($, 'tools', tools)
      parts.toolCount = tools.length
    }
  } catch {
    // best effort
  }
  return parts
}

const writeData = async ($: EngineInterface): Promise<void> => {
  try {
    const dir = await findWebDir($)
    const list = await read($, requests)
    const usage = await $.session.usage()
    const payload = {
      sessionId: await $.session.id(),
      updatedAt: await $.clock.now(),
      costUsd: usage.cost?.usd ?? null,
      requests: list,
    }
    await $.fs.write(`${dir}/data.js`, `window.__requestLog(${JSON.stringify(payload)});\n`)
  } catch {
    // best effort: a failed write never gets in the way of a request
  }
}

const writeDetail = async ($: EngineInterface, row: RequestRow, detail: unknown): Promise<void> => {
  try {
    const dir = await findWebDir($)
    await $.fs.write(`${dir}/req/${row.seq}.js`, `window.__requestDetail(${JSON.stringify({ ...row, ...(detail as object) })});\n`)
  } catch {
    // best effort
  }
}

/** removes the detail file of the request that just fell off the list */
const dropDetail = async ($: EngineInterface, seq: number): Promise<void> => {
  if (seq < 1) return
  try {
    const dir = await findWebDir($)
    await $.fs.remove(`${dir}/req/${seq}.js`)
  } catch {
    // already gone, or never written
  }
}

const writePage = async ($: EngineInterface): Promise<string> => {
  const dir = await findWebDir($)
  const html = await $.fs.read(`${$.plugin.root}/web/index.html`)
  await $.fs.write(`${dir}/index.html`, html as string)
  await writeData($)
  return `${dir}/index.html`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'requests', description: 'Open the live request dashboard in your browser' })
    await $.command.register({ name: 'requests-clear', description: 'Clear the request dashboard' })
    void writePage($).catch(() => undefined)
    void prune($).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'requests' }, async $ => {
    const page = await writePage($)
    const opener = (await $.fs.exists('/usr/bin/open')) ? '/usr/bin/open' : 'xdg-open'
    const r = await $.process.run([opener, page])
    return { text: r.exitCode === 0 ? `Opened ${page}` : `Open this in a browser: file://${page}` }
  })

  on('command.run', { command: 'requests-clear' }, async $ => {
    await update($, requests, () => [])
    await writeData($)
    return { text: 'Request dashboard cleared.' }
  })

  // Watch the request being assembled. Each hook passes everything through untouched.
  // prompt.compose / prompt.context are not hooked: where an organization's
  // sec-default plugin is seated it withholds them from mods. The system prompt
  // is read from the transcript instead (transcriptParts).
  on('tool.describe', async ($, e, next) => {
    const r = await next(e)
    const deferred = r.isDeferred === undefined ? e.isDeferred === true : r.isDeferred === true
    toolDescriptions.set(e.tool, { description: r.description, deferred, provider: String(e.provider.plugin) })
    return r
  })

  // One turn.step per model request, main thread and subagents alike.
  on('turn.step', async function* ($, e, next) {
    const at = await $.clock.now()
    const agent = e.agentId ?? 'main'
    const parts = captureParts($)
    // what this request carries, read while the request streams
    const sent = readSent($, e.agentId, agent).catch(
      (err: unknown): Sent => ({ total: e.messageCount, before: 0, note: `could not read the messages: ${String(err)}` }),
    )
    const seq = await update($, seqAtom, n => n + 1)
    const base = { id: `${e.turnId}:${e.index}:${agent}`, seq, at, agent, model: e.model }
    const meta = { turnId: e.turnId, step: e.index, effort: e.effort ?? null, messageCount: e.messageCount }

    let ok = false
    try {
      const r = yield* next(e)
      ok = true
      const u = r.usage
      const row: RequestRow = {
        ...base,
        model: u?.model ?? e.model,
        ms: (await $.clock.now()) - at,
        input: u?.input_tokens ?? 0,
        output: u?.output_tokens ?? 0,
        cacheRead: u?.cache_read_input_tokens ?? 0,
        cacheWrite: u?.cache_creation_input_tokens ?? 0,
        stop: r.stopReason ?? 'none',
      }
      await update($, requests, list => [...list, row].slice(-KEEP))
      void dropDetail($, row.seq - KEEP)
      await writeDetail($, row, {
        ...meta,
        sent: await sent,
        parts: {
          ...(await parts),
          ...(agent === 'main' ? await transcriptParts($, row.model, at).catch(() => undefined) : undefined),
        },
        response: {
          answer: cut(r.answer),
          toolUses: r.toolUses.map(t => ({ name: t.name, input: cut(json(t.input)) })),
          serverToolUses: (r.serverToolUses ?? []).map(t => ({ name: (t as { name?: string }).name ?? 'server tool' })),
        },
      })
      await writeData($)
      return r
    } finally {
      if (!ok) {
        const row: RequestRow = {
          ...base,
          ms: (await $.clock.now()) - at,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          stop: 'error',
        }
        await update($, requests, list => [...list, row].slice(-KEEP))
        void dropDetail($, row.seq - KEEP)
        await writeDetail($, row, { ...meta, sent: await sent, parts: await parts, response: null })
        await writeData($)
      }
    }
  })
}
