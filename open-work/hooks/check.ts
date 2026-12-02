import type { EngineInterface } from 'claude-code'

import type { Check, Worktree } from '../types'
import { baseOf } from './base'
import { SLOW } from './git'

// The quick check of a worktree: the type check of every package its work touches. Tests and lint are left to the
// repository's own runs: on a machine many sessions share, a full run per press is too heavy. A package counts when its package.json has a `typecheck` script.
export async function checkTypes($: EngineInterface, w: Worktree): Promise<Check> {
  const at = Date.now()
  const base = await baseOf($, w.path)
  const diff = await $.process.run(['git', '-C', w.path, 'diff', '--name-only', `${base}...HEAD`], SLOW)
  const status = await $.process.run(['git', '-C', w.path, 'status', '--porcelain'], SLOW)
  const files = [
    ...diff.stdout.split('\n'),
    ...status.stdout.split('\n').map(l => l.slice(3).split(' -> ').pop() ?? ''),
  ].filter(f => /\.(tsx?|mts|cts)$/.test(f))
  if (files.length === 0) return { state: 'none', text: 'no TypeScript changed, nothing to check', at }

  const packages: string[] = []
  for (const file of new Set(files)) {
    const parts = file.split('/').slice(0, -1)
    for (let n = parts.length; n >= 0; n--) {
      const dir = [w.path, ...parts.slice(0, n)].join('/')
      if (packages.includes(dir)) break
      if (await hasTypecheck($, dir)) {
        packages.push(dir)
        break
      }
    }
  }
  if (packages.length === 0) return { state: 'none', text: 'no package with a typecheck script for these files', at }

  const lines: string[] = []
  let failed = 0
  for (const dir of packages.slice(0, 3)) {
    const name = dir === w.path ? 'root' : dir.slice(w.path.length + 1)
    // A worktree often has no node_modules of its own; without them tsc reports every import, which proves nothing.
    if (!(await $.fs.exists(`${dir}/node_modules`)) && !(await $.fs.exists(`${w.path}/node_modules`))) {
      lines.push(`${name}: no node_modules in this worktree, not checked`)
      continue
    }
    const out = await $.process
      .run(['npm', 'run', '--silent', 'typecheck'], { cwd: dir, timeoutMs: 600_000 })
      .catch(err => ({ exitCode: -1, stdout: '', stderr: String(err) }))
    if (out.exitCode === 0) {
      lines.push(`${name}: types fine`)
      continue
    }
    failed++
    const errors = `${out.stdout}\n${out.stderr}`.split('\n').filter(l => /error TS\d+/.test(l))
    lines.push(`${name}: ${errors.length || 'the'} type errors`, ...errors.slice(0, 4).map(l => `  ${l.trim()}`))
  }
  const checked = lines.some(l => /types fine|type errors/.test(l))

  return { state: failed ? 'fail' : checked ? 'pass' : 'none', text: lines.join('\n'), at }
}

async function hasTypecheck($: EngineInterface, dir: string) {
  const file = `${dir}/package.json`
  if (!(await $.fs.exists(file))) return false
  try {
    return Boolean((JSON.parse(String(await $.fs.read(file))) as { scripts?: Record<string, string> }).scripts?.typecheck)
  } catch {
    return false
  }
}

// The one thing a person decides about a worktree no session works on, read from git and the pull requests.
export function question(w: Worktree): string {
  const commits = `${w.unmerged} commit${w.unmerged === 1 ? '' : 's'}`
  if (w.changed > 0) return w.unmerged > 0 ? `${w.changed} files not committed, on top of ${commits}: commit or throw away?` : `${w.changed} files not committed: keep them?`
  if (w.pr?.state === 'OPEN') return `${commits}, PR #${w.pr.number} open: review and merge?`
  if (w.pr?.state === 'CLOSED') return `PR #${w.pr.number} was closed unmerged, ${commits} left: drop the branch?`
  if (w.pr?.state === 'MERGED') return `PR #${w.pr.number} merged, ${commits} came after: merge those too?`
  if (w.conflicts) return `${commits}, conflict with main: resolve or drop?`
  return `${commits}, merge cleanly into main, no PR: merge?`
}
