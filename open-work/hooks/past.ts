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
const seen = atom({ plugin: 'open-work', key: 'transcripts' } as const, {} as Record<string, Transcript>)

// The repository's transcripts of the last 60 days, each with when it was last written.
const LIST = `
home="$1"; prefix="$2"
find "$home/.claude/projects" -maxdepth 2 -path "*/$prefix*" -name '*.jsonl' -mtime -60 -exec stat -f '%m	%N' {} + 2>/dev/null
`

// For the transcripts given after „--“: how often each folder is named, and the title the person sees.
const COUNT = `
pats=""
while [ "$1" != "--" ]; do pats="$pats$1
"; shift; done
shift
for f in "$@"; do
  t=$(grep -o '"customTitle":"[^"]*"' "$f" | tail -1 | cut -d'"' -f4)
  [ -z "$t" ] && t=$(grep -o '"aiTitle":"[^"]*"' "$f" | tail -1 | cut -d'"' -f4)
  printf '=\\t%s\\t%s\\n' "$f" "$t"
  printf '%s' "$pats" | grep -o -F -f - "$f" 2>/dev/null | sort | uniq -c | while read -r n p; do printf '%s\\t%s\\n' "$n" "$p"; done
done
`

// A transcript that names a folder this often worked in it; once or twice is talk about it.
const WORKED = 3

export type Past = { id: string; name: string; at: number; times: number }

type Listed = { file: string; at: number }

const idOf = (file: string) => file.split('/').pop()?.replace(/\.jsonl$/, '') ?? ''

async function listed($: EngineInterface, home: string, repo: string): Promise<Listed[]> {
  const out = await $.process.run(['sh', '-c', LIST, 'list', home, folderName(repo)], { timeoutMs: 120_000 })
  return out.stdout
    .split('\n')
    .map(line => line.split('\t'))
    .filter((p): p is [string, string] => p.length === 2 && Boolean(p[1]))
    .map(([at, file]) => ({ file, at: Number(at) * 1000 }))
}

// Searches what is not kept yet: transcripts written since their last search for all folders, the others only for
// the folders they were not searched for. Batches of the same folders, 40 transcripts each; each batch is kept at once.
export async function searchTranscripts($: EngineInterface, home: string, repo: string, paths: string[], open: Set<string>) {
  if (!home || paths.length === 0) return
  const files = (await listed($, home, repo)).filter(f => !open.has(idOf(f.file)))
  const kept = await read($, seen)
  const todo = new Map<string, Listed[]>()
  for (const f of files) {
    const k = kept[f.file]
    const had = k && k.at === f.at ? new Set(k.folders.split('\n')) : new Set<string>()
    const missing = paths.filter(p => !had.has(p)).sort().join('\n')
    if (missing) todo.set(missing, [...(todo.get(missing) ?? []), f])
  }
  for (const [missing, group] of todo)
    for (let i = 0; i < group.length; i += 40) {
      const batch = group.slice(i, i + 40)
      const out = await $.process.run(['sh', '-c', COUNT, 'count', ...missing.split('\n'), '--', ...batch.map(f => f.file)], { timeoutMs: 600_000 })
      const fresh: Record<string, Transcript> = {}
      let at = ''
      const now = await read($, seen)
      for (const line of out.stdout.split('\n')) {
        const [a = '', b = '', c = ''] = line.split('\t')
        if (a === '=') {
          at = b
          const f = batch.find(x => x.file === at)
          const prior = now[at]
          const old = prior && prior.at === f?.at ? prior : undefined
          const folders = [...new Set([...(old?.folders.split('\n') ?? []), ...missing.split('\n')])].filter(Boolean).sort().join('\n')
          fresh[at] = { at: f?.at ?? 0, folders, title: c || old?.title || '', hits: { ...(old?.hits ?? {}) } }
        } else if (at && b && Number(a) > 0) (fresh[at] as Transcript).hits[b] = Number(a)
      }
      await update($, seen, all => ({ ...all, ...fresh }))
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
