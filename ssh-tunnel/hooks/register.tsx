import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type { Tunnel } from '../types'

// A folder on a server, served there on 127.0.0.1:<port> by Python's http.server and reached here at
// http://localhost:<port>/ through an SSH tunnel: HTML files agents write on the server, opened in this machine's
// browser. The options name the server (user@host, or a name from ~/.ssh/config), its key, the port and the folder.
const PANE = 'ssh-tunnel'
let HOST = ''
let KEY = ''
let PORT = 8765
let URL = ''
let FORWARD = ''
let SERVE = ''

const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

function configure(o: PluginOptions) {
  HOST = typeof o.host === 'string' ? o.host.trim() : ''
  KEY = typeof o.key === 'string' ? o.key.trim() : ''
  PORT = typeof o.port === 'number' && o.port > 0 ? o.port : 8765
  URL = `http://localhost:${PORT}/`
  FORWARD = `${PORT}:localhost:${PORT}`
  const folder = typeof o.folder === 'string' && o.folder.trim() ? o.folder.trim() : 'previews'
  // A folder only root may read is served with sudo; -n fails at once where sudo would want a password, and the log
  // says so, since nobody can type one here.
  SERVE = `${o.sudo === true ? 'sudo -n ' : ''}python3 -m http.server ${PORT} --bind 127.0.0.1 -d ${quoted(folder)}`
}

const tunnel = atom({ plugin: 'ssh-tunnel', key: 'tunnel' } as const, { up: false, files: [], checkedAt: 0 } as Tunnel)

// Started in the background so it outlives the press. -tt gives the server a terminal: when this ssh ends, the server
// on the other side gets the hang-up and ends too. BatchMode: a key that needs a password fails at once instead of
// waiting for an answer nobody can give here; the log says why.
const launch = () => `
log="\${TMPDIR:-/tmp}/previews-tunnel.log"
nohup ssh -tt ${KEY ? `-i ${KEY} -o IdentitiesOnly=yes ` : ''}-o BatchMode=yes -o ExitOnForwardFailure=yes -L ${FORWARD} ${HOST} ${quoted(SERVE)} </dev/null >"$log" 2>&1 &
echo $!
`

// Who listens on the port, and whether it is our tunnel: an ssh with this forward in its command line.
async function holder($: EngineInterface): Promise<{ pid?: number; ours: boolean; name?: string }> {
  const ls = await $.process.run(['lsof', '-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-Fpc'])
  const pid = Number(/^p(\d+)/m.exec(ls.stdout)?.[1])
  if (!pid) return { ours: false }
  const cmd = await $.process.run(['ps', '-o', 'command=', '-p', String(pid)])
  return { pid, ours: cmd.stdout.includes('ssh') && cmd.stdout.includes(FORWARD), name: /^c(.+)$/m.exec(ls.stdout)?.[1] }
}

// The mocks the server lists on its page: the links of Python's directory listing; null when nothing answers.
async function listed($: EngineInterface): Promise<string[] | null> {
  const page = await $.http.fetch(URL).catch(() => undefined)
  if (!page?.ok) return null
  return [...page.text.matchAll(/href="([^"?#]+)"/g)].map(m => decodeURIComponent(m[1] ?? '')).filter(f => f && !f.startsWith('/') && !f.startsWith('..'))
}

// The port is asked first: where nothing answers there is no tunnel, and no lsof is started. lsof reads every process's
// open files, and each session of this mod ran it every ten seconds: with some thirty sessions open it was two or three
// runs a second all day, each also checked by the Mac's virus scanner (18.12.2026, a load of 15–25 with nothing else).
async function check($: EngineInterface, note?: string) {
  const page = await listed($)
  const h: Awaited<ReturnType<typeof holder>> = page ? await holder($) : { ours: false }
  const files = h.ours ? (page ?? []) : []
  await update($, tunnel, t => ({
    up: h.ours,
    pid: h.ours ? h.pid : undefined,
    other: h.pid && !h.ours ? (h.name ?? `pid ${h.pid}`) : undefined,
    files,
    checkedAt: Date.now(),
    note: note ?? t.note,
  }))
}

async function start($: EngineInterface) {
  if (!HOST) return check($, 'No server set: /config, ssh-tunnel.')
  const h = await holder($)
  if (h.ours) return check($, 'Already running.')
  if (h.pid) return check($, `Port ${PORT} is taken by ${h.name ?? `pid ${h.pid}`}.`)
  await $.process.run(['sh', '-c', launch()])
  // The tunnel needs a moment to sign in and forward; then say whether it stands, or the log's last line.
  await $.clock.sleep(3000)
  const now = await holder($)
  if (now.ours) return check($, 'Started.')
  const log = await $.process.run(['sh', '-c', 'tail -n 2 "${TMPDIR:-/tmp}/previews-tunnel.log"'])
  return check($, `Did not start: ${log.stdout.trim().split('\n').pop() || 'no answer from the server'}`)
}

async function stop($: EngineInterface) {
  const h = await holder($)
  if (!h.ours || !h.pid) return check($, h.pid ? `Port ${PORT} is not our tunnel; left alone.` : 'Was not running.')
  await $.process.run(['kill', String(h.pid)])
  return check($, 'Stopped. The server on the other side ends with it.')
}

const fail = ($: EngineInterface) => (err: unknown) => $.ui.log(String(err))

// The looks run only in a session that asked for the pane, as open-work's do: with many sessions open, each one
// looked on its own clock otherwise, all day (18.12.2026). Once a minute from then on: whether the tunnel still stands,
// and what the server lists. The pane's ↻ and /ssh-tunnel look at once.
let begun = false
function begin($: EngineInterface) {
  if (begun) return
  begun = true
  void check($).catch(fail($))
  $.clock.every(60_000, () => check($).catch(fail($)))
}

export const register: Register = (on, options) => {
  configure(options)
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'ssh-tunnel', description: 'The SSH tunnel to a folder of HTML files on a server: status, start, stop, open' })
    return r
  })

  on('command.run', { command: 'ssh-tunnel' }, async $ => {
    begin($)
    await $.ui.open({ id: PANE, title: 'SSH tunnel', focus: true })
    await check($)
    const t = await read($, tunnel)
    return { text: t.up ? `SSH tunnel: up, ${t.files.length} on the server, ${URL}` : 'SSH tunnel: down.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    // a pane kept from before a restart is open without the command
    begin($)
    const { Box, Text, Button } = $.ui.resolve(e)
    const t = await read($, tunnel)
    const open = (url: string) => () => void $.process.run(['open', url]).catch(fail($))
    return (
      <Box flexDirection="column">
        <Text>
          <Text color={t.up ? 'success' : 'inactive'}>{t.up ? '● ' : '○ '}</Text>
          <Text bold>{t.up ? 'Tunnel up' : 'Tunnel down'}</Text>
          <Text dimColor>
            {' '}
            · {HOST ? `${HOST.split('@').pop()} → ${URL}` : 'no server set: /config, ssh-tunnel'}
            {t.pid ? ` · ssh ${t.pid}` : ''}
          </Text>
        </Text>
        {t.other && <Text color="warning">Port {PORT} is taken by {t.other}.</Text>}
        <Box flexDirection="row" marginTop={1}>
          {!t.up && (
            <Button key="start" variant="primary" onPress={() => void start($).catch(fail($))}>
              Start
            </Button>
          )}
          {t.up && (
            <Button key="stop" onPress={() => void stop($).catch(fail($))}>
              Stop
            </Button>
          )}
          {t.up && (
            <Button key="open" onPress={open(URL)}>
              Open in browser
            </Button>
          )}
          <Button key="check" plain onPress={() => void check($).catch(fail($))}>
            <Text dimColor>  ↻ check</Text>
          </Button>
        </Box>
        {t.note && <Text dimColor>{t.note}</Text>}
        {t.up && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>{t.files.length ? `On the server (${t.files.length})` : 'The folder on the server is empty.'}</Text>
            {t.files.map(f => (
              <Button key={`file:${f}`} plain onPress={open(`${URL}${encodeURI(f)}`)}>
                <Text color="suggestion">  ↗ {f}</Text>
              </Button>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
