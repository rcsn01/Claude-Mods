export type SessionName = string | null
export type TranscriptPath = string | null

declare module 'claude-code' {
  interface PluginState {
    'session-name': { name: SessionName; transcript: TranscriptPath }
  }
}
