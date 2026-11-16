export type GitBranch = string | null

declare module 'claude-code' {
  interface PluginState {
    'git-branch': { branch: GitBranch }
  }
}
