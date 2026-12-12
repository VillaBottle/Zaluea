export type AgentRow = {
  id: string
  label: string
  type: string
  status: 'running' | 'idle' | 'done' | 'failed'
  activity: string
  tools: number
  startedAt: number
  endedAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'agent-dashboard': { agents: Shaped<AgentRow[]> }
  }
}
