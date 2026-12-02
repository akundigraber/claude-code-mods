import type { EngineInterface, PluginOptions } from 'claude-code'

import type { Remote, Seat, Worktree } from '../types'
import { STAT } from './git'
import { cpuIn, describedIn, runningIn, seatFrom, type SessionFile } from './live'

// The Claude Code sessions of another machine, a server reached over SSH, beside this machine's. Which one the
// options say: `remoteHost` (user@host, or a name from ~/.ssh/config), its key, the name on the switch, and whether
// its sessions run as root (`remoteSudo`: the reading runs under `sudo -n`, which fails at once where it wants a
// password). No host: no switch, nothing asked.
export type Far = { name: string; host: string; key: string; sudo: boolean }

export function farOf(o: PluginOptions): Far | undefined {
  const host = typeof o.remoteHost === 'string' ? o.remoteHost.trim() : ''
  if (!host) return undefined
  const name = typeof o.remoteName === 'string' && o.remoteName.trim() ? o.remoteName.trim() : (host.split('@').pop() ?? host)
  return { name, host, key: typeof o.remoteKey === 'string' ? o.remoteKey.trim() : '', sudo: o.remoteSudo === true }
}

// One connection kept open for a minute after its last use, so a beat every ten seconds costs no new handshake.
// BatchMode: a key that wants a password fails at once instead of waiting for an answer nobody can give here.
const SSH = (far: Far, home: string) => [
  'ssh', ...(far.key ? ['-i', far.key.replace(/^~/, home), '-o', 'IdentitiesOnly=yes'] : []), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
  '-o', 'ControlMaster=auto', '-o', 'ControlPath=/tmp/open-work-ssh-%C', '-o', 'ControlPersist=60',
]

const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

// Read only, in one go: the processes, then for each open session its file, its transcript's end, and git's numbers
// for the worktree it works in. A session file whose pid now belongs to another process (Linux hands numbers out
// again) is left out: its `procStart` is the start time /proc gives that pid (field 22, in clock ticks).
// %cpu from ps is a process's average over its whole life on Linux; top's second frame is the share now.
export const GATHER = `
STAT=${quoted(STAT)}
H="$HOME"
echo "@@ow home $H"
# A transcript's end, read once into a file and searched there.
end=$(mktemp) || exit 1
trap 'rm -f "$end"' EXIT
echo "@@ow top"
top -b -n 2 -d 0.5 -w 512 2>/dev/null | awk '/^top -/{n++} n==2 && $1 ~ /^[0-9]+$/ {print $1, $9}'
echo "@@ow ps"
ps -eo pid=,ppid= 2>/dev/null
echo "@@ow running"
ps -eo ppid=,etime=,args= 2>/dev/null | grep -F "$H/.claude/shell-snapshots/" | cut -c1-2000
for f in "$H"/.claude/sessions/*.json; do
  [ -f "$f" ] || continue
  pid=$(basename "$f" .json)
  case "$pid" in *[!0-9]*|'') continue ;; esac
  [ -r "/proc/$pid/stat" ] || continue
  start=$(sed 's/.*) //' "/proc/$pid/stat" | cut -d' ' -f20)
  grep -q "\\"procStart\\":\\"$start\\"" "$f" || continue
  echo "@@ow session"
  cat "$f"; echo
  id=$(sed -n 's/.*"sessionId":"\\([^"]*\\)".*/\\1/p' "$f")
  cwd=$(sed -n 's/.*"cwd":"\\([^"]*\\)".*/\\1/p' "$f")
  t="$H/.claude/projects/$(printf %s "$cwd" | tr '/.' '--')/$id.jsonl"
  [ -f "$t" ] || continue
  tail -c 3000000 "$t" > "$end"
  echo "@@ow mtime $(stat -c %Y "$t")"
  echo "@@ow first $(head -c 4000 "$t" | grep -o '"sessionId":"[^"]*"' | head -n 1 | cut -d'"' -f4)"
  now=$(grep -o '"cwd":"[^"]*"' "$end" | tail -n 1 | cut -d'"' -f4)
  [ -d "$now" ] || now="$cwd"
  echo "@@ow cwd $now"
  top=$(git -C "$now" rev-parse --show-toplevel 2>/dev/null)
  if [ -n "$top" ]; then
    common=$(git -C "$top" rev-parse --path-format=absolute --git-common-dir)
    repo=\${common%/.git}
    b=main; git -C "$repo" rev-parse -q --verify refs/heads/main >/dev/null || b=master
    if git -C "$repo" rev-parse -q --verify "refs/remotes/origin/$b" >/dev/null && git -C "$repo" merge-base --is-ancestor "$b" "origin/$b"; then b="origin/$b"; fi
    echo "@@ow repo $repo"
    echo "@@ow tree $top"
    echo "@@ow stat $(sh -c "$STAT" stat "$top" "$b")"
  fi
  dir="\${t%.jsonl}/subagents"
  for m in "$dir"/*.meta.json; do
    [ -f "$m" ] || continue
    l="\${m%.meta.json}.jsonl"
    [ -f "$l" ] && [ $(( $(date +%s) - $(stat -c %Y "$l") )) -lt 600 ] && echo "@@ow agent $(tr -d '\\n' < "$m")"
  done
  echo "@@ow tail"
  grep -E '"type":"(ai-title|custom-title)"' "$end" | tail -n 2
  grep -E '"type":"(user|assistant)"' "$end" | tail -n 12
done
echo "@@ow end"
`

type Found = { d: SessionFile & { entrypoint?: string }; mtime?: number; first?: string; cwd?: string; repo?: string; tree?: string; stat?: string; agents: Seat['agents']; tail: string[] }

// The answer split into its parts: the machine's processes, and one entry per open session.
export function parse(out: string) {
  const parts = { home: '', top: [] as string[], ps: [] as string[], running: [] as string[] }
  const found: Found[] = []
  let into: string[] | undefined
  // After „@@ow session“: the next line is the session's file.
  let file = false
  for (const line of out.split('\n')) {
    const m = /^@@ow (\w+) ?(.*)$/.exec(line)
    const s = found.at(-1)
    if (!m) {
      if (file && s && line.trim())
        try {
          s.d = JSON.parse(line) as Found['d']
        } catch {
          // a session file cut while it was written; the next beat reads it
        }
      else into?.push(line)
      file = false
      continue
    }
    const [, kind = '', rest = ''] = m
    into = undefined
    if (kind === 'home') parts.home = rest
    else if (kind === 'top' || kind === 'ps' || kind === 'running') into = parts[kind]
    else if (kind === 'session') {
      found.push({ d: { cwd: '' }, agents: [], tail: [] })
      file = true
    } else if (!s) continue
    else if (kind === 'mtime') s.mtime = Number(rest) * 1000
    else if (kind === 'first') s.first = rest || undefined
    else if (kind === 'cwd') s.cwd = rest
    else if (kind === 'repo') s.repo = rest
    else if (kind === 'tree') s.tree = rest
    else if (kind === 'stat') s.stat = rest
    else if (kind === 'agent')
      try {
        const meta = JSON.parse(rest) as { agentType?: string; description?: string; finished?: boolean }
        if (!meta.finished) s.agents.push({ type: meta.agentType ?? 'agent', what: meta.description ?? '' })
      } catch {
        // a meta file being written right now
      }
    else if (kind === 'tail') into = s.tail
  }
  return { ...parts, sessions: found.filter(s => s.d.sessionId && typeof s.d.pid === 'number') }
}

const base = (path: string) => path.split('/').filter(Boolean).pop() ?? path

// The rows of the other machine: one per worktree a session there works in, as this machine's rows are built.
export function rowsOf(out: string, place: string): Worktree[] {
  const { home, top, ps, running, sessions } = parse(out)
  const share = new Map(top.map(l => l.trim().split(/\s+/)).map(([pid = '', cpu = '']) => [pid, cpu]))
  const cpu = cpuIn(ps.map(l => { const [pid = '', ppid = ''] = l.trim().split(/\s+/); return `${pid} ${ppid} ${share.get(pid) ?? 0}` }).join('\n'))
  const commands = runningIn(running.join('\n'), home)
  const rows = new Map<string, Worktree>()
  // One conversation open twice on the server counts once.
  const seen = new Map<string, Seat>()
  for (const s of sessions) {
    const text = s.tail.join('\n')
    const now = s.d.pid !== undefined ? commands.get(s.d.pid) : undefined
    const command = now ? { what: describedIn(text, now.command), seconds: now.seconds } : undefined
    const id = s.d.sessionId ?? ''
    const had = seen.get(id)
    const seat0 = seatFrom({ ...s.d, name: s.d.name || base(s.cwd ?? s.d.cwd) }, text, { mtimeMs: s.mtime, first: s.first, agents: s.agents, running: commands, cpu, command })
    const seat = had ? { ...seat0, busy: had.busy || seat0.busy, cpu: (had.cpu ?? 0) + (seat0.cpu ?? 0), twice: 'terminal + terminal' } : seat0
    seen.set(id, seat)
    const tree = s.tree ?? s.cwd ?? s.d.cwd
    const repo = s.repo ?? tree
    const [branch = '', changed, added, unmerged, when, landed, conflicts, subject = ''] = (s.stat ?? '').split('\t')
    const isMain = tree === repo
    const row = rows.get(tree) ?? {
      // A folder that is no repository (a session started in /root) is named by its path.
      repo: s.repo ? base(repo) : tree,
      path: tree,
      name: isMain ? 'main checkout' : base(tree),
      branch: branch || base(tree),
      isMain,
      changed: Number(changed) || 0,
      added: Number(added) || 0,
      unmerged: isMain ? 0 : Number(unmerged) || 0,
      landed: landed === '1',
      lastCommit: Number(when) || 0,
      sessions: [],
      sessionIds: [],
      busy: false,
      seats: [],
      subject,
      conflicts: conflicts === '1',
      place,
    }
    row.sessions = [...row.sessions.filter((_, k) => row.sessionIds[k] !== id), seat.name]
    row.sessionIds = [...row.sessionIds.filter(x => x !== id), id]
    row.seats = [...row.seats.filter(x => x.id !== id), seat]
    row.busy = row.seats.some(x => x.busy)
    rows.set(tree, row)
  }
  return [...rows.values()].sort((a, b) => a.repo.localeCompare(b.repo) || Number(b.isMain) - Number(a.isMain) || b.lastCommit - a.lastCommit)
}

// One look at the other machine. Where it does not answer, the rows it gave last stay, with the time they are from.
export async function readRemote($: EngineInterface, far: Far, before: Remote): Promise<Remote> {
  const home = (await $.env.get('HOME')) ?? ''
  const out = await $.process
    .run([...SSH(far, home), far.host, ...(far.sudo ? ['sudo', '-n', '-H'] : []), 'sh', '-s'], { stdin: GATHER, timeoutMs: 25_000 })
    .catch(err => ({ exitCode: 1, stdout: '', stderr: String(err) }))
  if (out.exitCode !== 0 || !out.stdout.includes('@@ow end')) {
    const why = out.stderr.trim().split('\n').pop() || `exit ${out.exitCode}`
    return { ...before, error: why.length > 80 ? `${why.slice(0, 79)}…` : why }
  }
  return { rows: rowsOf(out.stdout, far.name), at: Date.now() }
}

// What resumes a session of the other machine: in a terminal here, it opens the conversation there, in its folder.
export function resumeCommand(far: Far, w: Worktree, id: string) {
  const resume = `cd ${quoted(w.path)} && claude --resume ${id}`
  return `ssh -t ${far.key ? `-i ${far.key} ` : ''}${far.host} ${quoted(far.sudo ? `sudo -i sh -c ${quoted(resume)}` : resume)}`
}
