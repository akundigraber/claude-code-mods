import { expect, test } from 'claude-code/testing'

import { groupOf } from './groups'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const PANE = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'open-work',
  props: { title: 'Open work', isFocused: false, bodyColumns: 140, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const SESSIONS = '/home/.claude/sessions'
const DAYS = 24 * 3600 * 1000

// Invoice reminders, 27.11.: its one commit in main for ten days, a preview picture left, the session idle since.
// `quiet`: how long ago the session last wrote.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const setup = (on: (event: any, hook: (...args: any[]) => unknown) => void, quiet: number) => {
  const calls: string[] = []
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }) as never)
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', (_, e) => (e.path === SESSIONS ? { value: [{ name: '7.json', kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }] } : { value: [] }))
  // The file was written a minute ago: bookkeeping after the conversation, as Invoice reminders's at 10:29.
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: Date.now() - 60_000, isLink: false } }) as never)
  on('fs.read', () => ({ value: JSON.stringify({ pid: 7, cwd: '/r/.claude/worktrees/aup', name: 'Invoice reminders', sessionId: 's-7', status: 'idle' }) }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    calls.push(argv)
    if (argv.startsWith('ps ')) return ran('7\n')
    if (argv.startsWith('head ')) return ran('')
    if (argv.startsWith('tail '))
      return ran(
        `{"cwd":"/r/.claude/worktrees/aup"}\n{"type":"assistant","timestamp":"${new Date(Date.now() - quiet).toISOString()}","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Fertig."}]}}\n` +
          `{"type":"system","subtype":"informational","timestamp":"${new Date(Date.now() - 60_000).toISOString()}","content":"Held peer message"}\n{"type":"cost-state"}`,
      )
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n\nworktree /r/.claude/worktrees/aup\n\nworktree /r/.claude/worktrees/notes\n\nworktree /r/.claude/worktrees/pics\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (argv.includes('rev-parse --short=12 HEAD')) return ran('c6b707053aaa\n')
    if (argv.includes('worktree remove') || argv.includes('branch -D')) return ran('')
    if (argv.includes('/r/.claude/worktrees/notes status --porcelain')) return ran('?? notes.md\n')
    if (argv.includes('status --porcelain') && e.argv[0] === 'git') return ran('?? .preview/\n')
    if (e.argv[0] === 'sh') {
      if (e.argv.includes('/r/.claude/worktrees/aup')) return ran('legal/aup\t0\t1\t0\t0\t0\t0\tRichtlinie\n')
      if (e.argv.includes('/r/.claude/worktrees/notes')) return ran('claude/notes\t0\t1\t0\t0\t0\t0\tNotizen\n')
      if (e.argv.includes('/r/.claude/worktrees/pics')) return ran('claude/pics\t0\t1\t0\t0\t0\t0\tBilder\n')
      return ran('main\t0\t0\t0\t0\t0\t0\t\n')
    }
    return ran('', 1)
  })
  return { calls, toasts }
}

test('a session silent for days on work that is in main reads done; a lone worktree with only leftovers can go with them', { timeoutMs: 10_000 }, async ($, on) => {
  const { calls, toasts } = setup(on, 10 * DAYS)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (words: RegExp) => (await ui.find({ type: 'Text', text: words }))?.text ?? `missing ${words}`

  // In the table: under „Idle“, silent for ten days in the column of what it does now.
  expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^Invoice reminders/)).toBe('Idle')
  expect((await has(/^idle /)).trim()).toBe('idle 10d')
  expect(await has(/close the session/)).toContain('done · close the session')
  // Still a session on it: no button; the person closes the session first.
  expect(await ui.find({ type: 'Button', key: 'remove:/r/.claude/worktrees/aup' })).toBeUndefined()
  // A file that might be work keeps a worktree from going.
  expect(await ui.find({ type: 'Button', key: 'remove:/r/.claude/worktrees/notes' })).toBeUndefined()
  expect(await has(/with \.preview/)).toContain('✕ remove with .preview/')
  // Its line says why the button is there: only leftovers stand beside work that is in main.
  expect((await ui.findAll({ type: 'Text', text: /in main, can go/ })).length).toBeGreaterThan(0)
  expect((await ui.find({ type: 'Text', text: /only new files/ }))?.text ?? 'missing').toContain('only new files')

  await ui.press({ key: 'remove:/r/.claude/worktrees/pics' })
  await ui.press({ key: 'remove:/r/.claude/worktrees/pics' })
  await new Promise<void>(done => setTimeout(done, 200))
  expect(calls).toContain('git -C /r worktree remove --force /r/.claude/worktrees/pics')
  expect(toasts[0] ?? 'no toast').toBe('Removed claude/pics and its worktree with .preview/. To bring it back: git branch claude/pics c6b707053aaa')
  await ui.unmount()
})

test('a session that wrote today is idle, not done', { timeoutMs: 10_000 }, async ($, on) => {
  setup(on, 3600 * 1000)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^Invoice reminders/)).toBe('Idle')
  expect(await ui.find({ type: 'Text', text: /^idle / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /close the session/ })).toBeUndefined()
  await ui.unmount()
})
