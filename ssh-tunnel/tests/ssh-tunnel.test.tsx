import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'ssh-tunnel',
  component: 'Pane',
  requestId: 'ssh-tunnel',
  props: { title: 'SSH tunnel', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

// `holder`: who listens on 8765 now; Start and Stop change it as the real ssh would. Nothing here runs ssh.
const OPTIONS = { host: 'me@build.example.com', key: '~/.ssh/build_key', port: 8765, folder: '/root/previews', sudo: true }

test('the pane says whether the tunnel stands, starts and stops it, and lists the files to open', { timeoutMs: 10_000, options: OPTIONS }, async ($, on) => {
  let holder: 'none' | 'ours' | 'other' = 'none'
  const calls: string[] = []
  on('command.register', () => ({ value: { command: 'ssh-tunnel' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.sleep', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('http.fetch', () => ({
    value: { status: 200, ok: true, headers: {}, text: '<ul><li><a href="kanban.html">kanban.html</a></li><li><a href="scene%2012.html">scene 12.html</a></li><li><a href="old/">old/</a></li></ul>' },
  }) as never)
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    calls.push(argv)
    if (e.argv[0] === 'lsof') return holder === 'none' ? ran('', 1) : ran(holder === 'ours' ? 'p4242\ncssh\n' : 'p77\ncnode\n')
    if (e.argv[0] === 'ps') return ran(holder === 'ours' ? 'ssh -tt -i ~/.ssh/build_key -L 8765:localhost:8765 me@build.example.com sudo -n python3 …\n' : 'node server.js\n')
    if (e.argv[0] === 'sh' && argv.includes('nohup ssh')) return (holder = 'ours'), ran('4242\n')
    if (e.argv[0] === 'kill') return (holder = 'none'), ran('')
    return ran('')
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (words: RegExp) => (await ui.find({ type: 'Text', text: words }))?.text ?? `missing ${words}`

  expect(await has(/^Tunnel (up|down)$/)).toBe('Tunnel down')
  await ui.press({ key: 'start' })
  // With a terminal for the server, so it ends with the ssh.
  const started = calls.find(c => c.includes('nohup ssh')) ?? 'not started'
  expect(started).toContain(
    "ssh -tt -i ~/.ssh/build_key -o IdentitiesOnly=yes -o BatchMode=yes -o ExitOnForwardFailure=yes -L 8765:localhost:8765 me@build.example.com 'sudo -n python3 -m http.server 8765 --bind 127.0.0.1 -d '\\''/root/previews'\\'''",
  )
  expect(await has(/^Tunnel (up|down)$/)).toBe('Tunnel up')
  expect(await has(/Started/)).toBe('Started.')
  expect(await has(/On the server/)).toBe('On the server (3)')
  await ui.press({ key: 'file:scene 12.html' })
  expect(calls).toContain('open http://localhost:8765/scene%2012.html')

  await ui.press({ key: 'stop' })
  expect(calls).toContain('kill 4242')
  expect(await has(/^Tunnel (up|down)$/)).toBe('Tunnel down')

  // Someone else on the port: the pane names it, Start leaves it, Stop would not kill it.
  holder = 'other'
  await ui.press({ key: 'check' })
  expect(await has(/taken by/)).toBe('Port 8765 is taken by node.')
  await ui.press({ key: 'start' })
  expect(calls.filter(c => c.includes('nohup ssh'))).toHaveLength(1)
  expect(calls.filter(c => c.startsWith('kill'))).toEqual(['kill 4242'])
  await ui.unmount()
})

test('without a server set, the pane says where to set it and starts nothing', { timeoutMs: 10_000 }, async ($, on) => {
  const calls: string[] = []
  on('command.register', () => ({ value: { command: 'ssh-tunnel' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => (calls.push(e.argv.join(' ')), ran('', 1)))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'start' })
  expect((await ui.find({ type: 'Text', text: /^No server set/ }))?.text).toBe('No server set: /config, ssh-tunnel.')
  expect(calls.filter(c => c.includes('ssh'))).toEqual([])
  await ui.unmount()
})

// Every session of this mod looks on its clock; with thirty open, an lsof on each look kept the Mac busy (18.12.2026).
test('while nothing answers on the port, a look starts no process', { timeoutMs: 10_000, options: OPTIONS }, async ($, on) => {
  const calls: string[] = []
  on('command.register', () => ({ value: { command: 'ssh-tunnel' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('http.fetch', () => ({ value: { status: 0, ok: false, headers: {}, text: '' } }) as never)
  on('process.run', (_, e) => (calls.push(e.argv.join(' ')), ran('', 1)))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'check' })
  expect((await ui.find({ type: 'Text', text: /^Tunnel (up|down)$/ }))?.text).toBe('Tunnel down')
  expect(calls).toEqual([])
  await ui.unmount()
})

// As open-work: a session that never opens the pane looks at nothing, on no clock (18.12.2026).
test('a session without the pane starts no clock and asks nothing', { timeoutMs: 10_000, options: OPTIONS }, async ($, on) => {
  const asked: string[] = []
  on('command.register', () => ({ value: { command: 'ssh-tunnel' } }))
  on('clock.every', () => (asked.push('clock'), { value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('http.fetch', () => (asked.push('fetch'), { value: { status: 0, ok: false, headers: {}, text: '' } }) as never)
  on('process.run', (_, e) => (asked.push(e.argv.join(' ')), ran('', 1)))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  expect(asked).toEqual([])
})
