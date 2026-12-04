import { expect, mock, test } from 'claude-code/testing'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const SESSIONS = '/home/.claude/sessions'
const file = (name: string) => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })

// 2.12.: the pane started 40 to 60 processes every ten seconds, most of them to read transcripts nobody had written to.
test('a beat reads a session again only when its transcript changed, and asks ps once', { timeoutMs: 10_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() })
  const calls: string[] = []
  // The transcript's size and time; a write changes both.
  let size = 100
  const at = Date.now()
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', (_, e) => (e.path === SESSIONS ? { value: [file('8.json')] } : { value: [] }))
  on('fs.stat', () => ({ value: { kind: 'file', size, mtimeMs: at + size, isLink: false } }) as never)
  on('fs.read', () => ({ value: JSON.stringify({ pid: 8, cwd: '/r', name: 'Here', sessionId: 's-self' }) }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    calls.push(argv)
    if (e.argv[0] === 'ssh') return ran('', 255)
    if (argv.startsWith('ps -o')) return ran('8\n')
    if (argv.startsWith('ps ')) return ran('')
    if (argv.startsWith('head ')) return ran('{"sessionId":"s-self"}')
    if (argv.startsWith('tail ')) return ran('{"cwd":"/r"}\n{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Ok."}]}}\n')
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (e.argv[0] === 'sh') return ran('main\t1\t0\t0\t0\t0\t0\tX\n')
    return ran('', 1)
  })
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const reads = () => calls.filter(c => /^(tail|head|sh -c tail|sqlite3|id) /.test(c))

  // A beat while nothing was written: one ps, no transcript, no Orca, no other machine (that is every thirty seconds).
  calls.length = 0
  await clock.advance(10_000)
  await new Promise<void>(done => setTimeout(done, 200))
  expect(reads()).toEqual([])
  expect(calls.filter(c => c.startsWith('ps -axo'))).toHaveLength(1)
  expect(calls.filter(c => c.startsWith('ssh '))).toHaveLength(0)

  // The session wrote: its end is read again, its start still not.
  size = 200
  calls.length = 0
  await clock.advance(10_000)
  await new Promise<void>(done => setTimeout(done, 200))
  expect(reads()).toEqual(['tail -c 60000 /home/.claude/projects/-r/s-self.jsonl'])
})

// 4.12.: installed for every session, the pane opened and checked in each of them. Now only where someone asks for it.
test('a session that never asks for the pane opens nothing, starts no process and sets no clock', { timeoutMs: 10_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() })
  const did: string[] = []
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => (did.push('ui.open'), { value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', () => (did.push('fs.list'), { value: [] }))
  on('process.run', (_, e) => (did.push(e.argv.join(' ')), ran('', 1)))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await new Promise<void>(done => setTimeout(done, 300))
  await clock.advance(300_000)
  await new Promise<void>(done => setTimeout(done, 200))
  expect(did).toEqual([])

  // Asked for, it opens and the checks begin.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  expect(did).toContain('ui.open')
  expect(did.filter(c => c !== 'ui.open').length).toBeGreaterThan(0)
})
