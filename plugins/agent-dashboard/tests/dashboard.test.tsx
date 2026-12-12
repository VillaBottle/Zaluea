import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'agent-dashboard',
  component: 'Pane',
  requestId: 'agent-dashboard',
  props: {
    title: 'Agents',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

function engine(on: On) {
  const clock = mock.clock(on, { now: 0 })
  on('command.register', () => ({ value: { command: 'agent-board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('agent.spawn', () => ({ agentId: 'agent-42', model: 'sonnet' }))
  return clock
}

test('the pane shows the main loop and a subagent, what each does and how each ended', async ($, on) => {
  const clock = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.turn.start({ text: 'fix the bug', turnId: 't1' })
  await $.tool.call({ tool: 'Grep', pattern: 'parseToken' })
  await $.agent.spawn({ prompt: 'Find callers', description: 'Find token callers', subagentType: 'Explore' } as never)
  await $.turn.start({ text: 'Find callers', turnId: 't2', agentId: 'agent-42' })
  await $.tool.call({ tool: 'Read', file_path: 'src/auth/token.ts', agentId: 'agent-42' })
  await clock.advance(75_000)

  for (const surface of ['terminal', 'desktop', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /running/ }))?.text).toBe('2 running · 2 tracked')
    expect((await ui.find({ type: 'Text', text: /Find token callers/ }))?.text).toBe('● Find token callers (Explore) · 1 tools · 1m15s')
    expect(await ui.find({ type: 'Text', text: /Read: src\/auth\/token.ts/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Grep: parseToken/ })).toBeDefined()
    await ui.unmount()
  }

  await $.turn.complete({ turnId: 't2', agentId: 'agent-42', reason: 'answer', isAborted: false } as never)
  await $.turn.complete({ turnId: 't1', reason: 'answer', isAborted: false } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Find token callers/ }))?.text).toContain('✓ Find token callers')
  expect(await ui.find({ type: 'Text', text: /waiting for you/ })).toBeDefined()

  // Clearing drops the finished subagent and keeps the main loop.
  await ui.press({ key: 'clear' })
  expect(await ui.find({ type: 'Text', text: /Find token callers/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /tracked/ }))?.text).toBe('0 running · 1 tracked')
  await ui.unmount()
})

test('an empty dashboard says so', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'No activity yet.' })).toBeDefined()
  await ui.unmount()
})
