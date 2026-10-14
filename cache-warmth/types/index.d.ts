export type LastRequestAt = number | null
export type WarmthLine = string | null

declare module 'claude-code' {
  interface PluginState {
    'cache-warmth': { lastRequestAt: LastRequestAt; line: WarmthLine; hasWarned: boolean }
  }
}
