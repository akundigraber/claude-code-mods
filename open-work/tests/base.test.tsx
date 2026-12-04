import { expect, test } from 'claude-code/testing'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

// `lags`: whether the local main is behind origin/main or holds commits not pushed.
for (const [lags, expected] of [
  [true, 'origin/main'],
  [false, 'main'],
] as const) {
  test(`worktrees are measured against ${expected} when the local main ${lags ? 'only lags' : 'has its own commits'}`, { timeoutMs: 10_000 }, async ($, on) => {
    on('command.register', () => ({ value: { command: 'x' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.panes', () => ({ value: [] }))
    on('clock.every', () => ({ value: undefined }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('ui.log', () => ({ value: undefined }))
    on('session.cwd', () => ({ value: '/r' }))
    on('session.id', () => ({ value: 's-self' }))
    on('env.get', () => ({ value: '/home' }))
    on('fs.list', () => ({ value: [] }))
    on('fs.exists', () => ({ value: false }))
    const bases: string[] = []
    on('process.run', (_, e) => {
      const argv = e.argv.join(' ')
      if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
      if (argv.includes('worktree list')) return ran('worktree /r\n\nworktree /r/.claude/worktrees/x\n')
      if (argv.includes('--verify refs/heads/main') || argv.includes('--verify refs/remotes/origin/main')) return ran('abc\n')
      if (argv.includes('merge-base --is-ancestor main origin/main')) return ran('', lags ? 0 : 1)
      if (e.argv[0] === 'sh' && e.argv[3] === 'stat') {
        bases.push(e.argv.at(-1) ?? '')
        return ran('x\t0\t0\t2\t0\t0\t0\tX\n')
      }
      return ran('', 1)
    })
    await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
    // Nothing runs before the person asks for the pane.
    await $.command.run({ command: 'open-work', args: '' } as never)
    await new Promise<void>(done => setTimeout(done, 300))
    expect(bases.length).toBeGreaterThan(0)
    expect([...new Set(bases)]).toEqual([expected])
  })
}
