import { expect, test } from 'claude-code/testing'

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

const PRS = [
  { number: 12, state: 'OPEN', headRefName: 'feat/a', title: 'Mails sortieren', url: 'https://github.com/x/r/pull/12', isDraft: false },
  { number: 13, state: 'OPEN', headRefName: 'feat/remote', title: 'Kalender', url: 'https://github.com/x/r/pull/13', isDraft: true },
  { number: 9, state: 'CLOSED', headRefName: 'feat/old', title: 'Alt', url: 'https://github.com/x/r/pull/9', isDraft: false },
  { number: 7, state: 'MERGED', headRefName: 'feat/gone', title: 'Erledigt', url: 'https://github.com/x/r/pull/7', isDraft: false },
]

test('a worktree says what its pull request waits for; open ones without a worktree stand below', { timeoutMs: 10_000 }, async ($, on) => {
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (e.argv[0] === 'open') return opened.push(e.argv[1] ?? ''), ran('')
    if (argv.startsWith('gh pr list')) return ran(JSON.stringify(PRS))
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n\nworktree /r/.claude/worktrees/a\n\nworktree /r/.claude/worktrees/old\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (e.argv[0] === 'sh' && e.argv[3] === 'stat') {
      if (e.argv.includes('/r/.claude/worktrees/a')) return ran('feat/a\t0\t0\t3\t0\t0\t0\tA\n')
      if (e.argv.includes('/r/.claude/worktrees/old')) return ran('feat/old\t0\t0\t2\t0\t0\t1\tAlt\n')
      return ran('main\t0\t0\t0\t0\t0\t0\t\n')
    }
    return ran('', 1)
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (words: RegExp) => (await ui.find({ type: 'Text', text: words }))?.text ?? `missing ${words}`

  expect(await has(/PR #12/)).toContain('PR #12 open: review and merge')
  expect(await has(/PR #9/)).toContain('PR #9 closed unmerged: merge or drop')
  await ui.press({ key: 'pr:/r/.claude/worktrees/a' })
  expect(opened).toEqual(['https://github.com/x/r/pull/12'])

  // #13's branch has no worktree here; #12's has one and stands on its line only; #9 is closed.
  expect(await has(/without a worktree/)).toMatch(/^── Pull requests without a worktree here \(1\) ─+$/)
  expect(await has(/Kalender/)).toBe('   ↗ #13 draft Kalender')
  expect(await ui.find({ type: 'Button', key: 'lonepr:r:12' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'lonepr:r:9' })).toBeUndefined()
  // A merged one without a worktree is done: it does not stand there either.
  expect(await ui.find({ type: 'Button', key: 'lonepr:r:7' })).toBeUndefined()
  await ui.press({ key: 'lonepr:r:13' })
  expect(opened).toEqual(['https://github.com/x/r/pull/12', 'https://github.com/x/r/pull/13'])
  await ui.unmount()
})
