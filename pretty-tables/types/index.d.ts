/** Whether the session draws Claude Code's own tables instead of pretty-tables' grids. */
export type IsOff = boolean

declare module 'claude-code' {
  interface PluginState {
    'pretty-tables': { isOff: IsOff }
  }
}
