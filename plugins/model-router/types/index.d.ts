export type RouterMode = 'auto' | 'off' | 'always'
export type Decision = { turnId: string; tier: 'cheap' | 'full'; reason: string }

declare module 'claude-code' {
  interface PluginState {
    'model-router': { last: Decision | null }
  }
}
