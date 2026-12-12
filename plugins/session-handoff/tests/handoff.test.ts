import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const RUN = {
  command: 'handoff',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

// Two sessions of one project share one store; the test plays the engine for each.
function engine(on: On, sessionId: string, store: Record<string, unknown>) {
  mock.store(on, store)
  mock.clock(on, { now: 1_000_000 })
  on('session.id', () => ({ value: sessionId }))
  on('session.cwd', () => ({ value: '/work/app' }))
  on('command.register', () => ({ value: { command: 'handoff' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
}

test('a note and a todo list from one session reach the next one', async ($, on) => {
  engine(on, 'aaaaaaaa-1111', {})
  const session = mock.session(on)

  await $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })
  // Nothing on the board yet: nothing is injected.
  expect(session.appended()).toHaveLength(0)

  const posted = await $.command.run({ ...RUN, args: 'Auth refactor is half done; tests in auth.test.ts fail' })
  expect(posted.text).toContain('Posted')

  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Split token module', status: 'completed', activeForm: 'Splitting' },
      { content: 'Fix auth tests', status: 'in_progress', activeForm: 'Fixing' },
    ],
  })

  const listed = await $.command.run({ ...RUN, args: '' })
  expect(listed.text).toContain('[note] this session')
  expect(listed.text).toContain('[~] Fix auth tests')
})

test('a starting session is told what the others left', async ($, on) => {
  const board = [
    { id: '1', session: 'aaaaaaaa-1111', at: 1_000_000 - 120_000, kind: 'note', text: 'Auth refactor is half done' },
    { id: '2', session: 'aaaaaaaa-1111', at: 1_000_000, kind: 'todos', text: '[ ] Fix auth tests' },
    { id: '3', session: 'bbbbbbbb-2222', at: 1_000_000, kind: 'note', text: 'my own old note' },
  ]
  engine(on, 'bbbbbbbb-2222', { 'board:/work/app': board })
  const session = mock.session(on)

  await $.session.start({ cwd: '/work/app', surface: 'desktop', isInteractive: true })

  const rows = session.appended()
  expect(rows).toHaveLength(1)
  const text = JSON.stringify(rows[0]?.message)
  expect(text).toContain('Auth refactor is half done')
  expect(text).toContain('2m ago')
  expect(text).toContain('Fix auth tests')
  // A session's own entries are not fed back to it.
  expect(text).not.toContain('my own old note')
})

test('a newer todo list replaces the same session\'s older one, and clear empties the board', async ($, on) => {
  engine(on, 'aaaaaaaa-1111', {})
  await $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })
  for (const status of ['pending', 'completed'] as const) {
    await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Ship it', status, activeForm: 'Shipping' }] })
  }
  const listed = await $.command.run({ ...RUN, args: '' })
  expect(listed.text).toContain('Handoff board (1)')
  expect(listed.text).toContain('[x] Ship it')

  await $.command.run({ ...RUN, args: 'clear' })
  expect((await $.command.run({ ...RUN, args: '' })).text).toContain('empty')
})
