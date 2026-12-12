import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow } from '../types'

const PANE = 'agent-dashboard'
const MAIN = 'main'
const agents = atom({ plugin: 'agent-dashboard', key: 'agents' } as const, [], {
  shape: 'agents-1',
})

// One short line saying what a tool call is doing.
export function activityOf(tool: string, input: Record<string, unknown>): string {
  const pick = (...keys: string[]) => {
    for (const k of keys) if (typeof input[k] === 'string') return input[k] as string
    return ''
  }
  const what = pick('description', 'command', 'file_path', 'path', 'pattern', 'url', 'query', 'prompt')
  const short = what.replace(/\s+/g, ' ').trim()

  return short ? `${tool}: ${short.length > 60 ? short.slice(0, 59) + '…' : short}` : tool
}

async function patch($: EngineInterface, id: string, change: (row: AgentRow) => AgentRow, fresh?: () => AgentRow) {
  await update($, agents, list => {
    const at = list.findIndex(one => one.id === id)
    if (at === -1) return fresh ? [...list, change(fresh())].slice(-50) : list
    return list.map((one, i) => (i === at ? change(one) : one))
  })
}

const blank = (id: string, now: number): AgentRow => ({
  id,
  label: id === MAIN ? 'Main conversation' : `Agent ${id.slice(0, 8)}`,
  type: id === MAIN ? 'main' : 'subagent',
  status: 'running',
  activity: 'starting',
  tools: 0,
  startedAt: now,
})

function age(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

const MARK: Record<AgentRow['status'], string> = { running: '●', idle: '○', done: '✓', failed: '✗' }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'agent-board', description: 'Open the agent dashboard pane' })
    void $.ui.open({ id: PANE, title: 'Agents' })
    return started
  })

  on('command.run', { command: 'agent-board' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Agents' })
    return { text: 'Agent dashboard opened.' }
  })

  // A subagent is born: name it by its task.
  on('agent.spawn', async ($, e, next) => {
    const ran = await next(e)
    if (ran.agentId) {
      const now = await $.clock.now()
      await patch(
        $,
        ran.agentId,
        row => ({ ...row, label: e.description || row.label, type: e.subagentType, status: 'running' }),
        () => blank(ran.agentId!, now),
      )
    }
    return ran
  })

  on('turn.start', async ($, e, next) => {
    const id = e.agentId ?? MAIN
    const now = await $.clock.now()
    await patch(
      $,
      id,
      row => ({ ...row, status: 'running', activity: 'thinking', startedAt: id === MAIN ? now : row.startedAt, endedAt: undefined, tools: id === MAIN ? 0 : row.tools }),
      () => blank(id, now),
    )
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId ?? MAIN
    const now = await $.clock.now()
    await patch(
      $,
      id,
      row => ({ ...row, status: 'running', activity: activityOf(e.tool, e as unknown as Record<string, unknown>), tools: row.tools + 1 }),
      () => blank(id, now),
    )
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId ?? MAIN
    const now = await $.clock.now()
    const failed = e.reason === 'error' || e.reason === 'refusal'
    await patch($, id, row => ({
      ...row,
      status: failed ? 'failed' : id === MAIN ? 'idle' : 'done',
      activity: e.reason === 'aborted' ? 'interrupted' : failed ? `ended: ${e.reason}` : id === MAIN ? 'waiting for you' : 'finished',
      endedAt: now,
    }))
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, agents)
    const now = await $.clock.now()
    const order = { running: 0, idle: 1, failed: 2, done: 3 } as const
    const rows = [...list].sort((a, b) => order[a.status] - order[b.status] || b.startedAt - a.startedAt)
    const running = list.filter(one => one.status === 'running').length
    const finished = list.some(one => one.status === 'done' || one.status === 'failed')

    return (
      <Box flexDirection="column">
        <Text bold>
          {running} running · {list.length} tracked
        </Text>
        {rows.length === 0 && <Text dimColor>No activity yet.</Text>}
        {rows.map(row => (
          <Box flexDirection="column">
            <Text color={row.status === 'failed' ? 'red' : row.status === 'running' ? 'green' : undefined} dimColor={row.status === 'done'}>
              {MARK[row.status]} {row.label} ({row.type}) · {row.tools} tools · {age((row.endedAt ?? now) - row.startedAt)}
            </Text>
            <Text dimColor>  {row.activity}</Text>
          </Box>
        ))}
        {finished && (
          <Button
            key="clear"
            label="Clear finished"
            onPress={() => update($, agents, l => l.filter(one => one.status === 'running' || one.status === 'idle'))}
          />
        )}
      </Box>
    )
  })
}
