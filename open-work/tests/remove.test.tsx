import { expect, test } from 'claude-code/testing'

import { groupOf } from './groups'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const PANE = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'open-work',
  props: { title: 'Open work', isFocused: false, bodyColumns: 120, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

// `later`: what git says about the worktree when „remove“ is pressed the second time, minutes after the pass.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const setup = async (on: (event: any, hook: (...args: any[]) => unknown) => void, later: string) => {
  const calls: string[] = []
  // How many transcripts each search read: the second pass reads none that did not change.
  const counted: number[] = []
  // When the transcripts were last written: fixed, so a later pass sees them unchanged.
  const written = Math.round(Date.now() / 1000) - 2 * 24 * 3600
  const toasts: string[] = []
  let removing = false
  on('command.register', () => ({ value: { command: 'x' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }) as never)
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    calls.push(argv)
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    // Once removed, git no longer lists it; a pass that runs meanwhile must not bring it back.
    const gone = calls.some(c => c.includes('worktree remove'))
    if (argv.includes('worktree list')) return ran(`worktree /r\n\n${gone ? '' : 'worktree /r/.claude/worktrees/done\n\n'}worktree /r/.claude/worktrees/queued\n\nworktree /r/.claude/worktrees/long\n`)
    if (argv.includes('--verify refs/heads/main')) return ran('abc\n')
    if (argv.includes('rev-parse --short=12 HEAD')) return ran('42ff3e54139f\n')
    if (argv.includes('worktree remove')) return ran('')
    if (argv.includes('branch -D')) return ran('')
    // fix/queued reached main only as a commit with the same message.
    if (argv.includes('log --no-merges --format=%s main..fix/queued')) return ran('fix: Zaun\n')
    if (argv.includes('--grep=fix: Zaun')) return ran('85312b4 fix: Zaun\n')
    // The closed sessions' transcripts: one worked on fix/queued (12 mentions), one only talked about s4/done.
    // The repository's transcripts: one worked on fix/queued (237), a newer one only talked about it (3), one named
    // s4/done twice; this one is open (the pane itself) and is shown as a session already, never as the closed one.
    if (e.argv[0] === 'sh' && e.argv[3] === 'list') {
      const at = written
      return ran(['s-old', 's-new', 's-x', 's-self'].map(id => `${at + (id === 's-new' ? 3600 : 0)}\t1000\t/home/.claude/projects/-r/${id}.jsonl`).join('\n'))
    }
    // When the worktrees were made: unknown here, so every transcript is read for them.
    if (e.argv[0] === 'sh' && e.argv[3] === 'made') return ran('')
    if (e.argv[0] === 'bash' && e.argv[3] === 'count') {
      counted.push(e.argv.filter((a: string) => a.endsWith('.jsonl')).length)
      return ran(
        '=\t/home/.claude/projects/-r/s-old.jsonl\tMeeting transcript review\n 237\t/r/.claude/worktrees/queued\n' +
          '=\t/home/.claude/projects/-r/s-new.jsonl\tContainer-Routen\n 3\t/r/.claude/worktrees/queued\n' +
          '=\t/home/.claude/projects/-r/s-x.jsonl\tTalk\n 2\t/r/.claude/worktrees/done\n' +
          '=\t/home/.claude/projects/-r/s-self.jsonl\tThis session\n 900\t/r/.claude/worktrees/queued\n',
      )
    }
    if (e.argv[0] === 'sh') {
      if (e.argv.includes('/r/.claude/worktrees/long')) return ran('fix/project-container-fence-on-main-2\t0\t0\t1\t0\t1\t0\tZaun\n')
      if (e.argv.includes('/r/.claude/worktrees/queued')) return ran('fix/queued\t0\t0\t1\t0\t0\t0\tZaun\n')
      if (e.argv.includes('/r/.claude/worktrees/done')) return ran(removing ? later : 's4/done\t0\t0\t3\t0\t1\t0\tFertig\n')
      return ran('main\t0\t0\t0\t0\t0\t0\t\n')
    }
    return ran('', 1)
  })
  return { calls, toasts, counted, pressTwice: () => (removing = true) }
}

test('„remove“ takes two presses, reads git again, then removes the worktree and its branch', { timeoutMs: 10_000 }, async ($, on) => {
  const { calls, toasts, counted, pressTwice } = await setup(on, 's4/done\t0\t0\t3\t0\t1\t0\tFertig\n')
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (words: RegExp) => (await ui.find({ type: 'Text', text: words }))?.text ?? `missing ${words}`

  expect(await has(/remove/)).toContain('✕ remove')
  // A long name keeps its end, where two such branches differ.
  expect((await has(/^fix\/project/)).trim()).toMatch(/^fix\/project.*….*-on-main-2$/)
  // A branch only its commit message ties to main is named, not offered for removal.
  expect(await has(/same commit message/)).toContain('same commit message as 85312b4 in main, compare before removing')
  expect(await ui.find({ type: 'Button', key: 'remove:/r/.claude/worktrees/queued' })).toBeUndefined()
  // With no session open on it, the closed one that worked there is named, to resume.
  // The closed session stands like the open ones, its worktree under it; „No session“ keeps the rest.
  expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^Meeting transcript/)).toBe('Closed')
  expect((await ui.find({ type: 'Text', text: /^2d ago/ }))?.text.trim() ?? 'missing').toBe('2d ago')
  expect(await ui.find({ type: 'Text', text: /Container-Routen|This session|Talk/ })).toBeUndefined()
  // Under its closed session only, not again under „No session“.
  expect(await ui.findAll({ type: 'Text', text: /^fix\/queued/ })).toHaveLength(1)
  // A second pass reads no transcript that has not changed: what each one says is kept (a busy repository's took 5½ minutes).
  // The open session's own is not read at all while it runs (27.11.: 11 GB, the first view stayed empty).
  expect(counted).toEqual([3])
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  expect(counted).toEqual([3])
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (words: RegExp) => texts.findIndex(t => words.test(t))
  expect([at(/^── Closed \(1\) ─/) > -1, at(/^Meeting transcript/) > at(/^── Closed \(1\) ─/), at(/^fix\/queued/) > at(/^Meeting transcript/), at(/^── No session \(2\) ─/) > at(/^fix\/queued/), at(/^s4\/done/) > at(/^── No session \(2\) ─/)]).toEqual([true, true, true, true, true])

  await ui.press({ key: 'remove:/r/.claude/worktrees/done' })
  expect(await has(/press again/)).toContain('✕ press again to remove')
  expect(calls.some(c => c.includes('worktree remove'))).toBe(false)

  pressTwice()
  // A double press: the second arrives while the first removes, and must not run a second removal.
  await Promise.all([ui.press({ key: 'remove:/r/.claude/worktrees/done' }), ui.press({ key: 'remove:/r/.claude/worktrees/done' })])
  // The press starts the removal and returns; the pane redraws when it is through.
  await new Promise<void>(done => setTimeout(done, 200))
  expect(calls.filter(c => c.includes('worktree remove'))).toEqual(['git -C /r worktree remove /r/.claude/worktrees/done'])
  expect(calls).toContain('git -C /r branch -D s4/done')
  expect(toasts).toHaveLength(1)
  expect(toasts[0] ?? 'no toast').toBe('Removed s4/done and its worktree. To bring it back: git branch s4/done 42ff3e54139f')
  expect(await ui.find({ type: 'Text', text: /s4\/done/ })).toBeUndefined()
  await ui.unmount()
})

for (const [why, later, said] of [
  ['a file changed since the pass', 's4/done\t1\t0\t3\t0\t1\t0\tFertig\n', 'Not removed: s4/done has files that are not committed.'],
  ['a new file appeared', 's4/done\t0\t2\t3\t0\t1\t0\tFertig\n', 'Not removed: s4/done has files that are not committed.'],
  ['the worktree is on another branch now', 's4/other\t0\t0\t3\t0\t1\t0\tAnders\n', 'Not removed: the worktree is on s4/other now, not s4/done.'],
  ['a commit main lacks came since', 's4/done\t0\t0\t4\t0\t0\t0\tNeu\n', 'Not removed: the work of s4/done is no longer found in main or another branch.'],
] as const) {
  test(`nothing is removed when ${why}`, { timeoutMs: 10_000 }, async ($, on) => {
    const { calls, toasts, pressTwice } = await setup(on, later)
    await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
    // Nothing runs before the person asks for the pane.
    await $.command.run({ command: 'open-work', args: '' } as never)
    await new Promise<void>(done => setTimeout(done, 300))
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.press({ key: 'remove:/r/.claude/worktrees/done' })
    pressTwice()
    await ui.press({ key: 'remove:/r/.claude/worktrees/done' })
    expect(toasts[0] ?? 'no toast').toBe(said)
    expect(calls.some(c => c.includes('worktree remove') || c.includes('branch -D'))).toBe(false)
    await ui.unmount()
  })
}
