import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, Phase, RunDef, RunRow } from '../types'

// A live dashboard of every workflow run, for any workflow: a static page in ~/.claude/workflow-dashboard/<session>/
// that re-loads the sibling data.js every second. This module writes data.js at each workflow event, and on a timer.
//
// What it knows of a workflow comes from the workflow's own script: its meta (name, description, phases), read from
// the script the Workflow call ran (the run's persisted copy), and from saved workflow files it finds. Agents are put
// under a phase when their label starts with the phase's name (`review:bugs` under "Review").
//
// One optional extra: the hygieneDir option names a folder holding runs/<agent>/<stamp>/ result folders (the Jira
// hygiene agents' layout); its runs, open questions and change log get tabs of their own. Empty turns it off.

const KEEP_RUNS = 50
const TICK_MS = 3000
/** characters kept of each agent's prompt and answer */
const TEXT_CHARS = 4000
/** characters kept of a workflow's script, for its page */
const SOURCE_CHARS = 60_000

const runs = atom({ plugin: 'workflow-dashboard', key: 'runs' } as const, [], { shape: 'runs-2' })

let webDir: string | undefined
let homeDir: string | undefined
let ticking: (() => void) | undefined

const home = async ($: EngineInterface): Promise<string> => {
  homeDir ??= (await $.process.run(['/usr/bin/printenv', 'HOME'])).stdout.trim()
  return homeDir
}

const findWebDir = async ($: EngineInterface): Promise<string> => {
  if (webDir) return webDir
  webDir = `${await home($)}/.claude/workflow-dashboard/${await $.session.id()}`
  return webDir
}

const short = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

const labelOf = (description: string | undefined, prompt: string): string => {
  const d = (description ?? '').trim()
  if (d) return short(d, 80)
  const first = prompt.split('\n').map(l => l.trim()).find(Boolean) ?? 'agent'
  return short(first, 80)
}

const toJson = (v: unknown): string => {
  try {
    return JSON.stringify(v) ?? ''
  } catch {
    return String(v)
  }
}

const readText = async ($: EngineInterface, path: string): Promise<string | undefined> => {
  try {
    const t = await $.fs.read(path)
    return typeof t === 'string' ? t : undefined
  } catch {
    return undefined
  }
}

const readJson = async ($: EngineInterface, path: string): Promise<unknown> => {
  const t = await readText($, path)
  if (t === undefined) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

const list = async ($: EngineInterface, path: string) => {
  try {
    const got = await $.fs.list(path)
    return Array.isArray(got) ? got : []
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------------------------- workflow scripts

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * The phase an agent belongs to, from its label: the label's first part (before `:` or `/`) is the phase's name,
 * or its first word (`review:bugs` and `Review 2` both go under "Review", `find:list` under "Find"). '' for none.
 */
export const matchPhase = (label: string, phases: readonly Phase[]): string => {
  const head = norm(label.split(/[:/]/)[0] ?? '')
  if (!head) return ''
  const first = head.split(' ')[0]!
  for (const p of phases) {
    const t = norm(p.title)
    if (t === head || t === first || t.split(' ')[0] === first) return p.title
  }
  for (const p of phases) if (head.startsWith(norm(p.title))) return p.title
  return ''
}

/** a string value in a JS object literal: `key: '...'`, `key: "..."` or a plain template */
const str = (src: string, key: string): string => {
  const m = new RegExp(`\\b${key}\\s*:\\s*(['"\`])((?:(?!\\1)[^\\\\]|\\\\.)*)\\1`).exec(src)
  return m ? m[2]!.replace(/\\(.)/g, '$1') : ''
}

/** a phase is a script step when its detail says it runs one: a command, a .py or .sh file, a script */
const kindOf = (detail: string): Phase['kind'] =>
  /(\.py|\.sh|\.js)\b|\b(script|command|bash|python3?|node|cli)\b/i.test(detail)
    && !/\b(agents?|skeptics?|judges?|reviewers?)\b[^.]*\b(read|judge|refute|review|decide|record)/i.test(detail)
    ? 'script' : 'agents'

/** the meta of a workflow script: what the dashboard shows of it */
export const parseScript = (src: string, path: string): RunDef | undefined => {
  const at = /export\s+const\s+meta\s*=\s*\{/.exec(src)
  if (!at) return undefined
  // the meta literal: from its brace to the matching one
  let depth = 0, end = at.index + at[0].length - 1
  for (let i = end; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) { end = i; break }
  }
  const meta = src.slice(at.index + at[0].length, end)
  const phases: Phase[] = []
  const block = /\bphases\s*:\s*\[([\s\S]*)\]/.exec(meta)?.[1] ?? ''
  for (const m of block.matchAll(/\{([^{}]*)\}/g)) {
    const title = str(m[1]!, 'title')
    if (!title) continue
    const detail = str(m[1]!, 'detail')
    phases.push({ title, detail, kind: kindOf(detail) })
  }
  const childPath = /\bworkflow\(\s*\{\s*scriptPath\s*:\s*(['"`])([^'"`]+)\1/.exec(src)?.[2]
  const childName = /\bworkflow\(\s*(['"`])([^'"`]+)\1/.exec(src)?.[2]
  return {
    name: str(meta, 'name') || (path.split('/').pop() ?? 'workflow').replace(/\.[a-z]+$/, ''),
    description: str(meta, 'description'), whenToUse: str(meta, 'whenToUse'), path, phases,
    childPath, childName,
  }
}

type Definition = RunDef & { origin: string; source?: string; mtime?: number }

/** every workflow file read, by path, kept while its file is unchanged */
const scripts = new Map<string, Definition>()

const readScript = async ($: EngineInterface, path: string, origin: string, mtime?: number): Promise<Definition | undefined> => {
  const hit = scripts.get(path)
  if (hit && (mtime === undefined || hit.mtime === mtime)) return hit
  const src = await readText($, path)
  if (src === undefined) return undefined
  const def = parseScript(src, path)
  if (!def) return undefined
  const got: Definition = { ...def, origin, source: short(src, SOURCE_CHARS), mtime }
  scripts.set(path, got)
  return got
}

/** a workflow's steps: its own phases, or, when it lists none and runs another workflow, that one's */
const stepsOf = async ($: EngineInterface, def: Definition, dirs: string[]): Promise<RunDef> => {
  if (def.phases.length) return def
  let child: Definition | undefined
  if (def.childPath) child = await readScript($, def.childPath, def.origin)
  if (!child && def.childName) {
    for (const d of dirs) {
      child = await readScript($, `${d}/${def.childName}.js`, def.origin)
      if (child) break
    }
  }
  return child ? { ...def, phases: child.phases, via: child.name } : def
}

/** the folders saved workflows live in: the option's, ~/.claude/workflows, and .claude/workflows from the session's folder up */
const workflowDirs = async ($: EngineInterface): Promise<string[]> => {
  const h = await home($)
  const out = [...extraDirs, `${h}/.claude/workflows`]
  let dir = ''
  try {
    dir = await $.session.cwd()
  } catch {
    // no folder
  }
  for (let i = 0; dir && dir !== '/' && dir !== h && i < 8; i++) {
    out.push(`${dir}/.claude/workflows`)
    dir = dir.replace(/\/[^/]+$/, '')
  }
  return [...new Set(out)]
}

const readDefinitions = async ($: EngineInterface): Promise<Definition[]> => {
  const dirs = await workflowDirs($)
  const out: Definition[] = []
  for (const dir of dirs) {
    for (const f of await list($, dir)) {
      if (!/\.(js|mjs|ts)$/.test(f.name)) continue
      const def = await readScript($, `${dir}/${f.name}`, dir, f.mtimeMs)
      if (def) out.push({ ...def, ...(await stepsOf($, def, dirs)) })
    }
  }
  // the workflows this session ran that aren't saved anywhere listed (inline scripts, other folders)
  for (const r of await read($, runs)) {
    if (!r.def || out.some(d => d.name === r.def!.name)) continue
    const def = scripts.get(r.def.path)
    out.push({ ...(def ?? { origin: 'run' }), ...r.def, origin: 'ran in this session' })
  }
  return out.filter((d, i) => out.findIndex(x => x.name === d.name) === i)
}

// ---------------------------------------------------------------------------------------------- run folders (optional)

type HyCounts = Record<string, number>
type HyRun = {
  agent: string
  stamp: string
  started?: string
  projects?: string[]
  since?: string
  /** found, proposed, planned, applied */
  stage: string
  counts: HyCounts
  applied?: HyCounts
  report?: string
  dir: string
}
type Waiting = { agent: string; run: string; key: string; why: string; changes: string[] }
type Change = { time: string; agent: string; key: string; op: string; ok: boolean; note?: string; run: string }

const cache = new Map<string, { sig: string; run: HyRun; waiting: Waiting[] }>()


const describe = (ch: Record<string, unknown>): string => {
  const op = String(ch.op ?? '')
  const v = ch.to ?? ch.label ?? ch.name ?? ch.value ?? ch.date ?? ch.summary ?? ''
  return v ? `${op} → ${String(v)}` : op
}

type Plan = {
  changes?: unknown[]; needs_person?: Record<string, unknown>[]; dropped?: unknown[]; rejected?: unknown[]
  skipped?: unknown[]; missing?: unknown[]; unverified?: unknown[]
}

const readHyRun = async ($: EngineInterface, agent: string, dir: string, stamp: string) => {
  const entries = await list($, dir)
  const sig = entries.map(e => `${e.name}:${e.mtimeMs}`).sort().join('|')
    + `|p${(await list($, `${dir}/proposals`)).length}|s${(await list($, `${dir}/skips`)).length}`
  const hit = cache.get(dir)
  if (hit && hit.sig === sig) return hit
  const names = new Set(entries.map(e => e.name))
  const meta = ((await readJson($, `${dir}/run.json`)) ?? {}) as Record<string, unknown>
  const cands = ((await readJson($, `${dir}/candidates.json`)) ?? {}) as Record<string, unknown[]>
  const plan = (names.has('plan.json') ? await readJson($, `${dir}/plan.json`) : undefined) as Plan | undefined
  const applied = (names.has('applied.json') ? await readJson($, `${dir}/applied.json`) : undefined) as
    { results?: { outcome?: string; key?: string }[] } | undefined
  const counts: HyCounts = {
    candidates: (cands.candidates ?? []).length,
    left_over: (cands.left_over ?? []).length,
    report_only: (cands.report_only ?? []).length,
    proposals: (await list($, `${dir}/proposals`)).length,
  }
  if (plan) {
    for (const k of ['changes', 'needs_person', 'dropped', 'rejected', 'skipped', 'missing', 'unverified'] as const) {
      counts[k] = (plan[k] ?? []).length
    }
  }
  let done: HyCounts | undefined
  const closed = new Set<string>()
  if (applied?.results) {
    done = {}
    for (const r of applied.results) {
      const o = String(r.outcome ?? '')
      const k = o.startsWith('applied with') ? 'problems' : o.startsWith('applied') ? 'applied'
        : o.startsWith('skipped') ? 'skipped' : o.startsWith('stopped') ? 'stopped'
        : o.startsWith('needs') ? 'needs_person' : o.startsWith('left') ? 'left' : 'failed'
      done[k] = (done[k] ?? 0) + 1
      if (k === 'applied' && r.key) closed.add(r.key)
    }
  }
  const run: HyRun = {
    agent, stamp, dir,
    started: meta.started as string | undefined,
    projects: meta.projects as string[] | undefined,
    since: meta.since as string | undefined,
    stage: applied ? 'applied' : plan ? 'planned' : counts.proposals ? 'proposed' : 'found',
    counts, applied: done,
    report: names.has('report.md') ? `${dir}/report.md` : undefined,
  }
  const waiting: Waiting[] = (plan?.needs_person ?? [])
    .filter(p => !closed.has(String(p.key ?? '')))
    .map(p => ({
      agent, run: stamp, key: String(p.key ?? p.candidate ?? ''), why: short(String(p.why ?? ''), 400),
      changes: ((p.changes ?? []) as Record<string, unknown>[]).map(describe),
    }))
  const got = { sig, run, waiting }
  cache.set(dir, got)
  return got
}

const readHygiene = async ($: EngineInterface, base: string) => {
  if (!base) return undefined
  const agents: { agent: string; runs: HyRun[] }[] = []
  const waiting: Waiting[] = []
  const names = (await list($, `${base}/runs`)).filter(e => e.kind === 'dir').map(e => e.name).sort()
  for (const agent of names) {
    const stamps = (await list($, `${base}/runs/${agent}`)).filter(e => e.kind === 'dir').map(e => e.name).sort().reverse()
    const rs: HyRun[] = []
    for (const [i, stamp] of stamps.slice(0, 10).entries()) {
      const got = await readHyRun($, agent, `${base}/runs/${agent}/${stamp}`, stamp)
      rs.push(got.run)
      if (i === 0) waiting.push(...got.waiting)       // the latest plan's open questions
    }
    agents.push({ agent, runs: rs })
  }
  const changes: Change[] = []
  try {
    const r = await $.process.run(['/usr/bin/tail', '-n', '150', `${base}/logs/changes.jsonl`])
    for (const line of r.stdout.split('\n').reverse()) {
      if (!line.trim()) continue
      try {
        const j = JSON.parse(line) as Record<string, unknown>
        changes.push({
          time: String(j.time ?? ''), agent: String(j.agent ?? ''), key: String(j.key ?? ''), op: String(j.op ?? ''),
          ok: j.ok === true, note: j.note ? String(j.note) : undefined, run: String(j.run ?? ''),
        })
      } catch {
        // a half-written line
      }
    }
  } catch {
    // no log yet
  }
  return { dir: base, agents, waiting, changes }
}


// ---------------------------------------------------------------------------------------------- data.js

let hygieneDir = ''
let jiraSite = ''
let extraDirs: string[] = []
/** what the timer last read: workflow events write with these, so they never wait on a folder read */
let hygiene: Awaited<ReturnType<typeof readHygiene>>
let definitions: Definition[] = []

/** data.js: the runs now, and the folders as last read (`fresh` reads them again first) */
const writeData = async ($: EngineInterface, fresh = false): Promise<void> => {
  if (fresh) {
    hygiene = await readHygiene($, hygieneDir).catch(() => hygiene)
    definitions = await readDefinitions($).catch(() => definitions)
  }
  const dir = await findWebDir($)
  const data = {
    updatedAt: await $.clock.now(),
    sessionId: await $.session.id(),
    runs: await read($, runs),
    definitions: definitions.map(({ mtime: _m, ...d }) => d),
    hygiene,
    jiraSite,
  }
  await $.fs.write(`${dir}/data.js`, `window.__workflowDashboard(${JSON.stringify(data)});\n`)
}

/** a write from an event hook: never lets a failed write fail the event */
const flush = async ($: EngineInterface): Promise<void> => {
  await writeData($).catch(() => undefined)
}

const writePage = async ($: EngineInterface): Promise<string> => {
  const dir = await findWebDir($)
  const html = await $.fs.read(`${$.plugin.root}/web/index.html`)
  await $.fs.write(`${dir}/index.html`, html as string)
  await writeData($, true)
  return `${dir}/index.html`
}

const editRun = async ($: EngineInterface, runId: string, fn: (r: RunRow) => RunRow): Promise<void> => {
  await update($, runs, rs => rs.map(r => (r.runId === runId ? fn(r) : r)))
}

const editAgent = async ($: EngineInterface, agentId: string, fn: (a: AgentRow) => AgentRow): Promise<boolean> => {
  let hit = false
  await update($, runs, rs => rs.map(r => {
    if (!r.agents.some(a => a.agentId === agentId)) return r
    hit = true
    return { ...r, agents: r.agents.map(a => (a.agentId === agentId ? fn(a) : a)) }
  }))
  return hit
}

const ensureRun = async ($: EngineInterface, runId: string, at: number): Promise<void> => {
  if ((await read($, runs)).some(r => r.runId === runId)) return
  // an agent of a run this module didn't see start (started before a reload, or a resume)
  await update($, runs, rs => [...rs, {
    runId, taskId: '', name: 'workflow', args: '', startedAt: at, status: 'running', agents: [],
  } as RunRow].slice(-KEEP_RUNS))
}

/** the steps of the script a Workflow call ran: its persisted copy, the file it named, or the inline script */
const defOfCall = async ($: EngineInterface, input: { script?: string; scriptPath?: string; name?: string },
  res: { scriptPath?: string; workflowName?: string }): Promise<RunDef | undefined> => {
  const dirs = await workflowDirs($)
  let def: Definition | undefined
  for (const p of [res.scriptPath, input.scriptPath]) {
    if (!def && p) def = await readScript($, p, 'run')
  }
  if (!def && input.script) {
    const d = parseScript(input.script, res.scriptPath ?? 'inline script')
    if (d) def = { ...d, origin: 'run', source: short(input.script, SOURCE_CHARS) }
  }
  if (!def && input.name) {
    for (const d of dirs) {
      def = await readScript($, `${d}/${input.name}.js`, d)
      if (def) break
    }
  }
  if (!def) return undefined
  const { origin: _o, source: _s, mtime: _m, ...steps } = { ...def, ...(await stepsOf($, def, dirs)) }
  return steps
}

let given: Record<string, unknown> = {}

/** the settings: what the person set, else the manifest's defaults (read from plugin.json, so nothing is repeated here) */
const settle = async ($: EngineInterface): Promise<void> => {
  const m = (await readJson($, `${$.plugin.root}/.claude-plugin/plugin.json`)) as
    { userConfig?: Record<string, { default?: unknown }> } | undefined
  const value = (k: string): string => String(given[k] ?? m?.userConfig?.[k]?.default ?? '').trim().replace(/\/+$/, '')
  hygieneDir = value('hygieneDir')
  jiraSite = value('jiraSite')
  extraDirs = value('workflowDirs').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean)
}

export const register: Register = (on, options) => {
  given = options as Record<string, unknown>

  on('session.start', async ($, e, next) => {
    await settle($).catch(() => undefined)
    await $.command.register({ name: 'workflows-dashboard', description: 'Open the live workflow dashboard in your browser' })
    await $.command.register({ name: 'workflows-dashboard-clear', description: 'Clear finished runs from the workflow dashboard' })
    void writePage($).catch(() => undefined)
    ticking?.()
    ticking = $.clock.every(TICK_MS, () => {
      void writeData($, true).catch(() => undefined)
    })
    return next(e)
  })

  on('command.run', { command: 'workflows-dashboard' }, async $ => {
    if (!jiraSite && !hygieneDir) await settle($).catch(() => undefined)
    const page = await writePage($)
    const opener = (await $.fs.exists('/usr/bin/open')) ? '/usr/bin/open' : 'xdg-open'
    const r = await $.process.run([opener, page])
    return { text: r.exitCode === 0 ? `Opened ${page}` : `Open this in a browser: file://${page}` }
  })

  on('command.run', { command: 'workflows-dashboard-clear' }, async $ => {
    await update($, runs, rs => rs.filter(r => r.status === 'running'))
    await flush($)
    return { text: 'Finished runs cleared from the workflow dashboard.' }
  })

  // A run starts: the Workflow tool answers at once with its run and task ids; the run goes on in the background.
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const at = await $.clock.now()
    const r = await next(e)
    if (!('result' in r) || !r.result || r.isError) return r
    const res = r.result as { runId?: string; taskId?: string; workflowName?: string; scriptPath?: string; transcriptDir?: string }
    const input = e as unknown as { name?: string; args?: unknown; scriptPath?: string; script?: string }
    const runId = res.runId ?? res.taskId
    if (!runId) return r
    const def = await defOfCall($, input, res).catch(() => undefined)
    const row: RunRow = {
      runId, taskId: res.taskId ?? '', name: res.workflowName ?? def?.name ?? input.name ?? 'workflow',
      args: input.args === undefined ? '' : short(toJson(input.args), 300),
      scriptPath: res.scriptPath ?? input.scriptPath, transcriptDir: res.transcriptDir,
      startedAt: at, status: 'running', agents: [], def,
    }
    await update($, runs, rs => {
      const old = rs.find(x => x.runId === runId)
      // agents already filed under this run (a resume) keep their place, and get their phase from the script now known
      const agents = (old?.agents ?? []).map(a => ({ ...a, phase: matchPhase(a.label, def?.phases ?? []) }))
      return [...rs.filter(x => x.runId !== runId), { ...row, agents }].slice(-KEEP_RUNS)
    })
    await flush($)
    return r
  })

  // Each agent a workflow script's agent() starts.
  on('agent.spawn', async ($, e, next) => {
    if (!e.workflow) return next(e)
    const at = await $.clock.now()
    const runId = e.workflow.runId
    const index = e.workflow.agentIndex
    const label = labelOf(e.description, e.prompt)
    const r = await next(e)
    if (!runId) return r
    await ensureRun($, runId, at)
    const phases = (await read($, runs)).find(x => x.runId === runId)?.def?.phases ?? []
    const agent: AgentRow = {
      index, label, phase: matchPhase(label, phases), prompt: short(e.prompt, TEXT_CHARS),
      model: ('model' in r && r.model) ? r.model : (e.model ?? ''),
      agentId: 'agentId' in r ? r.agentId : undefined, startedAt: at,
      status: 'deny' in r && r.deny ? 'failed' : 'running',
      endedAt: 'deny' in r && r.deny ? at : undefined,
    }
    await editRun($, runId, run => ({
      ...run, agents: [...run.agents.filter(a => a.index !== index), agent].sort((a, b) => a.index - b.index),
    }))
    await flush($)
    return r
  })

  // An agent's turn ends: its agent() call is over.
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) return r
    const at = await $.clock.now()
    const status: AgentRow['status'] = e.isAborted ? 'aborted' : e.reason === 'answer' ? 'done' : 'failed'
    const hit = await editAgent($, e.agentId, a => ({
      ...a, status, endedAt: at, answer: short(e.answer ?? '', TEXT_CHARS),
      inputTokens: e.usage ? (e.usage as { input_tokens?: number }).input_tokens : a.inputTokens,
      outputTokens: e.usage ? (e.usage as { output_tokens?: number }).output_tokens : a.outputTokens,
    }))
    if (hit) await flush($)
    return r
  })

  // A run ends: its task notification reaches the main loop.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin?.kind === 'task-notification') {
      const at = await $.clock.now()
      const done = (await read($, runs)).filter(r => r.status === 'running'
        && ((r.taskId && e.text.includes(r.taskId)) || e.text.includes(r.runId)))
      if (done.length) {
        const word = (/<status>\s*([a-z_]+)\s*<\/status>/i.exec(e.text)?.[1] ?? '').toLowerCase()
        const status: RunRow['status'] = word === 'completed' ? 'completed' : word === 'failed' ? 'failed'
          : word === 'killed' || word === 'stopped' ? 'killed' : 'finished'
        for (const run of done) {
          await editRun($, run.runId, x => ({
            ...x, status, endedAt: at,
            agents: x.agents.map(a => (a.status === 'running' ? { ...a, status: status === 'completed' ? 'done' : 'aborted', endedAt: at } : a)),
          }))
        }
        await flush($)
      }
    }
    return next(e)
  })
}
