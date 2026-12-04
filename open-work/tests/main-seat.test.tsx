import { expect, test } from 'claude-code/testing'

import { groupOf } from './groups'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const PANE = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'open-work',
  props: { title: 'Open work', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const SESSIONS = '/home/.claude/sessions'

// Search index, 27.11.: it sat in the main checkout and named a worktree whose work had since reached main; that
// worktree is no row, and the session fell out of the pane.
for (const mainChanged of [1, 0]) {
  test(`a main-checkout session naming a finished worktree stays on the main checkout (${mainChanged} files changed there)`, { timeoutMs: 10_000 }, async ($, on) => {
    on('command.register', () => ({ value: { command: 'open-work' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.panes', () => ({ value: [] }))
    on('clock.every', () => ({ value: undefined }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('ui.log', () => ({ value: undefined }))
    on('session.cwd', () => ({ value: '/r' }))
    on('session.id', () => ({ value: 's-self' }))
    on('env.get', () => ({ value: '/home' }))
    on('fs.list', (_, e) => (e.path === SESSIONS ? { value: [{ name: '7.json', kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }] } : { value: [] }))
    on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: Date.now(), isLink: false } }) as never)
    on('fs.read', () => ({ value: JSON.stringify({ pid: 7, cwd: '/r', name: 'Search index', sessionId: 's-7', status: 'busy' }) }))
    on('process.run', (_, e) => {
      const argv = e.argv.join(' ')
      if (argv.startsWith('ps ')) return ran('7\n')
      if (argv.startsWith('head ')) return ran('')
      if (argv.startsWith('tail ')) return ran(`{"cwd":"/r"} ${'/r/.claude/worktrees/done/ '.repeat(20)}`)
      if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
      if (argv.includes('worktree list')) return ran('worktree /r\n\nworktree /r/.claude/worktrees/done\n\nworktree /r/.claude/worktrees/other\n')
      if (argv.includes('refs/heads/main')) return ran('abc\n')
      if (e.argv[0] === 'sh') {
        if (e.argv.includes('/r/.claude/worktrees/done')) return ran('s4/done\t0\t0\t0\t0\t0\t0\tFertig\n')
        if (e.argv.includes('/r/.claude/worktrees/other')) return ran('s4/other\t0\t0\t2\t0\t0\t0\tOffen\n')
        return ran(`fix/rag\t${mainChanged}\t0\t0\t0\t0\t0\tRAG\n`)
      }
      return ran('', 1)
    })

    await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
    // Nothing runs before the person asks for the pane.
    await $.command.run({ command: 'open-work', args: '' } as never)
    await new Promise<void>(done => setTimeout(done, 300))
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^Search index/)).toBe('Working')
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    const rag = texts.findIndex(t => /Search index/.test(t))
    const main = texts.findIndex(t => /^fix\/rag ⌂/.test(t))
    // The main checkout under Search index, then „No session“ with the worktree nobody is on.
    expect([rag > -1, main > rag, texts.findIndex(t => /^── No session \(1\) ─/.test(t)) > main]).toEqual([true, true, true])
    expect(texts.findIndex(t => /^s4\/other/.test(t))).toBeGreaterThan(texts.findIndex(t => /^── No session \(1\) ─/.test(t)))
    await ui.unmount()
  })
}
