import type { EngineInterface } from 'claude-code'

// Git on a big repository, on a machine other sessions keep busy with builds, can take far longer than the engine's
// 30 seconds; a check that gives up then fails the whole pass (27.11., „still running after 30000ms“).
export const SLOW = { timeoutMs: 120_000 }

// One worktree: its branch, its changed files, its new files git does not know yet, the commits main lacks and when it last got one.
// `git cherry` counts by patch, so a branch merged by rebase reads as merged. A squash merge leaves the commits, so
// `landed` merges the branch into main in memory: a result equal to main's own tree means its content is in main.
export const STAT = `
wt="$1"; base="$2"
br=$(git -C "$wt" symbolic-ref -q --short HEAD || echo "(detached)")
st=$(git -C "$wt" status --porcelain 2>/dev/null)
changed=$(printf '%s' "$st" | grep -vc '^??')
added=$(printf '%s' "$st" | grep -c '^??')
ahead=$(git -C "$wt" cherry "$base" HEAD 2>/dev/null | grep -c '^+')
when=$(git -C "$wt" log -1 --format=%ct 2>/dev/null)
landed=0; conflicts=0
if [ "$ahead" -gt 0 ]; then
  merged=$(git -C "$wt" merge-tree --write-tree "$base" HEAD 2>/dev/null)
  [ $? -eq 1 ] && conflicts=1
  [ "$(printf '%s' "$merged" | head -1)" = "$(git -C "$wt" rev-parse "$base^{tree}")" ] && landed=1
fi
subject=$(git -C "$wt" log -1 --format=%s 2>/dev/null | tr '\\t' ' ')
printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$br" "$changed" "$added" "$ahead" "\${when:-0}" "$landed" "$conflicts" "$subject"
`

// The open branch that already holds a branch's work, if one does: first one that has its tip, else one a session works
// on whose tree stays the same when the branch is merged into it in memory (the work arrived there rebased).
// Last, main itself: a fix put through a queue lands in main as a new commit with the same message, often with a line
// changed on the way, so neither the patch nor the merge matches; every commit's message found in main counts.
export async function insideOf($: EngineInterface, repo: string, branch: string, others: string[], active: string[], main: string) {
  const holds = await $.process.run(['git', '-C', repo, 'branch', '--contains', branch, '--format=%(refname:short)'], SLOW)
  const by = holds.stdout.split('\n').filter(b => b && b !== branch && others.includes(b))
  if (by.length) return by.find(b => active.includes(b)) ?? by[0]
  for (const b of active.filter(b => b !== branch)) {
    const merged = await $.process.run(['git', '-C', repo, 'merge-tree', '--write-tree', b, branch], SLOW).catch(() => undefined)
    const tree = await $.process.run(['git', '-C', repo, 'rev-parse', `${b}^{tree}`], SLOW)
    if (merged?.exitCode === 0 && merged.stdout.split('\n')[0] === tree.stdout.trim()) return b
  }
  const own = await $.process.run(['git', '-C', repo, 'log', '--no-merges', '--format=%s', `${main}..${branch}`], SLOW)
  const subjects = own.stdout.split('\n').filter(Boolean)
  const found: string[] = []
  for (const subject of subjects.slice(0, 20)) {
    const hit = await $.process.run(['git', '-C', repo, 'log', main, '-1', '--since=90.days.ago', '--format=%h %s', '--fixed-strings', `--grep=${subject}`], SLOW)
    const [hash, ...said] = hit.stdout.trim().split(' ')
    if (!hash || said.join(' ') !== subject) return undefined
    found.push(hash)
  }
  return subjects.length > 0 && subjects.length <= 20 ? `${main} as ${found.join(', ')}` : undefined
}

// Files git does not track that are leftovers of a session, not work: previews and picture runs, logs, macOS's and
// Obsidian's own files, screenshots. Anything else untracked might be work and keeps a worktree from going.
const JUNK = /(^|\/)(\.preview|\.shots|\.obsidian)\/|\.log(\.prev)?$|(^|\/)\.DS_Store$|(^|\/)(Bildschirmfoto|Screenshot)[^/]*\.png$/

// The worktree's untracked files when all are leftovers; undefined when one might be work (or none are there).
export async function leftovers($: EngineInterface, path: string): Promise<string[] | undefined> {
  const st = await $.process.run(['git', '-C', path, 'status', '--porcelain'], SLOW)
  if (st.exitCode !== 0) return undefined
  const lines = st.stdout.split('\n').filter(Boolean)
  if (lines.some(l => !l.startsWith('?? '))) return undefined
  const files = lines.map(l => l.slice(3).replace(/^"|"$/g, ''))
  return files.length > 0 && files.every(f => JUNK.test(f)) ? files : undefined
}
