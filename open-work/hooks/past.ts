import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Transcript } from '../types'
import { folderName } from './live'

// For worktrees no open session is on: the closed session that worked there, found by the transcripts of the
// repository's sessions that name the worktree's folder, so the person knows which one to resume (a session that
// built a branch and was closed would otherwise leave its worktree without a name).
//
// A busy repository's transcripts of 60 days took 5½ minutes to search, and far longer on a loaded machine. So what
// each transcript says is kept, by its path, with the time it was written and the folders it was searched for; a
// transcript is searched again only when it was written since, and for a new worktree only for that folder. Open
// sessions' transcripts wait until they close: their names are not needed while they run. The pane never waits for
// the search: `pastSessions` answers from what is kept, `searchTranscripts` runs after the pass has drawn.
//
// 15.12.: in a repository where many sessions write all day (ai-os: 1,136 transcripts, 13 GB) every pass read each
// transcript written since in full again, and grep and the virus scanner kept the Mac busy for hours. So a
// transcript written since is read only from where the last search stopped, and a new worktree's folder is looked
// for only in transcripts written after the folder was made: an older one cannot name it.
const seen = atom({ plugin: 'open-work', key: 'transcripts' } as const, {} as Record<string, Transcript>)

// The repository's transcripts of the last 60 days, each with when it was last written and its length.
const LIST = `
home="$1"; prefix="$2"
find "$home/.claude/projects" -maxdepth 2 -path "*/$prefix*" -name '*.jsonl' -mtime -60 -exec stat -f '%m	%z	%N' {} + 2>/dev/null
`

// When each folder was made.
const MADE = `for p in "$@"; do stat -f '%B	%N' "$p" 2>/dev/null; done`

// For the transcripts given after „--“, each as its first byte to read, its length and its path: how often each
// folder is named in that part, and the title the person sees, when that part names one.
const COUNT = `
pats=""
while [ "$1" != "--" ]; do pats="$pats$1
"; shift; done
shift
while [ $# -ge 3 ]; do
  from="$1"; size="$2"; f="$3"; shift 3
  part() { tail -c +$((from + 1)) "$f" | head -c $((size - from)); }
  t=$(part | grep -o '"customTitle":"[^"]*"' | tail -1 | cut -d'"' -f4)
  [ -z "$t" ] && t=$(part | grep -o '"aiTitle":"[^"]*"' | tail -1 | cut -d'"' -f4)
  printf '=\\t%s\\t%s\\n' "$f" "$t"
  part | grep -o -F -f <(printf '%s' "$pats") 2>/dev/null | sort | uniq -c | while read -r n p; do printf '%s\\t%s\\n' "$n" "$p"; done
done
`

// A transcript that names a folder this often worked in it; once or twice is talk about it.
const WORKED = 3

export type Past = { id: string; name: string; at: number; times: number }

export type Listed = { file: string; at: number; size: number }

// One read of a transcript: from which byte, for which folders.
export type Read = { file: string; from: number; size: number; folders: string[] }

const idOf = (file: string) => file.split('/').pop()?.replace(/\.jsonl$/, '') ?? ''

// What each transcript needs: the records to keep before any reading (the folders it now counts as searched for,
// the hits that still hold), and the reads. A transcript as it was needs nothing; one written since is read from
// where the last search stopped for the folders it was searched for; one shorter than before, or never searched,
// from its start. A folder it was not searched for is read from its start, unless the transcript was last written
// before the folder was made.
export function plan(files: Listed[], kept: Record<string, Transcript>, paths: string[], made: Record<string, number>) {
  const base: Record<string, Transcript> = {}
  const reads: Read[] = []
  for (const f of files) {
    const k = kept[f.file]
    const had = k ? k.folders.split('\n').filter(Boolean) : []
    const grown = k?.size !== undefined && f.size >= k.size
    const same = k && k.at === f.at
    const missing = paths.filter(p => !had.includes(p))
    const toRead = missing.filter(p => f.at >= (made[p] ?? 0))
    if (same && missing.length === 0) {
      // Kept before lengths were: its length now is where the next search starts.
      if (k.size === undefined) base[f.file] = { ...k, size: f.size }
      continue
    }
    const hits = same || grown ? { ...(k?.hits ?? {}) } : {}
    if (!same && had.length > 0) reads.push({ file: f.file, from: grown ? (k?.size ?? 0) : 0, size: f.size, folders: had })
    if (toRead.length > 0) reads.push({ file: f.file, from: 0, size: f.size, folders: toRead })
    const folders = [...new Set([...had, ...paths])].sort().join('\n')
    base[f.file] = { at: f.at, size: f.size, folders, title: k?.title ?? '', hits }
  }
  return { base, reads }
}

async function listed($: EngineInterface, home: string, repo: string): Promise<Listed[]> {
  const out = await $.process.run(['sh', '-c', LIST, 'list', home, folderName(repo)], { timeoutMs: 120_000 })
  return out.stdout
    .split('\n')
    .map(line => line.split('\t'))
    .filter((p): p is [string, string, string] => p.length === 3 && Boolean(p[2]))
    .map(([at, size, file]) => ({ file, at: Number(at) * 1000, size: Number(size) }))
}

async function madeAt($: EngineInterface, paths: string[]) {
  const out = await $.process.run(['sh', '-c', MADE, 'made', ...paths], { timeoutMs: 30_000 })
  const made: Record<string, number> = {}
  for (const line of out.stdout.split('\n')) {
    const [at = '', path = ''] = line.split('\t')
    if (path) made[path] = Number(at) * 1000
  }
  return made
}

// Searches what is not kept yet, as `plan` says, in batches of the same folders, 40 transcripts each; each batch is
// kept at once, its hits added to those that still hold.
export async function searchTranscripts($: EngineInterface, home: string, repo: string, paths: string[], open: Set<string>) {
  if (!home || paths.length === 0) return
  const files = (await listed($, home, repo)).filter(f => !open.has(idOf(f.file)))
  const { base, reads } = plan(files, await read($, seen), paths, await madeAt($, paths))
  const waiting = new Set(reads.map(r => r.file))
  // What needs no reading is kept at once: those transcripts count as searched.
  await update($, seen, all => ({ ...all, ...Object.fromEntries(Object.entries(base).filter(([f]) => !waiting.has(f))) }))
  const todo = new Map<string, Read[]>()
  for (const r of reads) todo.set(r.folders.join('\n'), [...(todo.get(r.folders.join('\n')) ?? []), r])
  const done = new Map<string, number>()
  for (const [folders, group] of todo)
    for (let i = 0; i < group.length; i += 40) {
      const batch = group.slice(i, i + 40)
      const out = await $.process.run(['bash', '-c', COUNT, 'count', ...folders.split('\n'), '--', ...batch.flatMap(r => [String(r.from), String(r.size), r.file])], { timeoutMs: 600_000 })
      let at = ''
      for (const line of out.stdout.split('\n')) {
        const [a = '', b = '', c = ''] = line.split('\t')
        const t = base[at]
        if (a === '=') {
          at = b
          if (base[at] && c) (base[at] as Transcript).title = c
        } else if (t && b && Number(a) > 0) t.hits[b] = (t.hits[b] ?? 0) + Number(a)
      }
      // A transcript is kept once every read of it is done.
      const ready: Record<string, Transcript> = {}
      for (const r of batch) {
        done.set(r.file, (done.get(r.file) ?? 0) + 1)
        if (done.get(r.file) === reads.filter(x => x.file === r.file).length && base[r.file]) ready[r.file] = base[r.file] as Transcript
      }
      await update($, seen, all => ({ ...all, ...ready }))
    }
}

// Per folder the closed session that named it most: the one that built there, not one that only talked about it (27.11.:
// 237 against 3). The newer wins a tie. From what is kept only, so it answers at once. `lone` are the folders to name a
// session for, `open` the sessions running now, shown already.
export async function pastSessions($: EngineInterface, lone: string[], open: Set<string>) {
  const found = new Map<string, Past>()
  if (lone.length === 0) return found
  const now = await read($, seen)
  for (const [file, t] of Object.entries(now)) {
    const id = idOf(file)
    if (open.has(id)) continue
    for (const path of lone) {
      const times = t.hits[path] ?? 0
      if (times < WORKED) continue
      const one = { id, name: t.title || id.slice(0, 8), at: t.at, times }
      const had = found.get(path)
      if (!had || one.times > had.times || (one.times === had.times && one.at > had.at)) found.set(path, one)
    }
  }
  return found
}
