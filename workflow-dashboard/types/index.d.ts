/** one phase of a workflow, from its script's meta.phases */
export type Phase = {
  title: string
  detail: string
  /** script when its detail says it runs a command or a script file, else agents */
  kind: 'script' | 'agents'
}

/** what a workflow script says of itself (its meta), and the workflow it runs as its steps, if any */
export type RunDef = {
  name: string
  description: string
  whenToUse: string
  /** the script file it was read from */
  path: string
  phases: Phase[]
  /** a workflow this one runs with workflow({ scriptPath }) or workflow('name') */
  childPath?: string
  childName?: string
  /** when its phases are another workflow's: that workflow's name */
  via?: string
}

export type AgentRow = {
  /** this agent's place among the run's agent() calls, from 1 */
  index: number
  /** the subagent's id, once started */
  agentId?: string
  /** the label the script gave it, or the first words of its prompt */
  label: string
  /** the run's phase its label names; '' when none does */
  phase: string
  model: string
  startedAt: number
  endedAt?: number
  status: 'running' | 'done' | 'failed' | 'aborted'
  inputTokens?: number
  outputTokens?: number
  /** what the script asked it, cut short */
  prompt?: string
  /** what it answered at the end of its turn, cut short */
  answer?: string
}

export type RunRow = {
  runId: string
  taskId: string
  name: string
  /** the args the run was given, as JSON, cut short */
  args: string
  scriptPath?: string
  transcriptDir?: string
  startedAt: number
  endedAt?: number
  status: 'running' | 'completed' | 'failed' | 'killed' | 'finished'
  agents: AgentRow[]
  /** the run's script, as read when it started */
  def?: RunDef
}

declare module 'claude-code' {
  interface PluginState {
    'workflow-dashboard': { runs: Shaped<RunRow[]> }
  }
}
