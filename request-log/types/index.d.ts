export type RequestRow = {
  /** turnId:index:agent, unique per request */
  id: string
  /** 1-based sequence number in this session; names the detail file req/<seq>.js */
  seq: number
  /** epoch ms when the request was sent */
  at: number
  /** wall-clock duration of the request, ms */
  ms: number
  /** 'main', or the subagent's id */
  agent: string
  model: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** stop reason, or 'error' / 'none' */
  stop: string
}

declare module 'claude-code' {
  interface PluginState {
    'request-log': { requests: Shaped<RequestRow[]>; seq: number }
  }
}
