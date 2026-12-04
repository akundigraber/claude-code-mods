import { expect, mock, test } from 'claude-code/testing'

import { groupOf } from './groups'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const PANE = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'open-work',
  props: { title: 'Open work', isFocused: false, bodyColumns: 120, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const ran = (stdout: string, exitCode = 0, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

const SESSIONS = '/home/.claude/sessions'
const file = (name: string) => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })
const line = (o: object) => JSON.stringify(o)

// What the other machine answers, made up: one session in a worktree of app runs a suite (pid 501, under it 502) and has
// not ended its turn; one in /root, no repository, ended its turn an hour ago. top's share now: 40 + 90 + 30.
const SERVER = [
  '@@ow home /root',
  '@@ow top',
  '500 40.0',
  '501 90.0',
  '502 30.0',
  '600 0.0',
  '@@ow ps',
  '500 1',
  '501 500',
  '502 501',
  '600 1',
  '@@ow running',
  "  500    05:10 /bin/bash -c source /root/.claude/shell-snapshots/snapshot-bash-1.sh && eval 'npm test' < /dev/null && pwd -P",
  '@@ow session',
  line({ pid: 500, sessionId: 's-far', cwd: '/root/app', procStart: '1', entrypoint: 'cli' }),
  '',
  `@@ow mtime ${Math.round(Date.now() / 1000)}`,
  '@@ow first s-far',
  '@@ow cwd /root/app/.claude/worktrees/linux',
  '@@ow repo /root/app',
  '@@ow tree /root/app/.claude/worktrees/linux',
  '@@ow stat claude/linux\t15\t4\t2\t1700000000\t0\t0\tLinux session',
  '@@ow tail',
  line({ type: 'ai-title', aiTitle: 'Cloud VM setup', sessionId: 's-far' }),
  line({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'All the tests' } }] } }),
  '@@ow session',
  line({ pid: 600, sessionId: 's-root', cwd: '/root', procStart: '2', entrypoint: 'cli' }),
  '',
  `@@ow mtime ${Math.round(Date.now() / 1000) - 3600}`,
  '@@ow first s-root',
  '@@ow cwd /root',
  '@@ow tail',
  line({ type: 'ai-title', aiTitle: 'Clones', sessionId: 's-root' }),
  line({ type: 'assistant', timestamp: new Date(Date.now() - 3600_000).toISOString(), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } }),
  '@@ow end',
  '',
].join('\n')

// The other machine, as the options name it.
const FAR = { remoteHost: 'me@dev.example.com', remoteName: 'dev box', remoteKey: '~/.ssh/dev_key', remoteSudo: true }

const calls: string[] = []
const toasts: string[] = []

// This machine has one session in its main checkout; the other one answers as above, never, or once and then no more.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const setup = (on: (event: any, hook: (...args: any[]) => unknown) => void, answers: 'always' | 'never' | 'once', still = true) => {
  let asked = 0
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  if (still) on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }) as never)
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', (_, e) => (e.path === SESSIONS ? { value: [file('8.json')] } : { value: [] }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: Date.now(), isLink: false } }) as never)
  on('fs.read', () => ({ value: JSON.stringify({ pid: 8, cwd: '/r', name: 'Here', sessionId: 's-self' }) }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    calls.push(argv)
    if (e.argv[0] === 'ssh') return answers === 'always' || (answers === 'once' && asked++ === 0) ? ran(SERVER) : ran('', 255, 'ssh: connect to host dev.example.com port 22: Operation timed out\n')
    if (argv.startsWith('ps -o')) return ran('8\n')
    if (argv.startsWith('ps -axo')) return ran('')
    if (argv.startsWith('tail ')) return ran('{"cwd":"/r"}\n{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Ok."}]}}\n')
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (argv.includes('pbcopy')) return ran('')
    if (e.argv[0] === 'sh') return ran('main\t1\t0\t0\t0\t0\t0\tX\n')
    return ran('', 1)
  })
}

const texts = async (ui: { findAll: (q: { type: 'Text' }) => Promise<{ text: string }[]> }) => (await ui.findAll({ type: 'Text' })).map(t => t.text)

test('a switch shows this machine or another one: its sessions by status, their cpu, a press copies how to resume', { timeoutMs: 10_000, options: FAR }, async ($, on) => {
  setup(on, 'always')
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  // Read as root over the kept connection, with a password nobody can type here refused at once.
  const ssh = calls.find(c => c.startsWith('ssh ')) ?? 'no ssh'
  expect(ssh).toContain('BatchMode=yes')
  expect(ssh).toContain('ControlMaster=auto')
  expect(ssh).toContain('-i /home/.ssh/dev_key -o IdentitiesOnly=yes')
  expect(ssh).toContain('me@dev.example.com sudo -n -H sh -s')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // First this machine alone; the switch counts the sessions on each side.
  let all = await texts(ui)
  expect(all.filter(t => /^[◉○] \D+$/.test(t))).toEqual(['◉ here', '○ dev box'])
  expect(all).toContain(' 2 sessions   ')
  expect(all.some(t => /^━━ r ━/.test(t))).toBe(true)
  expect(all.some(t => /^━━ app ━/.test(t))).toBe(false)
  expect(all.some(t => /^Cloud VM setup/.test(t))).toBe(false)
  // Switched: only the other machine.
  await ui.press({ key: 'place:dev box' })
  all = await texts(ui)
  expect(all.filter(t => /^[◉○] \D+$/.test(t))).toEqual(['○ here', '◉ dev box'])
  expect(all.some(t => /^━━ r ━/.test(t))).toBe(false)
  expect(all.some(t => /^━━ app ━/.test(t))).toBe(true)
  expect(all.some(t => /^━━ \/root ━/.test(t))).toBe(true)
  // Working: its turn has not ended and its suite runs; idle: it ended its turn an hour ago.
  expect(groupOf(all, /^Cloud VM setup/)).toBe('Working')
  expect(groupOf(all, /^Clones/)).toBe('Idle')
  // Its cpu: itself and all under it, as top counts now.
  expect((await ui.find({ type: 'Text', text: /^ *160% *$/ }))?.props ?? 'missing').toMatchObject({ color: 'warning' })
  // The command from its call's description, the worktree's numbers from git there.
  expect(all.some(t => /^▸ All the tests/.test(t))).toBe(true)
  expect(all.some(t => /^linux/.test(t))).toBe(true)
  // A press copies the command that opens the session there, in its folder, as root.
  await ui.press({ key: '/root/app/.claude/worktrees/linux' })
  expect(calls.find(c => c.includes('pbcopy')) ?? 'nothing copied').toContain('claude --resume s-far')
  const q = (t: string) => `'${t.replace(/'/g, `'\\''`)}'`
  expect(toasts.at(-1) ?? 'no toast').toBe(`Copied: ssh -t -i ~/.ssh/dev_key me@dev.example.com ${q(`sudo -i sh -c ${q("cd '/root/app/.claude/worktrees/linux' && claude --resume s-far")}`)}`)
  // And back.
  await ui.press({ key: 'place:here' })
  expect((await texts(ui)).some(t => /^━━ r ━/.test(t))).toBe(true)
  await ui.unmount()
})

test('another machine that does not answer says so on the switch and when switched to', { timeoutMs: 10_000, options: FAR }, async ($, on) => {
  setup(on, 'never')
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await texts(ui)).toContain(' 0 sessions, no answer   ')
  await ui.press({ key: 'place:dev box' })
  expect((await texts(ui)).find(t => /gives no answer/.test(t)) ?? 'missing').toBe('dev box gives no answer. (ssh: connect to host dev.example.com port 22: Operation timed out)')
  await ui.unmount()
})

test('a later silence keeps the last rows of the other machine with their time and why, never as idle', { timeoutMs: 10_000, options: FAR }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() })
  setup(on, 'once', false)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  // While the pane shows this machine, the other machine is asked every thirty seconds; then it does not answer.
  await clock.advance(30_000)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'place:dev box' })
  const all = await texts(ui)
  expect(all.find(t => /gives no answer/.test(t)) ?? 'missing').toMatch(/^dev box gives no answer: as it was at \d+:\d\d\. \(ssh: connect .* timed out\)$/)
  expect(groupOf(all, /^Cloud VM setup/)).toBe('Working')
  await ui.unmount()
})
