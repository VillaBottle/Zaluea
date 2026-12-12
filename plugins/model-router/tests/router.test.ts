import { expect, mock, test } from 'claude-code/testing'
import type { EngineInterface, On } from 'claude-code'

import { classify } from '../hooks/register'

const RUN = { command: 'router', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const
const SESSION_MODEL = 'claude-opus-5-5'

// The engine beneath: it records which model each request would have gone to.
function engine(on: On) {
  mock.store(on)
  const sent: { turnId: string; index: number; model: string }[] = []
  const status: (string | undefined)[] = []
  on('command.register', () => ({ value: { command: 'router' } }))
  on('ui.status', (_, e) => {
    status.push((e as { text?: string }).text)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.step', async function* (_, e) {
    sent.push({ turnId: e.turnId, index: e.index, model: e.model })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  return { sent, status }
}

async function turn($: EngineInterface | any, turnId: string, text: string, steps = 1, agentId?: string) {
  await $.turn.start({ text, turnId, ...(agentId ? { agentId } : {}) })
  for (let index = 0; index < steps; index++) {
    const stream = $.turn.step({ turnId, index, model: SESSION_MODEL, messageCount: 3, ...(agentId ? { agentId } : {}) })
    for await (const _ of stream) void _
  }
  await $.turn.complete({ turnId, reason: 'answer', isAborted: false, ...(agentId ? { agentId } : {}) })
}

test('the classifier sorts prompts', () => {
  for (const easy of ['what does this function return?', 'rename foo to bar in utils.ts', 'fix the typo in README', 'thanks', 'list the files in src'])
    expect(classify(easy).tier).toBe('cheap')
  for (const hard of [
    'refactor the auth module to use the new token service',
    'debug why the websocket drops after 30s',
    'implement pagination for the orders endpoint',
    'here is the stack trace\n```\nError: boom\n```',
    'x'.repeat(400),
  ])
    expect(classify(hard).tier).toBe('full')
})

test('a simple turn goes to the cheap model, a hard one keeps the session model', async ($, on) => {
  const { sent } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await turn($, 't1', 'what is the default port in config.ts?')
  await turn($, 't2', 'refactor the payment service into smaller modules', 2)

  expect(sent).toEqual([
    { turnId: 't1', index: 0, model: 'haiku' },
    { turnId: 't2', index: 0, model: SESSION_MODEL },
    { turnId: 't2', index: 1, model: SESSION_MODEL },
  ])
  const stats = await $.command.run({ ...RUN, args: '' })
  expect(stats.text).toContain('1 turn(s) routed cheap, 1 kept')
})

test('a "simple" turn that keeps going hands back to the session model', async ($, on) => {
  const { sent } = engine(on)
  await turn($, 't1', 'show me the test files', 6)
  expect(sent.map(s => s.model)).toEqual(['haiku', 'haiku', 'haiku', 'haiku', SESSION_MODEL, SESSION_MODEL])
})

test('subagents are left alone, and the mode and !full / !cheap overrides work', async ($, on) => {
  const { sent } = engine(on)
  await turn($, 'sub', 'list files', 1, 'agent-1')
  expect(sent[0]?.model).toBe(SESSION_MODEL)

  const forced = await $.prompt.submit({ text: '!full what is 2+2?' } as never)
  expect((forced as { text: string }).text).toBe('what is 2+2?')
  await turn($, 't2', 'what is 2+2?')
  expect(sent[1]?.model).toBe(SESSION_MODEL)

  await $.command.run({ ...RUN, args: 'off' })
  await turn($, 't3', 'thanks')
  expect(sent[2]?.model).toBe(SESSION_MODEL)

  await $.command.run({ ...RUN, args: 'always' })
  await turn($, 't4', 'refactor everything')
  expect(sent[3]?.model).toBe('haiku')
})
