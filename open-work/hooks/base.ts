import type { EngineInterface } from 'claude-code'

import { SLOW } from './git'

// What „in main“ is measured against: the local main, or origin/main where the local one only lags behind it. A
// checkout whose main nobody pulls would otherwise call merged work open; one with commits not yet pushed keeps its own
// main.
export async function baseOf($: EngineInterface, repo: string): Promise<string> {
  const has = async (ref: string) => (await $.process.run(['git', '-C', repo, 'rev-parse', '-q', '--verify', ref], SLOW)).exitCode === 0
  const local = (await has('refs/heads/main')) ? 'main' : 'master'
  if (!(await has(`refs/remotes/origin/${local}`))) return local
  const lags = await $.process.run(['git', '-C', repo, 'merge-base', '--is-ancestor', local, `origin/${local}`], SLOW)
  return lags.exitCode === 0 ? `origin/${local}` : local
}
