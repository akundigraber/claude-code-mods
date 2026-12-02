import type { EngineInterface } from 'claude-code'

import type { Worktree } from '../types'
import { baseOf } from './base'
import { insideOf, leftovers, SLOW, STAT } from './git'

// A worktree the pane said „can go“: the worktree, then its branch, removed. Everything is read again first, since the
// pane's numbers are minutes old; one thing found changed and nothing is removed. `git worktree remove` runs without
// --force, so git refuses on its own too. The answer says what happened and how the branch comes back.
export async function removeWorktree($: EngineInterface, w: Worktree): Promise<string> {
  const common = await $.process.run(['git', '-C', w.path, 'rev-parse', '--path-format=absolute', '--git-common-dir'], SLOW)
  if (common.exitCode !== 0) return `Not removed: ${w.path} could not be read.`
  const repo = common.stdout.trim().replace(/\/\.git$/, '')
  if (repo === w.path) return 'Not removed: that is the main checkout.'
  const main = await baseOf($, repo)
  const stat = await $.process.run(['sh', '-c', STAT, 'stat', w.path, main], { timeoutMs: 120_000 })
  const [branch = '', changed, added, ahead, , landed] = stat.stdout.replace(/\n$/, '').split('\t')
  if (stat.exitCode !== 0 || !branch) return `Not removed: ${w.path} could not be read.`
  if (branch !== w.branch) return `Not removed: the worktree is on ${branch} now, not ${w.branch}.`
  // Untracked files go along only when every one is a leftover, and the same the pane named on the button.
  const junk = Number(added) > 0 ? await leftovers($, w.path) : undefined
  const named = (w.junk ?? []).join('\n')
  if (Number(changed) > 0 || (Number(added) > 0 && (junk === undefined || junk.join('\n') !== named)))
    return `Not removed: ${branch} has files that are not committed.`
  // A newer branch must still hold it by commit or by content; a commit message alone („main as …“) does not count.
  const again = w.inside === undefined ? undefined : await insideOf($, repo, branch, [w.inside], [w.inside], main)
  const held = Number(ahead) === 0 || landed === '1' || (again !== undefined && !again.includes(' as '))
  if (!held) return `Not removed: the work of ${branch} is no longer found in ${main} or another branch.`

  const tip = (await $.process.run(['git', '-C', w.path, 'rev-parse', '--short=12', 'HEAD'], SLOW)).stdout.trim()
  // --force only to take the named leftovers along; git still refuses a locked worktree.
  const gone = await $.process.run(['git', '-C', repo, 'worktree', 'remove', ...(junk ? ['--force'] : []), w.path], SLOW)
  if (gone.exitCode !== 0) return `Not removed: ${gone.stderr.trim()}`
  if (branch === '(detached)') return `Removed the worktree ${w.path}; it had no branch. Its last commit was ${tip}.`
  const dropped = await $.process.run(['git', '-C', repo, 'branch', '-D', branch], SLOW)
  if (dropped.exitCode !== 0) return `Removed the worktree; the branch ${branch} stays: ${dropped.stderr.trim()}`

  return `Removed ${branch} and its worktree${junk ? ` with ${junk.join(', ')}` : ''}. To bring it back: git branch ${branch} ${tip}`
}
