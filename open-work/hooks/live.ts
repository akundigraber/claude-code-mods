import type { EngineInterface } from 'claude-code'

import type { Seat } from '../types'

export type SessionFile = { pid?: number; cwd: string; sessionId?: string; name?: string; status?: string }
type Line = { type?: string; sessionId?: string; timestamp?: string; message?: { stop_reason?: string; content?: unknown } }
type Block = { type?: string; name?: string; text?: string }

// A session works right now when it says so (a terminal session writes „busy“ into its file), or when its transcript
// was written lately: the app's sessions leave their status as it was at their start.
const LATELY = 90_000

// The tools a session asks the person through; while one of them is its last step, it waits for an answer.
const ASKING: Record<string, Seat['asks']> = { AskUserQuestion: 'question', ExitPlanMode: 'plan' }

// The sessions running a command now, by their pid: each Bash call, in the foreground or the background, is a shell
// under the session's process started from its snapshot. Neither the transcript nor the session file shows a command
// left running in the background after the turn ended (a session's tests, nine minutes long, read „idle“).
export type Running = Map<number, { command: string; seconds: number }>

// Read together with each session's cpu in one ps: `machineNow`.

// The same from ps's lines „ppid etime command“, read here or on another machine.
export function runningIn(text: string, home: string): Running {
  const marker = `${home}/.claude/shell-snapshots/`
  const running: Running = new Map()
  for (const l of text.split('\n')) {
    if (!l.includes(marker)) continue
    const [ppid = '', etime = '', ...rest] = l.trim().split(/\s+/)
    const pid = Number(ppid)
    if (!pid) continue
    const seconds = elapsed(etime)
    // The shell runs „… && eval '<the call's command>' < /dev/null && pwd -P …“; the part inside eval is the command.
    const command = /eval '((?:[^']|'\\'')*)'/.exec(rest.join(' '))?.[1]?.replace(/'\\''/g, "'") ?? ''
    const before = running.get(pid)
    if (!before || seconds > before.seconds) running.set(pid, { command, seconds })
  }
  return running
}

// What each session uses of the machine now: its own process and every one under it (its shells, a test suite, a
// build, a browser it started), summed. ps's %cpu: 100 is one core.
export type Cpu = Map<number, number>

// The commands running and the cpu, from one ps (2.12.: two every ten seconds were two of the pane's 40 to 60).
export async function machineNow($: EngineInterface, home: string): Promise<{ running: Running; cpu: Cpu }> {
  const ps = await $.process.run(['ps', '-axo', 'pid=,ppid=,%cpu=,etime=,command=']).catch(() => undefined)
  const lines = (ps?.stdout ?? '').split('\n').map(l => l.trim().split(/\s+/))
  return {
    running: runningIn(lines.map(([, ppid = '', , etime = '', ...rest]) => `${ppid} ${etime} ${rest.join(' ')}`).join('\n'), home),
    cpu: cpuIn(lines.map(([pid = '', ppid = '', cpu = '']) => `${pid} ${ppid} ${cpu}`).join('\n')),
  }
}

// The same from lines „pid ppid cpu“; ps writes „12,5“ where the language is German.
export function cpuIn(text: string): Cpu {
  const children = new Map<number, number[]>()
  const own = new Map<number, number>()
  for (const l of text.split('\n')) {
    const [pid, ppid, cpu] = l.trim().split(/\s+/).map(n => Number(n.replace(',', '.')))
    if (!pid || ppid === undefined || cpu === undefined || Number.isNaN(cpu)) continue
    own.set(pid, cpu)
    children.set(ppid, [...(children.get(ppid) ?? []), pid])
  }
  const total = new Map<number, number>()
  const sum = (pid: number, seen: Set<number>): number => {
    if (seen.has(pid)) return 0
    seen.add(pid)
    return (own.get(pid) ?? 0) + (children.get(pid) ?? []).reduce((a, c) => a + sum(c, seen), 0)
  }
  for (const pid of own.keys()) total.set(pid, Math.round(sum(pid, new Set())))
  return total
}

// ps's elapsed time, „[[dd-]hh:]mm:ss“, in seconds.
function elapsed(etime: string): number {
  const [days, clock = ''] = etime.includes('-') ? etime.split('-') : ['0', etime]
  return Number(days) * 86400 + clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

// What a running command is, for a person: the Bash call's own description, else the command cut short, long paths
// down to their last part. A long run's call lies further back than the short end read for the beat (27.11.: the
// Skill system's suite, 230 KB back), so the last 2 MB are searched once and the answer kept for the command.
const described = new Map<string, string>()

async function commandOf($: EngineInterface, file: string, tail: string, command: string): Promise<string> {
  if (!command) return 'a command'
  const key = `${file}\n${command}`
  const known = described.get(key)
  if (known !== undefined) return known
  let what = descriptionIn(tail, command)
  if (!what) {
    const longer = await $.process.run(['tail', '-c', '2000000', file]).catch(() => undefined)
    what = descriptionIn(longer?.stdout ?? '', command)
  }
  if (described.size > 200) described.clear()
  const said = what ?? shortOf(command)
  described.set(key, said)
  return said
}

// A command cut short for a person, long paths down to their last part.
const shortOf = (command: string) => {
  const short = command.replace(/\/[^\s'";|&]*\/([^\s/'";|&]+)/g, '$1').replace(/\s+/g, ' ').trim()
  return short.length > 60 ? `${short.slice(0, 59)}…` : short
}

// What a running command is, from the end of a transcript alone: on another machine nothing further back is read.
export const describedIn = (tail: string, command: string) => (command ? (descriptionIn(tail, command) ?? shortOf(command)) : 'a command')

function descriptionIn(tail: string, command: string): string | undefined {
  const probe = JSON.stringify(command).slice(1, 41)
  for (const raw of tail.split('\n').reverse()) {
    if (!raw.includes(probe)) continue
    if (!raw.includes('"name":"Bash"')) continue
    try {
      const line = JSON.parse(raw) as Line
      const blocks = (Array.isArray(line.message?.content) ? line.message.content : []) as (Block & { input?: { command?: string; description?: string } })[]
      const call = blocks.find(b => b.type === 'tool_use' && b.input?.command === command)
      if (call?.input?.description) return call.input.description
    } catch {
      // a line cut by the tail's start
    }
  }
  return undefined
}

// The names the person gave sessions' tabs in Orca, by session id. Orca writes them into its own profile store, not
// into Claude Code's session file or the transcript (27.11.: „Skill system“ stood only there). Each tab there carries
// `customTitle` (or `customLabel`) beside `aiVaultTitle.sessionId`. Read only, and none where Orca is not installed.
// Names change seldom: the beat between two passes takes the ones read in the last five minutes (2.12.).
let tabsRead: { at: number; names: Map<string, string> } | undefined

export async function tabNames($: EngineInterface, home: string, recent = false): Promise<Map<string, string>> {
  if (recent && tabsRead && Date.now() - tabsRead.at < 300_000) return tabsRead.names
  const names = await tabNamesNow($, home)
  tabsRead = { at: Date.now(), names }
  return names
}

async function tabNamesNow($: EngineInterface, home: string): Promise<Map<string, string>> {
  const db = `${home}/Library/Application Support/orca/profiles/local-default/profile-state.db`
  const names = new Map<string, string>()
  if (!(await $.fs.stat(db).catch(() => undefined))) return names
  const out = await $.process
    .run(['sqlite3', `file:${db}?mode=ro`, "select payload from profile_state_document_parts where part_key like '%tabsByWorktree%' or part_key like '%unifiedTabs%'"])
    .catch(() => undefined)
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as { customTitle?: unknown; customLabel?: unknown; aiVaultTitle?: { sessionId?: unknown } }
    const id = o.aiVaultTitle?.sessionId
    const name = typeof o.customTitle === 'string' && o.customTitle ? o.customTitle : typeof o.customLabel === 'string' ? o.customLabel : ''
    if (typeof id === 'string' && name) names.set(id, name)
    Object.values(v).forEach(walk)
  }
  for (const line of (out?.stdout ?? '').split('\n')) {
    try {
      walk(JSON.parse(line))
    } catch {
      // a part that is not one JSON line
    }
  }
  return names
}

// A folder as Claude Code names it under ~/.claude/projects and /tmp/claude-<uid>: every character but a letter or a
// digit a „-“ (9.12.: only „/“ and „.“ were, so a folder with a space, „Application Support“, was looked for in vain).
export const folderName = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-')

export const transcriptOf = (home: string, d: SessionFile) =>
  `${home}/.claude/projects/${folderName(d.cwd)}/${d.sessionId}.jsonl`

// What a transcript gave when last read, by its file. A session that wrote nothing since costs no process on the beat
// (2.12.: the pane started 40 to 60 processes every ten seconds, and Defender looked at each).
const kept = new Map<string, { mtimeMs: number; size: number; text: string; deeper?: string; first?: string }>()

// Where one session stands now: working, asking the person, or neither; its parent when it is a fork; and the
// agents it started that still run. `tail` is the end of its transcript when the caller has read it already.
export async function seatOf($: EngineInterface, home: string, d: SessionFile, tail?: string, running?: Running, cpu?: Cpu): Promise<Seat> {
  const file = transcriptOf(home, d)
  const stat = await $.fs.stat(file).catch(() => undefined)
  // A transcript as long and as old as when it was last read is not read again.
  const was = kept.get(file)
  const same = was !== undefined && stat !== undefined && was.mtimeMs === stat.mtimeMs && was.size === stat.size
  const text = tail ?? (same ? was.text : ((await $.process.run(['tail', '-c', '60000', file]).catch(() => undefined))?.stdout ?? ''))
  // Bookkeeping lines can fill the whole tail (27.11.: this session's own pane logs, 60 KB of them); then the last
  // turn is looked for further back, in the conversation's own lines only.
  const deeper = lastTurn(text).found
    ? ''
    : same && was.deeper !== undefined
      ? was.deeper
      : ((await $.process.run(['sh', '-c', `tail -c 3000000 "$0" | grep -E '"type":"(user|assistant)"' | tail -n 20`, file]).catch(() => undefined))?.stdout ?? '')
  const agents = await agentsOf($, home, d)
  // A fork's transcript opens with its parent's lines, under the parent's id; its start never changes.
  const first = was?.first ?? /"sessionId":"([^"]+)"/.exec((await $.process.run(['head', '-c', '4000', file]).catch(() => undefined))?.stdout ?? '')?.[1]
  if (kept.size > 500) kept.clear()
  if (stat) kept.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, text: text.slice(-60_000), deeper: lastTurn(text).found ? undefined : deeper, first })
  const now = d.pid !== undefined ? running?.get(d.pid) : undefined
  const command = now ? { what: await commandOf($, file, text, now.command), seconds: now.seconds } : undefined
  const seat = seatFrom(d, text, { deeper, mtimeMs: stat?.mtimeMs, first, agents, running, cpu, command })
  return { ...seat, tests: newest(seat.tests, await testsInTasks($, d)) }
}

// The same, judged from what was read already: here, or on another machine in one go (`remote.ts`).
export function seatFrom(
  d: SessionFile,
  text: string,
  o: { deeper?: string; mtimeMs?: number; first?: string; agents: Seat['agents']; running?: Running; cpu?: Cpu; command?: Seat['command'] },
): Seat {
  const id = d.sessionId ?? ''
  const turn = lastTurn(text).found ? lastTurn(text) : lastTurn(o.deeper ?? '')
  const { asks, ended } = turn
  // A turn that ended waits for the person, however fresh the file: Claude Code writes bookkeeping lines after it,
  // and a command it left running in the background does not change that.
  // Unless an agent it started still runs: the session waits for that, not for the person.
  const busy = !asks && (o.agents.length > 0 || (!ended && ((d.pid !== undefined && o.running?.has(d.pid) === true) || d.status === 'busy' || (o.mtimeMs !== undefined && Date.now() - o.mtimeMs < LATELY))))
  const parent = o.first && o.first !== id ? o.first : undefined
  return { id, name: titleOf(text) ?? d.name ?? '', parent, busy, asks, since: lastSaid(`${o.deeper ?? ''}\n${text}`) ?? o.mtimeMs, agents: o.agents, tests: testsIn(text), command: o.command, cpu: d.pid !== undefined ? o.cpu?.get(d.pid) : undefined }
}

// The title the person sees for a session: the one they gave it (/rename), else the one Claude Code made from the
// chat. The session file's `name` is the terminal's or Orca's tab („myrepo-81“), the last resort. Both lines come again
// and again in the transcript, so its end holds them.
export function titleOf(tail: string): string | undefined {
  const last = (kind: string) => [...tail.matchAll(new RegExp(`"type":"${kind}","${kind === 'custom-title' ? 'customTitle' : 'aiTitle'}":"((?:[^"\\\\]|\\\\.)*)"`, 'g'))].at(-1)?.[1]
  const raw = last('custom-title') ?? last('ai-title')
  if (raw === undefined) return undefined
  try {
    return JSON.parse(`"${raw}"`) as string
  } catch {
    return raw
  }
}

// When the person or the session last said something. The file's own time says less: Claude Code keeps writing
// bookkeeping lines (bridge, cost, a message from another session held) into a conversation that has long ended.
function lastSaid(tail: string): number | undefined {
  for (const raw of tail.split('\n').reverse()) {
    if (!raw.includes('"type":"user"') && !raw.includes('"type":"assistant"')) continue
    try {
      const line = JSON.parse(raw) as Line
      const at = line.timestamp ? Date.parse(line.timestamp) : NaN
      if ((line.type === 'user' || line.type === 'assistant') && !Number.isNaN(at)) return at
    } catch {
      // a line cut by the tail's start
    }
  }
  return undefined
}

// A test run's progress as pytest prints it: „[ 97%]“ on each line, and at the end „9120 passed, 2 failed in 312.5s“.
// A session that runs the suite elsewhere (on a server) reads its log now and then: what it read
// stands in its transcript. One run in the background here writes it to the session's task file.
const PERCENT = /\[\s*(\d{1,3})%\]/g
const RESULT = /((?:\d+ (?:failed|passed|errors?|skipped|deselected|xfailed|xpassed|warnings?)(?:, )?)+) in [\d.]+s/g
// node --test closes with its counts, one a line: „ℹ pass 4065“, „ℹ fail 55“ (spec), „# pass 4065“ (tap). It prints
// no share while it runs, so a run of node shows once it is over (9.12.: a suite of 4125 read as nothing).
const NODE = /[ℹ#] (pass|fail|cancelled|skipped|todo) (\d+)/g

type Tests = NonNullable<Seat['tests']>

// The counts of node's last closing lines, said the way pytest says them; undefined without a „pass“ and a „fail“.
function nodeResult(text: string): { said: string; failed: boolean; index: number } | undefined {
  const counts = new Map<string, number>()
  let index = -1
  for (const m of text.matchAll(NODE)) {
    // a second run in the same text starts its counts again
    if (m[1] === 'pass') counts.clear()
    counts.set(m[1] ?? '', Number(m[2]))
    index = m.index ?? 0
  }
  const pass = counts.get('pass')
  const fail = counts.get('fail')
  if (pass === undefined || fail === undefined) return undefined
  const cancelled = counts.get('cancelled') ?? 0
  const skipped = counts.get('skipped') ?? 0
  const said = [`${pass} passed`, fail ? `${fail} failed` : '', cancelled ? `${cancelled} cancelled` : '', skipped ? `${skipped} skipped` : '']
  return { said: said.filter(Boolean).join(', '), failed: fail > 0 || cancelled > 0, index }
}

// The last progress or result in a text, the result winning when it comes after the last progress.
export function testsOfText(text: string, at: number): Tests | undefined {
  const percent = [...text.matchAll(PERCENT)].at(-1)
  const result = [...text.matchAll(RESULT)].at(-1)
  const node = nodeResult(text)
  if (node && node.index > (percent?.index ?? -1) && node.index > (result?.index ?? -1)) return { result: node.said, failed: node.failed, at }
  if (result && (!percent || (result.index ?? 0) > (percent.index ?? 0))) {
    const said = (result[1] ?? '').replace(/, $/, '')
    return { result: said, failed: /\b\d+ (failed|errors?)\b/.test(said), at }
  }
  return percent ? { percent: Number(percent[1]), at } : undefined
}

// From the transcript: the newest tool result that carries a progress or result line.
function testsIn(tail: string): Tests | undefined {
  for (const raw of tail.split('\n').reverse()) {
    if (!raw.includes('%]') && !raw.includes(' passed') && !raw.includes(' failed') && !raw.includes(' pass ')) continue
    try {
      const line = JSON.parse(raw) as Line & { toolUseResult?: unknown }
      if (line.type !== 'user') continue
      const at = line.timestamp ? Date.parse(line.timestamp) : 0
      const found = testsOfText(JSON.stringify(line.message?.content ?? ''), at)
      if (found) return found
    } catch {
      // a line cut by the tail's start
    }
  }
  return undefined
}

let uid: string | undefined
// What a task's output said, kept while the file stays as it was.
const outputs = new Map<string, { mtimeMs: number; found?: Tests }>()

// From the session's task files here: Claude Code writes a background command's output to
// /tmp/claude-<uid>/<folder>/<session>/tasks/<task>.output (/private/tmp on macOS, where /tmp leads). Only one written
// in the last ten minutes counts.
async function testsInTasks($: EngineInterface, d: SessionFile): Promise<Tests | undefined> {
  if (!d.sessionId) return undefined
  uid ??= (await $.process.run(['id', '-u']).catch(() => undefined))?.stdout.trim()
  if (!uid) return undefined
  const dir = `/tmp/claude-${uid}/${folderName(d.cwd)}/${d.sessionId}/tasks`
  const files = await $.fs.list(dir).catch(() => [])
  const fresh = files.filter(f => f.name.endsWith('.output') && Date.now() - f.mtimeMs < 600_000).sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const f of fresh.slice(0, 3)) {
    const path = `${dir}/${f.name}`
    const known = outputs.get(path)
    const found =
      known?.mtimeMs === f.mtimeMs ? known.found : testsOfText((await $.process.run(['tail', '-c', '4000', path]).catch(() => undefined))?.stdout ?? '', f.mtimeMs)
    if (outputs.size > 200) outputs.clear()
    outputs.set(path, { mtimeMs: f.mtimeMs, found })
    if (found) return found
  }
  return undefined
}

const newest = (a?: Tests, b?: Tests) => (a && b ? (a.at >= b.at ? a : b) : (a ?? b))

// The last step the session took: a question to the person still open, or a turn that ended (on a question, or not).
function lastTurn(tail: string): { asks: Seat['asks']; ended: boolean; found: boolean } {
  const lines = tail.split('\n').reverse()
  for (const raw of lines) {
    let line: Line
    try {
      line = JSON.parse(raw) as Line
    } catch {
      continue
    }
    if (line.type === 'user') return { asks: undefined, ended: false, found: true }
    if (line.type !== 'assistant') continue
    const blocks = (Array.isArray(line.message?.content) ? line.message.content : []) as Block[]
    const tool = blocks.findLast(b => b.type === 'tool_use')
    if (tool) return { asks: ASKING[tool.name ?? ''], ended: false, found: true }
    const said = blocks.findLast(b => b.type === 'text')?.text?.trim() ?? ''
    const ended = line.message?.stop_reason === 'end_turn'
    return { asks: ended && said.endsWith('?') ? 'question' : undefined, ended, found: true }
  }
  return { asks: undefined, ended: false, found: false }
}

// The agents a session started that have not finished: each leaves `<id>.meta.json` beside its transcript.
async function agentsOf($: EngineInterface, home: string, d: SessionFile): Promise<Seat['agents']> {
  const dir = transcriptOf(home, d).replace(/\.jsonl$/, '/subagents')
  const files = await $.fs.list(dir).catch(() => [])
  const running: Seat['agents'] = []
  for (const f of files) {
    if (!f.name.endsWith('.meta.json')) continue
    try {
      const meta = JSON.parse(String(await $.fs.read(`${dir}/${f.name}`))) as { agentType?: string; description?: string; finished?: boolean }
      const log = await $.fs.stat(`${dir}/${f.name.replace(/\.meta\.json$/, '.jsonl')}`).catch(() => undefined)
      // An agent whose session ended mid-run never says it finished; one silent for ten minutes counts as gone.
      if (meta.finished || !log || Date.now() - log.mtimeMs > 600_000) continue
      running.push({ type: meta.agentType ?? 'agent', what: meta.description ?? '' })
    } catch {
      // a meta file being written right now; the next beat reads it
    }
  }
  return running
}
