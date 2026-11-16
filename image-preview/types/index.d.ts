export type Preview = { id: number; path: string; width: number; height: number }

declare module 'claude-code' {
  interface PluginState {
    'image-preview': { previews: Preview[]; dir: string | null; isHidden: boolean }
  }
}
