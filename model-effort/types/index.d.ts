export type ModelName = string | null
export type EffortLevel = string | null

declare module 'claude-code' {
  interface PluginState {
    'model-effort': { model: ModelName; effort: EffortLevel }
  }
}
