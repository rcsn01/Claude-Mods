#!/usr/bin/env node
// request-proxy: a local logging proxy for Claude Code's API traffic.
//
//   node request-proxy/proxy.mjs            # listens on 127.0.0.1:8787
//   ANTHROPIC_BASE_URL=http://127.0.0.1:8787 claude
//   open http://127.0.0.1:8787/             # live dashboard
//
// Every request is forwarded to the upstream API byte for byte and the
// response streamed back as it arrives. Each request/response pair is
// recorded (auth headers removed) under ~/.claude/request-log/proxy/.
//
// Env: PORT (8787), UPSTREAM (https://api.anthropic.com), LOG_DIR.

import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.env.PORT ?? 8787)
const UPSTREAM = (process.env.UPSTREAM ?? 'https://api.anthropic.com').replace(/\/$/, '')
const ROOT = process.env.LOG_DIR ?? join(homedir(), '.claude', 'request-log', 'proxy')
const RUN = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const RUN_DIR = join(ROOT, RUN)
const PARTS_DIR = join(ROOT, 'parts')
const HERE = dirname(fileURLToPath(import.meta.url))
const KEEP = 2000

mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 })
mkdirSync(PARTS_DIR, { recursive: true, mode: 0o700 })

// ---------- redaction ----------

const SECRET_HEADER = /^(authorization|proxy-authorization|x-api-key|cookie|set-cookie)$|token|secret|key$/i
const redactHeaders = h => {
  const out = {}
  for (const [k, v] of Object.entries(h)) out[k] = SECRET_HEADER.test(k) ? '<redacted>' : v
  return out
}

// ---------- storage ----------
// The system prompt and tool list repeat on almost every request, so each
// distinct version is stored once under parts/<sha>.json.gz.

const sha = s => createHash('sha256').update(s).digest('hex').slice(0, 16)

const putPart = value => {
  const text = JSON.stringify(value)
  const id = sha(text)
  const file = join(PARTS_DIR, `${id}.json.gz`)
  if (!existsSync(file)) writeFileSync(file, gzipSync(text), { mode: 0o600 })
  return id
}
const getPart = id => JSON.parse(gunzipSync(readFileSync(join(PARTS_DIR, `${id}.json.gz`))).toString())

const summaries = []
let seq = 0

const save = record => {
  const { body } = record.request
  if (body && typeof body === 'object') {
    const b = { ...body }
    if (b.system !== undefined) b.system = { $part: putPart(b.system) }
    if (b.tools !== undefined) b.tools = { $part: putPart(b.tools) }
    record = { ...record, request: { ...record.request, body: b } }
  }
  writeFileSync(join(RUN_DIR, `${record.seq}.json.gz`), gzipSync(JSON.stringify(record)), { mode: 0o600 })
}

const load = n => {
  const r = JSON.parse(gunzipSync(readFileSync(join(RUN_DIR, `${n}.json.gz`))).toString())
  const b = r.request.body
  if (b && typeof b === 'object') {
    for (const k of ['system', 'tools']) if (b[k] && b[k].$part) b[k] = getPart(b[k].$part)
  }
  return r
}

// ---------- response parsing ----------

/** Rebuilds the message from a messages-API SSE stream. */
const parseSSE = text => {
  let msg = null
  const blocks = []
  const partialJson = {}
  for (const chunk of text.split(/\n\n/)) {
    const line = chunk.split('\n').find(l => l.startsWith('data:'))
    if (!line) continue
    let ev
    try { ev = JSON.parse(line.slice(5).trim()) } catch { continue }
    switch (ev.type) {
      case 'message_start':
        msg = { ...ev.message, content: [] }
        break
      case 'content_block_start':
        blocks[ev.index] = { ...ev.content_block }
        if (blocks[ev.index].type === 'tool_use' || blocks[ev.index].type === 'server_tool_use') partialJson[ev.index] = ''
        break
      case 'content_block_delta': {
        const b = blocks[ev.index] ?? (blocks[ev.index] = { type: 'unknown' })
        const d = ev.delta
        if (d.type === 'text_delta') b.text = (b.text ?? '') + d.text
        else if (d.type === 'thinking_delta') b.thinking = (b.thinking ?? '') + d.thinking
        else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature
        else if (d.type === 'input_json_delta') partialJson[ev.index] = (partialJson[ev.index] ?? '') + d.partial_json
        else if (d.type === 'citations_delta') (b.citations ??= []).push(d.citation)
        break
      }
      case 'content_block_stop':
        if (partialJson[ev.index] !== undefined) {
          try { blocks[ev.index].input = partialJson[ev.index] ? JSON.parse(partialJson[ev.index]) : {} }
          catch { blocks[ev.index].input = partialJson[ev.index] }
        }
        break
      case 'message_delta':
        if (msg) {
          Object.assign(msg, ev.delta)
          msg.usage = { ...msg.usage, ...ev.usage }
        }
        break
      case 'error':
        msg = { ...(msg ?? {}), error: ev.error }
        break
    }
  }
  if (msg) msg.content = blocks.filter(Boolean)
  return msg
}

const summarize = record => {
  const b = record.request.body ?? {}
  const m = record.response.message ?? {}
  const u = m.usage ?? {}
  const isMessages = /\/v1\/messages(\?|$)/.test(record.request.path)
  return {
    seq: record.seq,
    at: record.at,
    ms: record.ms,
    method: record.request.method,
    path: record.request.path,
    kind: isMessages ? 'messages' : record.request.path.replace(/\?.*/, ''),
    status: record.response.status,
    model: b.model ?? m.model ?? '',
    stream: b.stream === true,
    messages: Array.isArray(b.messages) ? b.messages.length : 0,
    tools: Array.isArray(b.tools) ? b.tools.length : 0,
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
    stop: m.stop_reason ?? (m.error ? 'error' : record.response.status >= 400 ? `http ${record.response.status}` : ''),
    reqBytes: record.request.bytes,
    session: record.request.headers['x-claude-code-session-id'] ?? '',
  }
}

// Earlier runs' summaries are not reloaded: each run starts a fresh list.

// ---------- proxy ----------

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host', 'content-length', 'accept-encoding', 'proxy-connection'])

const readBody = req => new Promise((resolve, reject) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => resolve(Buffer.concat(chunks)))
  req.on('error', reject)
})

const proxy = async (req, res) => {
  const started = Date.now()
  const n = ++seq
  const raw = await readBody(req)
  const headers = {}
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v

  let reqBody = null
  const ctype = String(req.headers['content-type'] ?? '')
  if (raw.length) {
    if (ctype.includes('json')) { try { reqBody = JSON.parse(raw.toString('utf8')) } catch { reqBody = raw.toString('utf8') } }
    else reqBody = `[${raw.length} bytes of ${ctype || 'binary'}]`
  }

  const record = {
    seq: n,
    at: started,
    ms: 0,
    request: { method: req.method, path: req.url, headers: redactHeaders(req.headers), bytes: raw.length, body: reqBody },
    response: { status: 0, headers: {}, message: null, body: null },
  }

  let upstream
  try {
    upstream = await fetch(UPSTREAM + req.url, {
      method: req.method,
      headers,
      body: raw.length && req.method !== 'GET' && req.method !== 'HEAD' ? raw : undefined,
      redirect: 'manual',
    })
  } catch (err) {
    res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'proxy_error', message: String(err) } }))
    record.response = { status: 502, headers: {}, message: { error: { message: String(err) } }, body: null }
    record.ms = Date.now() - started
    finish(record)
    return
  }

  const outHeaders = {}
  upstream.headers.forEach((v, k) => { if (!HOP.has(k) && k !== 'content-encoding') outHeaders[k] = v })
  res.writeHead(upstream.status, outHeaders)

  const chunks = []
  if (upstream.body) {
    try {
      for await (const chunk of upstream.body) {
        res.write(chunk)
        chunks.push(Buffer.from(chunk))
      }
    } catch (err) {
      record.response.streamError = String(err)
    }
  }
  res.end()

  const text = Buffer.concat(chunks).toString('utf8')
  const rtype = upstream.headers.get('content-type') ?? ''
  record.response.status = upstream.status
  record.response.headers = redactHeaders(Object.fromEntries(upstream.headers))
  if (rtype.includes('text/event-stream')) record.response.message = parseSSE(text)
  else if (rtype.includes('json')) {
    try {
      const j = JSON.parse(text)
      if (j && j.type === 'message') record.response.message = j
      else record.response.body = j
    } catch { record.response.body = text.slice(0, 200_000) }
  } else record.response.body = text.slice(0, 200_000)
  record.ms = Date.now() - started
  finish(record)
}

const finish = record => {
  try {
    summaries.push(summarize(record))
    if (summaries.length > KEEP) summaries.shift()
    save(record)
  } catch (err) {
    console.error(`[request-proxy] could not record #${record.seq}: ${err}`)
  }
  const s = summaries.at(-1)
  if (s && s.seq === record.seq) {
    console.log(`#${s.seq} ${s.method} ${s.path.replace(/\?.*/, '')} ${s.status} ${s.model} in=${s.input} cr=${s.cacheRead} cw=${s.cacheWrite} out=${s.output} ${(s.ms / 1000).toFixed(1)}s`)
  }
}

// ---------- dashboard ----------

const DASH = join(HERE, 'dashboard.html')

const json = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

const dashboard = (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/' || url.pathname === '/__dash' || url.pathname === '/__dash/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(readFileSync(DASH))
    return true
  }
  if (url.pathname === '/__api/list') {
    const since = Number(url.searchParams.get('since') ?? 0)
    json(res, 200, { run: RUN, upstream: UPSTREAM, latest: seq, items: summaries.filter(s => s.seq > since) })
    return true
  }
  const m = url.pathname.match(/^\/__api\/req\/(\d+)$/)
  if (m) {
    try { json(res, 200, load(Number(m[1]))) } catch { json(res, 404, { error: 'not found' }) }
    return true
  }
  return false
}

const server = createServer((req, res) => {
  if (req.method === 'GET' && dashboard(req, res)) return
  proxy(req, res).catch(err => {
    console.error('[request-proxy]', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`request-proxy on http://127.0.0.1:${PORT} → ${UPSTREAM}`)
  console.log(`  dashboard:  http://127.0.0.1:${PORT}/`)
  console.log(`  use with:   ANTHROPIC_BASE_URL=http://127.0.0.1:${PORT} claude`)
  console.log(`  recording:  ${RUN_DIR}`)
})
server.on('error', err => {
  console.error(`[request-proxy] ${err.message}`)
  process.exit(1)
})
