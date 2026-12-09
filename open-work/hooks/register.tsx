import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Board, Card, Check, LonePr, OpenWork, Remote, Seat, Task, Worktree } from '../types'
import { readBoard } from './board'
import { checkTypes, question } from './check'
import { baseOf } from './base'
import { insideOf, leftovers, SLOW, STAT } from './git'
import { removeWorktree } from './remove'
import { folderName, machineNow, seatOf, tabNames } from './live'
import { pastSessions, searchTranscripts } from './past'
import { type Far, farOf, readRemote, resumeCommand } from './remote'

const PANE = 'open-work'
// A worktree's name starts this far in, under a session's tree or beside a lone worktree's dot.
const LEAD = 5
// The table's columns: the session's name, then what it runs now.
const NAME = 34
const RUN = 8
const CPU = 7
// A name cut at its end, padded to its column.
const cut = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`).padEnd(width)
// A time of day as 13:11; toLocaleTimeString's „1:11:37 PM“ cut to five characters read „1:11:“.
const clock = (at: number) => {
  const d = new Date(at)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

// A test run's progress as a bar of ten cells, each split in eighths: 97 % is nine full cells and six eighths.
const EIGHTHS = '·▏▎▍▌▋▊▉'
function bar(percent: number, cells = 10): string {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells * 8)
  const full = Math.floor(filled / 8)
  const part = full < cells ? (EIGHTHS[filled % 8] ?? ' ') : ''
  return '█'.repeat(full) + part + '·'.repeat(Math.max(0, cells - full - 1))
}

// A test run's progress or result stands on its session's line for half an hour after the session last saw it.
const TESTS_SHOWN = 30 * 60 * 1000

// An idle session's colour: a clear orange. The theme's „warning“ reads yellow in most terminals.
const IDLE = '#ff8700'
const work = atom({ plugin: 'open-work', key: 'work' } as const, { rows: [], checkedAt: 0 } as OpenWork)
const boards = atom({ plugin: 'open-work', key: 'boards' } as const, [] as Board[])
const FACTORY = 'factory'
// The cards, lanes and lists the person opened on the board, by key.
const opened = atom({ plugin: 'open-work', key: 'opened' } as const, [] as string[])
// The quick checks the person started, by worktree path.
const remote = atom({ plugin: 'open-work', key: 'remote' } as const, { rows: [], at: 0 } as Remote)
// Which machine the pane shows: this one or the other machine the options name, one at a time, by a switch.
const HERE = 'here'
// The other machine, from the options; none where no host is set.
let far: Far | undefined
const view = atom({ plugin: 'open-work', key: 'place' } as const, HERE as string)
const checks = atom({ plugin: 'open-work', key: 'checks' } as const, {} as Record<string, Check>)

// The machine is often busy with builds of other sessions; this many worktrees are read at once.
const AT_ONCE = 10

// `tail` is the end of the session's transcript: what it worked on lately, read to find the worktree it names.
// `pids`: every process that holds this conversation; one conversation open in the app and a terminal is one session.
type Session = { pid: number; pids: number[]; place: string; cwd: string; name: string; id?: string; status?: string; tail?: string; seat: Seat }

const base = (path: string) => path.split('/').filter(Boolean).pop() ?? path

// The branch says what the work is; a folder name like agent-a6fceb7f… does not. A branch's own prefix is dropped.
const label = (w: Worktree) => (w.isMain ? `${w.branch} ⌂` : w.branch.replace(/^claude\//, ''))

// What is left to do, read from the numbers: what a person would do next with the worktree.
// Only a commit message found in main proves no content: §305 reached main with one line changed. Such a branch is
// named, never offered for removal.
const byMessage = (w: Worktree) => w.inside?.includes(' as ') === true

// A name too long for its column keeps its start and its end, where branches differ (fix/…-306, fix/…-on-main-2).
const fit = (name: string, width: number) =>
  (name.length <= width ? name : `${name.slice(0, Math.ceil((width - 1) / 2))}…${name.slice(name.length - Math.floor((width - 1) / 2))}`).padEnd(width)

// Git shows the worktree's work in main or a newer branch, by commit, by patch or by a merge that changes nothing; and
// nothing is left in it but leftovers (`junk`, named on the button).
const inMain = (w: Worktree) =>
  !w.isMain && w.changed === 0 && (w.added === 0 || w.junk !== undefined) && (w.landed || w.unmerged === 0 || (w.inside !== undefined && !byMessage(w)))

// A session counts as finished when it has said nothing for a day and is not asking: Invoice reminders, 27.11., ten days.
const DAY = 24 * 3600 * 1000
const resting = (w: Worktree) => w.seats.length > 0 && w.seats.every(s => !s.busy && !s.asks && s.since !== undefined && Date.now() - s.since > DAY)

// Done: its work is in main and its sessions are finished. The pane cannot end a session; the person closes it.
const done = (w: Worktree) => resting(w) && inMain(w)

// A worktree that can go: nobody is on it and its work is in main.
const canGo = (w: Worktree) => w.seats.length === 0 && inMain(w)

// The worktrees being removed now. A press that comes again meanwhile (a double click, a held key) does nothing: run
// twice, the second run read the files the first was deleting and called them not committed.
const removing = new Set<string>()

// The press on „remove“: the first arms it, the second removes, after reading everything again (`removeWorktree`).
async function remove($: EngineInterface, w: Worktree) {
  const key = `remove:${w.path}`
  // Taken before the first await, so two presses at once cannot both pass.
  if (removing.has(w.path)) return
  removing.add(w.path)
  try {
    if (!(await read($, opened)).includes(key)) {
      await update($, opened, keys => [...keys, key])
      return
    }
    await update($, opened, keys => keys.filter(k => k !== key))
    const said = await removeWorktree($, w)
    $.ui.toast(said)
    $.ui.log(said)
    if (said.startsWith('Removed')) await update($, work, all => ({ ...all, rows: all.rows.filter(r => r.path !== w.path) }))
  } finally {
    removing.delete(w.path)
  }
}

// The session on a worktree that waits for the person, and for what.
const asking = (w: Worktree) => w.seats.find(s => s.asks)
const asksText = (s: Seat) => `${s.name} ${s.asks === 'plan' ? 'has a plan for you to approve' : 'asks you'}`

// What is left to do with a worktree, read from git; whether a session works on it stands on the session's line.
const verdict = (w: Worktree): { text: string; color: 'success' | 'error' | 'suggestion' | 'inactive' | 'warning' } => {
  if (done(w)) return { text: 'done · close the session', color: 'inactive' }
  if (w.changed > 0 && w.seats.length > 0) return { text: `${w.changed} not committed yet`, color: 'warning' }
  if (w.changed > 0) return { text: 'commit or throw away', color: 'error' }
  if (w.pr?.state === 'OPEN') return { text: `PR #${w.pr.number}${w.pr.draft ? ' draft' : ''} open: review and merge`, color: 'suggestion' }
  if (w.pr?.state === 'CLOSED' && w.unmerged > 0 && !w.landed) return { text: `PR #${w.pr.number} closed unmerged: merge or drop`, color: 'suggestion' }
  if (w.pr?.state === 'MERGED' && w.unmerged > 0 && !w.landed) return { text: `PR #${w.pr.number} merged, ${w.unmerged} commits came after`, color: 'suggestion' }
  if (w.inside && byMessage(w)) {
    const [where = '', hashes = ''] = w.inside.split(' as ')
    const n = hashes.split(', ').length
    return { text: `same commit message${n > 1 ? `s (${n})` : ` as ${hashes}`} in ${where}, compare before removing`, color: 'suggestion' }
  }
  if (w.inside) return { text: `in ${w.inside}, can go`, color: 'inactive' }
  if (w.unmerged > 0 && !w.landed) return { text: 'merge or drop', color: 'suggestion' }
  if (w.landed) return { text: 'in main, can go', color: 'inactive' }
  if (w.junk && inMain(w)) return { text: 'in main, can go', color: 'inactive' }
  if (w.isMain) return w.added > 0 ? { text: `${w.added} new, not tracked by git`, color: 'inactive' } : { text: 'nothing open', color: 'inactive' }
  return { text: w.added > 0 ? 'only new files, check' : 'can go', color: 'inactive' }
}

// A press asks about the worktree; nothing is changed until the person says so.
const ask = (w: Worktree) =>
  `Look at the worktree ${w.path} (branch ${w.branch}, repository ${w.repo}). ` +
  `What is in it that main does not have: changed files, new files, commits? Is any of it already in main? ` +
  `Say in a few lines whether real work is left and what you suggest: commit, merge, keep or remove. Change nothing.`

// A session that works in the worktree knows it best, so a green line asks that session; the rest ask this one.
// Where the message does not arrive (the session ended since the last check), this session is asked instead.
async function press($: EngineInterface, w: Worktree) {
  // A worktree on the other machine: this session cannot look into it; the command that resumes its session there is
  // copied.
  if (w.place) {
    const id = w.sessionIds[0]
    if (!id || !far) return
    const command = resumeCommand(far, w, id)
    const copied = await $.process.run(['sh', '-c', 'printf %s "$0" | pbcopy', command]).catch(() => undefined)
    $.ui.toast(copied?.exitCode === 0 ? `Copied: ${command}` : `To resume it: ${command}`)
    return
  }
  const id = w.isMain ? undefined : w.sessionIds[0]
  if (id) {
    const sent = await $.session.send({ to: { sessionId: id }, text: ask(w) }).catch(() => undefined)
    if (sent?.isDelivered) {
      // The receiving session may hold a message from another session until its person lets it in.
      $.ui.toast(`Sent to ${w.sessions[0] ?? 'its session'}. That session may ask you to let the message in; the answer comes there.`)
      return
    }
  }
  await $.prompt.submit({ text: ask(w) })
}

// A dot: blinking while its session (or a session on its worktree) works, where the surface can run a Client
// (terminal, desktop); „?“ while one asks the person. The module path stands here as the literal the engine reads.
function blinker(els: ReturnType<EngineInterface['ui']['resolve']>) {
  const { Box, Text } = els
  const Client = 'Client' in els ? els.Client : undefined
  // The dot keeps its column however long the rest of the line is.
  return (on: { key: string; busy: boolean; asks: boolean }, color: string, mark: string) => (
    <Box width={1} flexShrink={0}>
      {on.asks ? <Text color="warning">?</Text> : on.busy && Client ? <Client key={`dot:${on.key}`} module="./dot.tsx" props={{ color }} width={1} /> : <Text color={color}>{mark}</Text>}
    </Box>
  )
}

// „app + terminal“ is open twice, „app + terminal + terminal“ three times.
const times = (places: string) => {
  const n = places.split(' + ').length
  return n === 2 ? 'twice' : `${n} times`
}


// The sessions on a worktree by name; two of the same name read „Search index ×2“, not the name twice.
const who = (w: Worktree) =>
  [...new Set(w.sessions)].map(n => {
    const times = w.sessions.filter(m => m === n).length
    return times > 1 ? `${n} ×${times}` : n
  }).join(', ')

const count = (n: number, width: number) => (n > 0 ? `${n}` : '').padStart(width)

const age = (seconds: number) => {
  if (!seconds) return ''
  const mins = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60))
  if (mins < 60) return `${mins}m`
  if (mins < 60 * 48) return `${Math.round(mins / 60)}h`

  return `${Math.round(mins / 60 / 24)}d`
}

// A session starts in one folder and often moves into a worktree later; every line of its transcript names the
// folder it ran in, so the last one is where it works now. The transcript lies under the start folder's name.
async function workingIn($: EngineInterface, home: string, start: string, id: string) {
  const file = `${home}/.claude/projects/${folderName(start)}/${id}.jsonl`
  // 2 MB: a long turn about something else (a pasted message, another branch) must not push the worktree out of view.
  const tail = await $.process.run(['tail', '-c', '2000000', file]).catch(() => undefined)
  const text = tail?.exitCode === 0 ? tail.stdout : ''
  const all = [...text.matchAll(/"cwd":"([^"]+)"/g)]

  return { cwd: all.at(-1)?.[1], tail: text }
}

// Between the passes, every ten seconds, only where the sessions on the open worktrees stand: a few small files.
async function pulse($: EngineInterface) {
  const { rows } = await read($, work)
  const ids = new Set(rows.flatMap(w => w.sessionIds))
  // A title found once stays when the short end read here no longer holds it.
  const titles = new Map(rows.flatMap(w => w.seats).map(s => [s.id, s.name]))
  const home = await $.env.get('HOME')
  if (!home || ids.size === 0) return
  const dir = `${home}/.claude/sessions`
  const seats = new Map<string, Seat>()
  const { running, cpu } = await machineNow($, home)
  const tabs = await tabNames($, home, true)
  for (const f of await $.fs.list(dir)) {
    if (!f.name.endsWith('.json')) continue
    try {
      const d = JSON.parse(String(await $.fs.read(`${dir}/${f.name}`)))
      if (!ids.has(d.sessionId)) continue
      // One conversation open in two places has two files: it works when either copy says so.
      const found = await seatOf($, home, { ...d, name: titles.get(d.sessionId) || d.name || base(d.cwd) }, undefined, running, cpu)
      // A name the person gave the tab in Orca wins over the transcript's.
      const seat = { ...found, name: tabs.get(d.sessionId) ?? found.name }
      const seen = seats.get(d.sessionId)
      seats.set(d.sessionId, seen ? { ...seat, busy: seen.busy || seat.busy, cpu: (seen.cpu ?? 0) + (seat.cpu ?? 0) } : seat)
    } catch {
      // a session file being rewritten right now; the next beat reads it
    }
  }
  const now = (w: Worktree) => w.seats.map(s => {
    const fresh = seats.get(s.id)
    return fresh ? { ...fresh, twice: s.twice } : s
  })
  const same = (w: Worktree) => JSON.stringify(now(w)) === JSON.stringify(w.seats)
  if (rows.every(same)) return
  await update($, work, all => ({ ...all, rows: all.rows.map(w => ({ ...w, seats: now(w), busy: now(w).some(s => s.busy) })) }))
}

// How often a transcript names a worktree's folder as a whole: `…/e56-english/` or `…/e56-english"`, not `…/e56-english-2`.
const mentions = (tail: string, path: string) => tail.split(path).slice(1).filter(rest => !/^[\w-]/.test(rest)).length

// A session in the main checkout often works in a worktree through its paths (`git -C .claude/worktrees/x`) and
// never moves there; the worktree its recent work names most, ten times at least, is the one it works on.
const NAMED = 10

// How a session file names where it runs, as the person knows the place.
const PLACES: Record<string, string> = { 'claude-desktop': 'app', cli: 'terminal', orca: 'Orca' }

async function sessions($: EngineInterface): Promise<Session[]> {
  const home = await $.env.get('HOME')
  if (!home) return []
  const dir = `${home}/.claude/sessions`
  const files = (await $.fs.list(dir)).filter(f => f.name.endsWith('.json'))
  const all: Session[] = []
  const { running, cpu } = await machineNow($, home)
  const tabs = await tabNames($, home)
  for (const f of files) {
    try {
      const d = JSON.parse(String(await $.fs.read(`${dir}/${f.name}`)))
      if (typeof d.pid === 'number' && typeof d.cwd === 'string') {
        const now = typeof d.sessionId === 'string' ? await workingIn($, home, d.cwd, d.sessionId) : undefined
        const name = d.name || base(d.cwd)
        const found = await seatOf($, home, { ...d, name }, now?.tail, running, cpu)
        const seat = { ...found, name: tabs.get(d.sessionId) ?? found.name }
        all.push({ pid: d.pid, pids: [d.pid], place: PLACES[d.entrypoint] ?? d.entrypoint ?? 'terminal', cwd: now?.cwd ?? d.cwd, name: seat.name, id: d.sessionId, status: d.status, tail: now?.tail, seat })
      }
    } catch {
      // a session file being rewritten right now; the next pass reads it
    }
  }
  if (all.length === 0) return []
  const ps = await $.process.run(['ps', '-o', 'pid=', '-p', all.map(s => s.pid).join(',')])
  const alive = new Set(ps.stdout.split('\n').map(s => Number(s.trim())).filter(Boolean))

  // One conversation open in several places (the app, and `claude --resume` in a terminal) counts once.
  const once = new Map<string, Session>()
  for (const s of all.filter(s => alive.has(s.pid))) {
    const seen = s.id ? once.get(s.id) : undefined
    if (!seen) {
      once.set(s.id ?? `pid:${s.pid}`, s)
      continue
    }
    seen.pids.push(s.pid)
    seen.place = `${seen.place} + ${s.place}`
    seen.seat = { ...seen.seat, busy: seen.seat.busy || s.seat.busy, twice: seen.place, cpu: (seen.seat.cpu ?? 0) + (s.seat.cpu ?? 0) }
  }

  return [...once.values()]
}

async function repoOf($: EngineInterface, cwd: string) {
  const r = await $.process
    .run(['git', '-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
    .catch(() => undefined)
  if (!r || r.exitCode !== 0) return undefined

  return r.stdout.trim().replace(/\/\.git$/, '')
}

// The type check of one worktree, started by a press; the board shows „running“ until it ends.
async function check($: EngineInterface, w: Worktree) {
  await update($, checks, all => ({ ...all, [w.path]: { state: 'running' as const, text: 'checking types…', at: Date.now() } }))
  const result = await checkTypes($, w).catch(err => ({ state: 'fail' as const, text: String(err), at: Date.now() }))
  await update($, checks, all => ({ ...all, [w.path]: result }))
}


// A pass on a busy machine can outlast the clock's period; a second call shares the one running.
let running: Promise<void> | undefined

function scan($: EngineInterface) {
  running ??= pass($).finally(() => {
    running = undefined
  })

  return running
}

type Search = { repo: string; paths: string[]; open: Set<string> }

// The search of closed sessions' transcripts, after a pass has drawn; one at a time, a later pass waits for none.
let searching = false

async function searchAfter($: EngineInterface, searches: Search[]) {
  if (searching || searches.length === 0) return
  searching = true
  try {
    const home = (await $.env.get('HOME')) ?? ''
    for (const { repo, paths, open } of searches) {
      await searchTranscripts($, home, repo, paths, open)
      const lone = (await read($, work)).rows.filter(w => paths.includes(w.path) && w.seats.length === 0)
      const past = await pastSessions($, lone.map(w => w.path), open)
      await update($, work, all => ({ ...all, rows: all.rows.map(w => (past.has(w.path) ? { ...w, last: past.get(w.path) } : w)) }))
    }
  } catch (err) {
    $.ui.log(`closed sessions: ${String(err)}`)
  } finally {
    searching = false
  }
}

// While a pass runs, the pane names the step it is on.
const step = ($: EngineInterface, progress: string | undefined) => update($, work, w => ({ ...w, progress }))

async function pass($: EngineInterface) {
  try {
    await step($, 'reading sessions')
    const live = await sessions($)
    await step($, `${live.length} sessions, finding repositories`)
    const own = await $.session.cwd()
    // This session names every worktree while it looks at them; it counts only by its folder.
    const self = await $.session.id()
    const repos = new Set<string>()
    for (const cwd of new Set([own, ...live.map(s => s.cwd)])) {
      const repo = await repoOf($, cwd)
      if (repo) repos.add(repo)
    }
    // The deck, the pull requests and the merged branches are quick to read, so the board fills before the worktrees.
    const found = await Promise.all([...repos].map(repo => readBoard($, repo, base(repo)).catch(() => undefined)))
    await update($, boards, () => found.filter((b): b is Board => b !== undefined))
    const rows: Worktree[] = []
    const lonePrs: LonePr[] = []
    const searches: Search[] = []
    for (const repo of repos) {
      await step($, `${base(repo)}: listing worktrees`)
      const list = await $.process.run(['git', '-C', repo, 'worktree', 'list', '--porcelain'], SLOW)
      const branch = await baseOf($, repo)
      const trees = list.stdout
        .split('\n\n')
        .map(block => ({
          path: /^worktree (.+)$/m.exec(block)?.[1] ?? '',
          pid: Number(/^locked.*pid (\d+)/m.exec(block)?.[1] ?? 0),
        }))
        .filter(t => t.path)
      // Each branch's newest pull request, open, closed or merged; where gh is missing, none.
      const prList = await $.process
        .run(['gh', 'pr', 'list', '--state', 'all', '--limit', '300', '--json', 'number,state,headRefName,title,url,isDraft'], { cwd: repo })
        .catch(() => undefined)
      const prs = new Map<string, NonNullable<Worktree['pr']>>()
      type Listed = { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; headRefName: string; title: string; url: string; isDraft: boolean }
      if (prList?.exitCode === 0)
        for (const p of JSON.parse(prList.stdout) as Listed[])
          if (!prs.has(p.headRefName)) prs.set(p.headRefName, { number: p.number, state: p.state, url: p.url, title: p.title, draft: p.isDraft })
      const found: { path: string; branch: string; changed: number; added: number; unmerged: number; when: number; landed: boolean; conflicts: boolean; subject: string; pid: number }[] = []
      for (let i = 0; i < trees.length; i += AT_ONCE) {
        await step($, `${base(repo)}: worktree ${i + 1} of ${trees.length}`)
        const batch = await Promise.all(
          trees.slice(i, i + AT_ONCE).map(async t => {
            const out = await $.process
              .run(['sh', '-c', STAT, 'stat', t.path, branch], { timeoutMs: 120_000 })
              .catch(() => undefined)
            const [name = '', changed, added, unmerged, when, landed, conflicts, subject = ''] = (out?.stdout ?? '').replace(/\n$/, '').split('\t')
            if (!out || out.exitCode !== 0 || !name) return undefined
            return { ...t, branch: name, changed: Number(changed), added: Number(added), unmerged: Number(unmerged), when: Number(when), landed: landed === '1', conflicts: conflicts === '1', subject }
          }),
        )
        for (const one of batch) if (one) found.push(one)
      }
      // A session belongs to the deepest worktree its folder lies in, or to the worktree its agent locked.
      // A worktree with work not in main: only these are rows, so only these can take a session from the main checkout.
      const open = (w: (typeof found)[number]) => w.changed > 0 || w.added > 0 || (w.path !== repo && w.unmerged > 0)
      const owner = (s: Session) => {
        const at = found
          .filter(w => s.cwd === w.path || s.cwd.startsWith(`${w.path}/`))
          .sort((a, b) => b.path.length - a.path.length)[0]?.path
        if (at !== repo || !s.tail || s.id === self) return at
        const named = found
          .filter(w => w.path !== repo && open(w))
          .map(w => ({ path: w.path, times: mentions(s.tail ?? '', w.path) }))
          .sort((a, b) => b.times - a.times)[0]
        return named && named.times >= NAMED ? named.path : at
      }
      for (const w of found) {
        const isMain = w.path === repo
        // The main checkout stands while a session sits in it, even with nothing open, so no session drops out of view.
        if (!open(w) && !(isMain && live.some(s => owner(s) === w.path))) continue
        rows.push({
          repo: base(repo),
          path: w.path,
          name: isMain ? 'main checkout' : base(w.path),
          branch: w.branch,
          isMain,
          changed: w.changed,
          added: w.added,
          unmerged: isMain ? 0 : w.unmerged,
          landed: w.landed,
          lastCommit: w.when,
          sessions: live.filter(s => s.pids.includes(w.pid) || owner(s) === w.path).map(s => s.name),
          sessionIds: live.filter(s => s.id && (s.pids.includes(w.pid) || owner(s) === w.path)).map(s => s.id ?? ''),
          busy: live.some(s => s.seat.busy && (s.pids.includes(w.pid) || owner(s) === w.path)),
          seats: live.filter(s => s.id && (s.pids.includes(w.pid) || owner(s) === w.path)).map(s => s.seat),
          guessed: live.filter(s => s.id && !s.pids.includes(w.pid) && owner(s) === w.path && s.cwd !== w.path && !s.cwd.startsWith(`${w.path}/`)).map(s => s.id ?? ''),
          subject: w.subject,
          conflicts: w.conflicts,
          pr: prs.get(w.branch),
        })
      }
      // A committed branch nobody works on may only be a step the work moved on from.
      const mine = rows.filter(w => w.repo === base(repo) && !w.isMain)
      const others = mine.map(w => w.branch)
      const active = mine.filter(w => w.sessions.length > 0).map(w => w.branch)
      for (const w of mine.filter(w => (w.sessions.length === 0 || resting(w)) && w.changed === 0 && w.unmerged > 0 && !w.landed)) {
        await step($, `${base(repo)}: is ${w.branch} in another branch`)
        w.inside = await insideOf($, repo, w.branch, others, active, branch).catch(() => undefined)
      }
      for (const w of mine.filter(w => w.changed === 0 && w.added > 0)) w.junk = await leftovers($, w.path).catch(() => undefined)
      const lone = mine.filter(w => w.seats.length === 0)
      const seated = new Set([self, ...live.map(s => s.id ?? '')])
      const past = await pastSessions($, lone.map(w => w.path), seated)
      for (const w of lone) w.last = past.get(w.path)
      if (lone.length) searches.push({ repo, paths: mine.map(w => w.path), open: seated })
      // Open pull requests no worktree here is on: they wait for a review all the same.
      const here = new Set(trees.map(t => found.find(f => f.path === t.path)?.branch))
      for (const [branch, p] of prs)
        if (p.state === 'OPEN' && !here.has(branch))
          lonePrs.push({ repo: base(repo), branch, number: p.number, title: p.title ?? '', url: p.url ?? '', draft: p.draft === true })
    }
    rows.sort((a, b) => a.repo.localeCompare(b.repo) || Number(b.isMain) - Number(a.isMain) || b.lastCommit - a.lastCommit)
    const note = `${live.length} sessions, ${repos.size} repositories`
    // No log line for a pass: each one lands in this session's transcript, and every few minutes they piled up.
    await update($, work, () => ({ rows, checkedAt: Date.now(), note, progress: undefined, prs: lonePrs }))
    // The pane is drawn; now the closed sessions' transcripts, and their names onto the rows as they come.
    void searchAfter($, searches)
  } catch (err) {
    $.ui.log(`${String(err)}`)
    await update($, work, w => ({ ...w, checkedAt: Date.now(), error: String(err), progress: undefined }))
  }
}

// The other machine: every ten seconds while the pane shows it, else every thirty for the count on the switch. One
// look at a time; a slow answer is not asked again meanwhile.
let looking = false
let beats = 0

async function beatRemote($: EngineInterface) {
  beats += 1
  if (beats % 3 === 0 || (await read($, view)) === far?.name) await lookRemote($)
}

async function lookRemote($: EngineInterface) {
  if (looking || !far) return
  looking = true
  try {
    const now = await readRemote($, far, await read($, remote))
    await update($, remote, () => now)
  } finally {
    looking = false
  }
}

// The pane's order: each session with the worktrees it works on, asking ones first, then working, then idle; a fork
// under the session it came from; at the end the worktrees nobody is on. A session open in several places is one.
type Group = { seat: Seat; trees: Worktree[]; forks: Group[] }
function grouped(rows: Worktree[]): { sessions: Group[]; alone: Worktree[] } {
  const seats = new Map<string, Seat>()
  for (const s of rows.flatMap(w => w.seats)) {
    const had = seats.get(s.id)
    seats.set(s.id, had ? { ...had, busy: had.busy || s.busy, asks: had.asks ?? s.asks } : s)
  }
  const all: Group[] = [...seats.values()].map(seat => ({ seat, trees: rows.filter(w => w.seats.some(s => s.id === seat.id)), forks: [] }))
  const byId = new Map(all.map(g => [g.seat.id, g]))
  const top: Group[] = []
  for (const g of all) {
    const parent = g.seat.parent ? byId.get(g.seat.parent) : undefined
    if (parent && parent !== g) parent.forks.push({ ...g, trees: g.trees.filter(w => !parent.trees.includes(w)) })
    else top.push(g)
  }
  const rank = (g: Group) => (g.seat.asks ? 0 : g.seat.busy ? 1 : 2)
  const newest = (g: Group) => Math.max(0, ...g.trees.map(w => w.lastCommit))
  top.sort((a, b) => rank(a) - rank(b) || newest(b) - newest(a))
  // Closed sessions come after the open ones, the latest first, each with the worktrees it worked on most.
  const closed = new Map<string, Group>()
  for (const w of rows.filter(w => w.seats.length === 0 && w.last)) {
    const last = w.last as NonNullable<Worktree['last']>
    const g = closed.get(last.id) ?? { seat: { id: last.id, name: last.name, busy: false, agents: [], closed: last.at }, trees: [], forks: [] }
    g.trees.push(w)
    closed.set(last.id, g)
  }
  const ended = [...closed.values()].sort((a, b) => (b.seat.closed ?? 0) - (a.seat.closed ?? 0))
  return { sessions: [...top, ...ended], alone: rows.filter(w => w.seats.length === 0 && !w.last).sort((a, b) => b.lastCommit - a.lastCommit) }
}

// The pane's groups, in this order, each under its own heading rather than all together in one list. The index is what `statusOf` gives a session.
const STATUSES = [
  ['Asks you', 'warning'],
  ['Working', 'success'],
  ['Idle', IDLE],
  ['Closed', 'inactive'],
] as const
// The bar at the top and its key: the four groups of sessions, then the worktrees no session is on.
const GROUPS = [...STATUSES, ['No session', 'inactive']] as const

// One bar, a share of the width per group; a group that has any keeps at least one cell.
function barCells(counts: number[], width: number) {
  const total = counts.reduce((a, b) => a + b, 0)
  return counts.map(n => (n && total ? Math.max(1, Math.round((n / total) * width)) : 0))
}

const statusOf = (s: Seat) => (s.closed !== undefined ? 3 : s.asks ? 0 : s.busy ? 1 : 2)

// The passes and beats run only in a session that asked for a pane: with many sessions open, each one would check every ten seconds otherwise.
let begun = false
function begin($: EngineInterface) {
  if (begun) return
  begun = true
  $.clock.every(300_000, () => scan($))
  $.clock.every(10_000, () => pulse($).catch(err => $.ui.log(`${String(err)}`)))
  if (far) {
    void lookRemote($)
    $.clock.every(10_000, () => beatRemote($).catch(err => $.ui.log(`${String(err)}`)))
  }
}

export const register: Register = (on, options) => {
  far = farOf(options)
  begun = false
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'open-work', description: 'Show worktrees with uncommitted or unmerged work' })
    await $.command.register({ name: 'factory', description: 'Show the factory board: ideas, plans, build, review, waiting for you, done' })

    return next(e)
  })

  on('command.run', { command: 'factory' }, async $ => {
    await $.ui.open({ id: FACTORY, title: 'Factory', focus: true })
    begin($)
    void scan($)
    const all = await read($, boards)

    return { text: all.length ? `Factory: ${all.map(b => b.repo).join(', ')}.` : 'Factory: no repository with a Shiipdeck deck or GitHub issues yet, or the first check still runs.' }
  })

  on('command.run', { command: 'open-work' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Open work', focus: true })
    begin($)
    // A command has ten seconds to answer, a pass takes minutes: start one and say where things stand.
    void scan($)
    const { rows, note, error, checkedAt, progress } = await read($, work)
    const placed = (await $.ui.panes()).find(p => p.id === PANE)

    return {
      text: checkedAt
        ? `Open work: ${rows.length} worktrees not committed or not merged (${error ?? note}). Pane: ${placed ? `placed ${placed.isPlaced}, shown ${placed.isShown}, focused ${placed.isFocused}` : 'not open'}.`
        : `Open work: first check still running (${progress ?? 'starting'}); pane ${placed?.isPlaced ? 'shown' : 'not shown'}.`,
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    const dot = blinker(els)
    const { rows: here, checkedAt: checkedHere, error, note, progress, prs = [] } = await read($, work)
    const there = await read($, remote)
    const name = far?.name ?? ''
    const onFar = far !== undefined && (await read($, view)) === name
    const rows = onFar ? there.rows : here
    const checkedAt = onFar ? there.at : checkedHere
    const stale = there.error !== undefined
    // The switch: each machine with how many sessions are open there.
    const open = (all: Worktree[]) => new Set(all.flatMap(w => w.sessionIds)).size
    const choice = (name: string, n: number, chosen: boolean, note?: string) => (
      <Button key={`place:${name}`} plain onPress={() => void update($, view, () => name)}>
        <Text>
          <Text color={chosen ? 'claude' : undefined} bold={chosen} dimColor={!chosen}>{chosen ? '◉' : '○'} {name}</Text>
          <Text dimColor> {n} {n === 1 ? 'session' : 'sessions'}{note ?? ''}   </Text>
        </Text>
      </Button>
    )
    // The worktrees whose „remove“ was pressed once: the next press removes.
    const armed = new Set((await read($, opened)).filter(k => k.startsWith('remove:')).map(k => k.slice('remove:'.length)))
    const repos = [...new Set(rows.map(w => w.repo))]
    const self = await $.session.id()
    const width = Math.min(28, Math.max(12, ...rows.map(w => label(w).length)))
    const left = rows.filter(w => w.sessions.length === 0 && w.changed > 0).length
    const head = `  ${'session'.padEnd(NAME)}${'now'.padEnd(RUN)}${'cpu'.padStart(CPU - 2).padEnd(CPU)}${'worktree'.padEnd(width)}  changed  new  commits  age  next`
    // The pane's width, for the rules between its parts.
    const cols = Math.max(40, Math.min(160, ('props' in e && (e.props as { bodyColumns?: number }).bodyColumns) || 100))
    const rule = (title: string, lead = 2) => `${'─'.repeat(lead)} ${title} ${'─'.repeat(Math.max(2, cols - title.length - lead - 3))}`
    // Every session and lone worktree by its status, for the bar at the top.
    const counts = [0, 0, 0, 0, 0]
    for (const repo of repos) {
      const { sessions, alone } = grouped(rows.filter(w => w.repo === repo))
      for (const g of sessions) counts[statusOf(g.seat)] = (counts[statusOf(g.seat)] ?? 0) + 1
      counts[4] = (counts[4] ?? 0) + alone.length
    }

    return (
      <Box flexDirection="column">
        {far && (
          <Box flexDirection="row" marginBottom={1}>
            {choice(HERE, open(here), !onFar)}
            {choice(name, open(there.rows), onFar, there.at === 0 ? (there.error ? ', no answer' : ', asking…') : stale ? ', no answer' : '')}
          </Box>
        )}
        {onFar && stale && (
          <Text color="error" wrap="truncate-end">
            {there.at > 0 ? `${name} gives no answer: as it was at ${clock(there.at)}. (${there.error})` : `${name} gives no answer. (${there.error})`}
          </Text>
        )}
        {onFar && there.at === 0 && !stale && <Text dimColor>Asking {name}…</Text>}
        {!onFar && checkedAt === 0 && <Text dimColor>First check, takes a few minutes… {progress}</Text>}
        {onFar && checkedAt > 0 && rows.length === 0 && <Text dimColor>No Claude session open on {name}.</Text>}
        {!onFar && checkedAt > 0 && rows.length === 0 && <Text color="success">✓ Everything committed and merged.</Text>}
        {checkedAt > 0 && rows.length > 0 && (
          <Box flexDirection="column">
            <Text>
              <Text bold>{rows.length} open</Text>
              {left > 0 && <Text color="error"> · {left} left with uncommitted changes</Text>}
              <Text dimColor>{onFar ? ' · press a row: copies the command that resumes its session there' : ' · press a worktree: its session or this one looks into it'}</Text>
            </Text>
            <Text>
              {barCells(counts, Math.min(40, cols - 2)).map((n, k) =>
                n ? (
                  <Text key={`bar:${k}`} color={GROUPS[k]?.[1]} dimColor={k === 4}>
                    {'█'.repeat(n)}
                  </Text>
                ) : null,
              )}
            </Text>
            <Text>
              {GROUPS.map(([name, color], k) =>
                counts[k] ? (
                  <Text key={`count:${name}`}>
                    <Text color={color}>■</Text>
                    <Text dimColor> {name} {counts[k]}   </Text>
                  </Text>
                ) : null,
              )}
            </Text>
          </Box>
        )}
        {repos.map(repo => {
          const { sessions, alone } = grouped(rows.filter(w => w.repo === repo))
          // A worktree two sessions share stands in full under the first; the next names that one.
          const drawn = new Map<string, string>()
          // One worktree's line: its name, git's numbers, what is left, „remove“ where git proves it in main. `again`:
          // the session of a later row on a worktree that stood already (two sessions in one folder): the same numbers,
          // dim, no buttons.
          const tree = (w: Worktree, lead: RenderChildren, guessed: boolean, again?: string) => {
            const next = verdict(w)
            return (
              <Box flexDirection="row">
                {lead}
                <Box flexShrink={1} minWidth={0} height={1} overflow="hidden">
                <Button key={again ? `again:${w.path}:${again}` : w.path} plain onPress={() => void press($, w).catch(err => $.ui.log(`${String(err)}`))}>
                  <Text bold={again === undefined && w.seats.length > 0} dimColor={again !== undefined || (w.seats.length === 0 && w.changed === 0)}>{fit(label(w), width)}</Text>
                  <Text color={again ? undefined : 'warning'} dimColor={again !== undefined}>{count(w.changed, 9)}</Text>
                  <Text dimColor>{count(w.added, 5)}</Text>
                  <Text color={again ? undefined : w.landed ? 'inactive' : 'suggestion'} dimColor={again !== undefined}>{w.landed ? '✓'.padStart(9) : count(w.unmerged, 9)}</Text>
                  <Text dimColor>{age(w.lastCommit).padStart(5)}</Text>
                  <Text color={again ? undefined : next.color} dimColor={again !== undefined} wrap="truncate-end">  {next.text}</Text>
                  {guessed && <Text dimColor> (named in its chat)</Text>}
                </Button>
                </Box>
                {!again && w.pr?.url && (
                  <Box flexShrink={0}>
                    <Button key={`pr:${w.path}`} plain onPress={() => void $.process.run(['open', w.pr?.url ?? '']).catch(err => $.ui.log(String(err)))}>
                      <Text color="suggestion">  ↗ PR #{w.pr.number}</Text>
                    </Button>
                  </Box>
                )}
                {!again && canGo(w) && (
                  <Box flexShrink={0}>
                    <Button key={`remove:${w.path}`} plain onPress={() => void remove($, w).catch(err => $.ui.log(`${String(err)}`))}>
                      <Text color={armed.has(w.path) ? 'error' : 'suggestion'}>  {armed.has(w.path) ? '✕ press again to remove' : '✕ remove'}{w.junk ? ` with ${w.junk.join(', ')}` : ''}</Text>
                    </Button>
                  </Box>
                )}
              </Box>
            )
          }
          // A table: one line per session and worktree, the session's cells left of the worktree's; an idle session
          // stays on one line. A session with more worktrees leaves its cells empty on the next lines. Only sessions that ask or work get lines under them: their command, tests, agents.
          const blank = <Text>{' '.repeat(2 + NAME + RUN + CPU)}</Text>
          const lead = (g: Group, fork: boolean) => {
            const s = g.seat
            const color = s.closed !== undefined ? 'inactive' : s.asks ? 'warning' : s.busy ? 'success' : IDLE
            const extra = `${s.id === self ? ' (this)' : ''}${s.twice ? ` ×${s.twice.split(' + ').length}` : ''}`
            const name = `${fork ? '↳ ' : ''}${s.name || 'unnamed session'}`
            return (
              <Box flexDirection="row" flexShrink={0}>
                {s.closed !== undefined ? (
                  <Text color="inactive">○</Text>
                ) : (
                  dot({ key: `seat:${s.id}`, busy: s.busy, asks: s.asks !== undefined }, color, '●')
                )}
                <Text> </Text>
                <Text bold={s.closed === undefined}>{cut(name, NAME - extra.length)}</Text>
                <Text dimColor>{extra}</Text>
                {runCell(s, !s.busy && !s.asks)}
                {cpuCell(s)}
              </Box>
            )
          }
          // The run column: a command running a minute or longer, else the last test run.
          const runCell = (s: Seat, compact: boolean) => {
            const t = s.tests && Date.now() - s.tests.at < TESTS_SHOWN ? s.tests : undefined
            const c = s.command && s.command.seconds >= 60 ? s.command : undefined
            // With nothing running: since when a closed or long-idle session is silent.
            const silent = s.closed !== undefined ? `${age(s.closed / 1000)} ago` : !s.busy && !s.asks && s.since && Date.now() - s.since > DAY ? `idle ${age(s.since / 1000)}` : ''
            const text = c ? `▸ ${age(Date.now() / 1000 - c.seconds)}` : t ? (t.result ? (t.failed ? '✗ tests' : '✓ tests') : `${t.percent}%`) : silent
            const color = c ? (s.busy ? 'success' : undefined) : t?.failed ? 'error' : t?.result ? 'success' : t ? 'suggestion' : undefined
            return <Text color={compact && c ? undefined : color} dimColor={(compact && c !== undefined) || (!c && !t)}>{text.padEnd(RUN)}</Text>
          }
          // The cpu column: how much of the machine the session and all under it use now; blank when closed.
          const cpuCell = (s: Seat) => {
            const n = s.closed === undefined ? s.cpu : undefined
            const color = n === undefined || n < 20 ? undefined : n >= 300 ? 'error' : n >= 100 ? 'warning' : 'success'
            return <Text color={color} dimColor={n === undefined || n < 20}>{(n === undefined ? '' : `${n}%`).padStart(CPU - 2).padEnd(CPU)}</Text>
          }
          const indent = ' '.repeat(4)
          const session = (g: Group, fork = false): RenderChildren => {
            const s = g.seat
            const open = s.closed === undefined && (s.busy || s.asks !== undefined)
            const lines: RenderChildren[] = []
            const trees = g.trees.length ? g.trees : [undefined]
            trees.forEach((w, k) => {
              const left = k === 0 ? lead(g, fork) : blank
              if (!w) return lines.push(<Box flexDirection="row">{left}</Box>)
              const first = drawn.get(w.path)
              lines.push(tree(w, left, w.guessed?.includes(s.id) === true, first !== undefined ? s.id : undefined))
              drawn.set(w.path, first ?? (s.name || 'another session'))
            })
            if (open) {
              if (s.asks)
                lines.push(
                  <Text wrap="truncate-end">
                    {indent}
                    <Text color="warning">? {asksText(s)}</Text>
                  </Text>,
                )
              for (const a of s.agents)
                lines.push(
                  <Text wrap="truncate-end">
                    {indent}
                    {/* A subagent the session started: a robot at its start. */}
                    <Text>🤖 </Text>
                    <Text dimColor>{a.type}{a.what ? `: ${a.what}` : ''}</Text>
                  </Text>,
                )
              if (s.command && s.command.seconds >= 60)
                lines.push(
                  <Text wrap="truncate-end">
                    {indent}
                    <Text color="success">▸ {s.command.what}</Text>
                    <Text dimColor> · running {age(Date.now() / 1000 - s.command.seconds)}</Text>
                  </Text>,
                )
              const t = s.tests && Date.now() - s.tests.at < TESTS_SHOWN ? s.tests : undefined
              if (t)
                lines.push(
                  <Text wrap="truncate-end">
                    {indent}
                    <Text color={t.failed ? 'error' : t.result ? 'success' : 'suggestion'}>
                      {t.result ? `tests ${t.failed ? '✗' : '✓'} ${t.result.replace(/, \d+ warnings?/, '')}` : `tests ${bar(t.percent ?? 0)} ${t.percent}%`}
                    </Text>
                    <Text dimColor> · {t.result ? 'done' : 'seen'} {age(t.at / 1000)} ago</Text>
                  </Text>,
                )
            }
            return (
              <Box flexDirection="column">
                {lines}
                {g.forks.map(f => session(f, true))}
              </Box>
            )
          }
          return (
            <Box flexDirection="column" marginTop={1}>
              <Text color="claude" bold wrap="truncate-end">
                {'━━ '}{repo}{' '}{'━'.repeat(Math.max(2, cols - repo.length - 4))}
              </Text>
              <Text dimColor wrap="truncate-end">{head}</Text>
              {STATUSES.map(([name, color], k) => {
                const these = sessions.filter(g => statusOf(g.seat) === k)
                return (
                  these.length > 0 && (
                    <Box key={`status:${repo}:${name}`} flexDirection="column" marginTop={1}>
                      <Text color={color} wrap="truncate-end">
                        {rule(`${name} (${these.length})`)}
                      </Text>
                      {these.map(g => session(g))}
                    </Box>
                  )
                )
              })}
              {alone.length > 0 && (
                <Box marginTop={1}>
                  <Text dimColor wrap="truncate-end">
                    {rule(`No session (${alone.length})`)}
                  </Text>
                </Box>
              )}
              {alone.map(w =>
                tree(
                  w,
                  <Box flexDirection="row" flexShrink={0}>
                    {dot({ key: w.path, busy: false, asks: false }, w.changed > 0 ? 'error' : 'inactive', w.changed > 0 ? '◆' : '○')}
                    <Text dimColor>{' '.repeat(1 + NAME + RUN + CPU)}</Text>
                  </Box>,
                  false,
                ),
              )}
              {!onFar && prs.some(p => p.repo === repo) && (
                <Box marginTop={1}>
                  <Text color="suggestion" wrap="truncate-end">
                    {rule(`Pull requests without a worktree here (${prs.filter(p => p.repo === repo).length})`)}
                  </Text>
                </Box>
              )}
              {prs
                
                .filter(() => !onFar)
                .filter(p => p.repo === repo)
                .map(p => (
                  <Button key={`lonepr:${p.repo}:${p.number}`} plain onPress={() => void $.process.run(['open', p.url]).catch(err => $.ui.log(String(err)))}>
                    <Text wrap="truncate-end">
                      {' '.repeat(LEAD - 2)}
                      <Text color="suggestion">↗ #{p.number}</Text>
                      {p.draft && <Text dimColor> draft</Text>} {p.title.length > 64 ? `${p.title.slice(0, 63)}…` : p.title}
                    </Text>
                  </Button>
                ))}
            </Box>
          )
        })}
        {checkedAt > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor wrap="truncate-end">{'┄'.repeat(cols)}</Text>
            <Text dimColor>
              <Text color="success">●</Text> blinking: working now  <Text color={IDLE}>●</Text> idle  <Text color="warning">?</Text> asks you  <Text color="inactive">○</Text> closed  <Text color="error">◆</Text> uncommitted, no session  ⌂ main checkout
            </Text>
            <Text dimColor>
              <Text color="warning">changed</Text> not committed · new: not tracked by git · <Text color="suggestion">commits</Text> not in main · ✓ already in main
            </Text>
            <Text dimColor>
              now: <Text color="success">▸ 7m</Text> a command running (dim: left running in the background) · tests ✓ ✗ or % · idle 3d: silent since
            </Text>
            <Text dimColor>
              cpu: the session and everything it started, now; 100% is one core · <Text color="warning">100%+</Text> <Text color="error">300%+</Text>
            </Text>
            <Text dimColor>
              {onFar ? `${name}: read over SSH every 10 s · last answer ${clock(checkedAt)}` : `${progress ? `checking: ${progress}` : note} · checked ${clock(checkedAt)}`} · /open-work
            </Text>
          </Box>
        )}
        {!onFar && error && <Text color="error">{error}</Text>}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: FACTORY }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    const dot = blinker(els)
    const all = await read($, boards)
    const { rows, checkedAt } = await read($, work)
    const open = new Set(await read($, opened))
    const checked = await read($, checks)
    const toggle = (key: string) => () =>
      void update($, opened, keys => (keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]))
    const MAX = 6

    // A task under an opened card: numbered, its words wrapping under their own indent, its state when it is not
    // just open, and beneath it the handover it came from, without the path and the „_handover.md“ every one has.
    const task = (t: Task, i: number) => (
      <Box flexDirection="row" marginLeft={6} marginBottom={1}>
        <Box width={4} flexShrink={0}>
          <Text dimColor>{`${i + 1}.`}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Text wrap="wrap">
            {t.text}
            {t.state !== 'open' && <Text color="warning"> ({t.state})</Text>}
          </Text>
          {t.source && <Text color="inactive" wrap="truncate-end">{base(t.source).replace(/(_handover)?\.md$/, '').replace(/_/g, ' ')}</Text>}
        </Box>
      </Box>
    )

    // A lane: its name and count, then one line per card; a press on „more“ shows the rest.
    // `more` counts what a lane holds beyond its cards: the issues and handover items folded into one row.
    const lane = (key: string, name: string, color: string, cards: JSX.Element[], hint?: JSX.Element, more = 0) => (
      <Box flexDirection="column" marginTop={1}>
        <Text>
          <Text bold color={color}>{name.padEnd(10)}</Text>
          <Text dimColor>{cards.length + more}</Text>
        </Text>
        {hint}
        {cards.length + more === 0 && <Text dimColor>  —</Text>}
        {open.has(key) ? cards : cards.slice(0, MAX)}
        {cards.length > MAX && (
          <Button key={key} plain onPress={toggle(key)}>
            <Text dimColor>  {open.has(key) ? '▴ fewer' : `… ${cards.length - MAX} more`}</Text>
          </Button>
        )}
      </Box>
    )

    // A card opens on a press: a deck's card its tasks and the way to it in Shiipdeck's window, an issue its text
    // and the way to its page in the tool.
    const card = (b: Board, c: Card, mark: string, color: string) => {
      const key = `card:${b.repo}:${c.slide ?? (c.issue ? `#${c.issue}` : c.title)}`
      const isOpen = open.has(key)
      const opens = Boolean(c.tasks?.length || c.url)
      const text = (c.body ?? '').trim().split('\n').filter(l => l.trim()).slice(0, 8)
      const line = (
        <Text wrap="truncate-end">
          <Text color={color}>  {opens ? (isOpen ? '▾' : '▸') : mark} </Text>
          {c.title.length > 64 ? `${c.title.slice(0, 63)}…` : c.title}
          {c.meta && <Text dimColor>  {c.meta}</Text>}
          {c.when ? <Text dimColor>  {age(c.when)}</Text> : null}
        </Text>
      )
      if (!opens && !c.slide) return line
      return (
        <Box flexDirection="column">
          <Button key={key} plain onPress={toggle(key)}>
            {line}
          </Button>
          {isOpen && c.tasks?.map(task)}
          {isOpen && c.url && (
            <Box flexDirection="column" marginLeft={6} marginBottom={1}>
              {text.length === 0 && <Text dimColor>no text</Text>}
              {text.map(l => (
                <Text dimColor wrap="wrap">{l.trim()}</Text>
              ))}
              <Button key={`${key}:open`} plain onPress={() => void $.process.run(['open', c.url ?? '']).catch(err => $.ui.log(`${String(err)}`))}>
                <Text color="suggestion">↗ open in {c.from ?? 'its tool'}</Text>
              </Button>
            </Box>
          )}
          {isOpen && c.slide && (
            <Box marginLeft={6} marginBottom={1}>
              <Button key={`${key}:shiipdeck`} plain onPress={() => void $.process.run(['shiipdeck', 'open', b.path, c.slide ?? '']).catch(err => $.ui.log(`${String(err)}`))}>
                <Text color="suggestion">↗ open in Shiipdeck</Text>
              </Button>
            </Box>
          )}
        </Box>
      )
    }
    // A worktree opens on a press: its last commit, its quick check, and two ways on: check its types, or ask about it
    // (its session when one works on it, else this one).
    const tree = (w: Worktree, color: string, mark: string, text: string) => {
      const key = `${FACTORY}:${w.path}`
      const c = checked[w.path]
      const chip = c && { running: ['…', 'inactive'], pass: ['✓ types', 'success'], fail: ['✗ types', 'error'], none: ['– types', 'inactive'] }[c.state]
      const fail = (err: unknown) => $.ui.log(`${String(err)}`)
      return (
        <Box flexDirection="column">
          <Box flexDirection="row">
            <Text>  </Text>
            {dot({ key: w.path, busy: w.busy, asks: asking(w) !== undefined }, color, mark)}
            <Button key={key} plain onPress={toggle(key)}>
              <Text wrap="truncate-end">
                {' '}
                {label(w)}
                <Text dimColor>  {text}</Text>
                {chip && <Text color={chip[1]}>  {chip[0]}</Text>}
              </Text>
            </Button>
          </Box>
          {open.has(key) && (
            <Box flexDirection="column" marginLeft={6} marginBottom={1}>
              {w.subject && <Text dimColor wrap="truncate-end">last commit: {w.subject} · {age(w.lastCommit)}</Text>}
              {c && <Text color={chip?.[1]} wrap="wrap">{c.text}</Text>}
              <Box flexDirection="row" gap={3}>
                <Button key={`${key}:check`} plain onPress={() => void check($, w).catch(fail)}>
                  <Text color="suggestion">▶ {c ? 'check types again' : 'check types'}</Text>
                </Button>
                <Button key={`${key}:ask`} plain onPress={() => void press($, w).catch(fail)}>
                  <Text color="suggestion">? ask {w.sessions[0] && !w.isMain ? w.sessions[0] : 'this chat'}</Text>
                </Button>
              </Box>
            </Box>
          )}
        </Box>
      )
    }

    if (all.length === 0) return <Text dimColor>No repository with a Shiipdeck deck or GitHub issues found yet.</Text>

    return (
      <Box flexDirection="column">
        {all.map(b => {
          const mine = rows.filter(w => w.repo === b.repo && !w.isMain)
          const build = mine.filter(w => w.sessions.length > 0).sort((x, y) => y.lastCommit - x.lastCommit)
          const waiting = mine
            .filter(w => w.sessions.length === 0 && (w.changed > 0 || (w.unmerged > 0 && !w.landed && !w.inside)))
            .sort((x, y) => y.lastCommit - x.lastCommit)
          const gone = mine.filter(w => w.sessions.length === 0 && w.changed === 0 && (w.landed || w.inside || w.unmerged === 0)).length
          return (
            <Box flexDirection="column" marginBottom={1}>
              <Text>
                <Text bold color="claude">{b.repo}</Text>
                <Text dimColor>{`  ${b.sources.map(s => (s === 'Shiipdeck' ? `deck from ${new Date(b.deckAt).toLocaleDateString()}` : s)).join(' · ')} · press a card to open it`}</Text>
              </Text>
              {lane(`lane:${b.repo}:ideas`, 'Ideas', 'inactive', b.ideas.filter(c => !c.from).map(c => card(b, c, '·', 'inactive')),
                <Box flexDirection="column">
                  {b.loose.length > 0 && (
                    <Button key={`loose:${b.repo}`} plain onPress={toggle(`loose:${b.repo}`)}>
                      <Text dimColor>
                        {'  '}{open.has(`loose:${b.repo}`) ? '▾' : '▸'} {b.wishes} wishes, {b.handoverTasks} tasks from handovers on no card yet
                      </Text>
                    </Button>
                  )}
                  {open.has(`loose:${b.repo}`) && b.loose.map(task)}
                  {/* A tool's issues fold into one row, so the deck's own ideas stay in sight. */}
                  {[...new Set(b.ideas.flatMap(c => (c.from ? [c.from] : [])))].map(from => {
                    const key = `tool:${b.repo}:${from}`
                    const mine = b.ideas.filter(c => c.from === from)
                    const bugs = mine.filter(c => /\bbug\b/.test(c.meta)).length
                    return (
                      <Box flexDirection="column">
                        <Button key={key} plain onPress={toggle(key)}>
                          <Text dimColor>
                            {'  '}{open.has(key) ? '▾' : '▸'} {mine.length} {from} issues{bugs ? ` · ${bugs} bugs` : ''}
                          </Text>
                        </Button>
                        {open.has(key) && <Box flexDirection="column" marginLeft={2}>{mine.map(c => card(b, c, '·', 'inactive'))}</Box>}
                      </Box>
                    )
                  })}
                </Box>,
                b.ideas.filter(c => c.from).length)}
              {lane(`lane:${b.repo}:planned`, 'Planned', 'suggestion', b.planned.map(c => card(b, c, '▸', 'suggestion')))}
              {lane(`lane:${b.repo}:build`, 'Build', 'success', build.map(w => tree(w, 'success', '●', `${asking(w) ? asksText(asking(w) as Seat) : who(w)}${w.unmerged ? ` · ${w.unmerged} commits` : ''}`)),
                checkedAt ? undefined : <Text dimColor>  first check of the worktrees still runs</Text>)}
              {lane(`lane:${b.repo}:review`, 'Review', 'permission', b.review.map(c => card(b, c, '◎', 'permission')))}
              {lane(`lane:${b.repo}:you`, 'Needs you', 'error', waiting.map(w => tree(w, w.changed > 0 || w.conflicts ? 'error' : 'warning', w.changed > 0 ? '◆' : '◇', question(w))))}
              {lane(`lane:${b.repo}:done`, 'Done', 'success', b.done.map(c => card(b, c, '✓', 'success')),
                <Text dimColor>  last 7 days{gone ? ` · ${gone} worktree${gone === 1 ? '' : 's'} can go, the work is in main or a newer branch` : ''}</Text>)}
            </Box>
          )
        })}
      </Box>
    )
  })
}
