import type { EngineInterface } from 'claude-code'

import type { Board, Card } from '../types'
import { baseOf } from './base'
import { githubIssues } from './sources'

type Feature = { name?: string; title?: string; priority?: 'start' | 'later' | 'not' }
type Imported = { ref?: string; title?: string; kind?: string }
type Slide = { type?: string; feature?: Feature; tasks?: { state?: string; text?: string; imported?: Imported }[] }
type Deck = { slides?: Record<string, Slide>; openWork?: { without?: Imported[] } }

// What the deck plans, what the task tools hold and what git and GitHub say about it. The deck and the tools are read
// as they stand, never written: a change to the deck goes through Shiipdeck, to an issue through its tool.
// A repository with neither a deck nor issues gets no board.
export async function readBoard($: EngineInterface, repo: string, name: string): Promise<Board | undefined> {
  const file = `${repo}/deck.json`
  const hasDeck = await $.fs.exists(file)
  const deck = hasDeck ? (JSON.parse(String(await $.fs.read(file))) as Deck) : {}
  const at = hasDeck ? (await $.fs.stat(file)).mtimeMs : 0
  const tools = (await Promise.all([githubIssues($, repo)])).filter(t => t !== undefined)
  if (!hasDeck && tools.length === 0) return undefined

  const ideas: Card[] = []
  const planned: Card[] = []
  for (const [id, slide] of Object.entries(deck.slides ?? {})) {
    const f = slide.feature
    if (slide.type !== 'feature' || !f || f.priority === 'not') continue
    const tasks = slide.tasks ?? []
    const open = tasks.filter(t => t.state === 'open').length
    const building = tasks.some(t => t.state === 'building')
    const card = {
      title: f.name ?? f.title ?? '',
      meta: [building ? 'building' : '', open ? `${open} tasks` : ''].filter(Boolean).join(' · '),
      slide: id,
      tasks: tasks
        .filter(t => t.state !== 'done')
        .map(t => ({ text: t.text ?? '', state: t.state ?? 'open', source: t.imported?.ref })),
    }
    ;(f.priority === 'start' ? planned : ideas).push(card)
  }
  const without = deck.openWork?.without ?? []

  // A pull request that closes an issue carries it into Review, so the issue leaves Ideas and Planned.
  const prs = await $.process
    .run(['gh', 'pr', 'list', '--state', 'open', '--json', 'number,title,isDraft,closingIssuesReferences'], { cwd: repo })
    .catch(() => undefined)
  const open =
    prs?.exitCode === 0
      ? (JSON.parse(prs.stdout) as { number: number; title: string; isDraft: boolean; closingIssuesReferences?: { number: number }[] }[])
      : []
  const closing = new Set(open.flatMap(p => (p.closingIssuesReferences ?? []).map(i => i.number)))
  for (const t of tools) {
    ideas.push(...t.ideas.filter(c => !closing.has(c.issue ?? 0)))
    planned.push(...t.planned.filter(c => !closing.has(c.issue ?? 0)))
  }

  // Open pull requests are in review; where gh is missing or signed out, the lane stays empty.
  const review: Card[] = open.map(p => ({
    title: `#${p.number} ${p.title}`,
    meta: [p.isDraft ? 'draft' : '', ...(p.closingIssuesReferences ?? []).map(i => `closes #${i.number}`)].filter(Boolean).join(' · '),
  }))

  // Branches whose tip main already holds, newest first: merged, whether by a merge commit or fast forward.
  const main = await baseOf($, repo)
  const merged = await $.process.run(
    ['git', '-C', repo, 'branch', '--merged', main, '--sort=-committerdate', '--format=%(committerdate:unix)\t%(refname:short)'],
  )
  const weekAgo = Date.now() / 1000 - 7 * 24 * 3600
  const done: Card[] = merged.stdout
    .split('\n')
    .map(line => line.split('\t'))
    .filter(([when, branch]) => branch && branch !== main.replace(/^origin\//, '') && Number(when) > weekAgo)
    .map(([when, branch]) => ({ title: branch ?? '', meta: '', when: Number(when) }))

  return {
    repo: name,
    path: repo,
    deckAt: at,
    sources: [...(hasDeck ? ['Shiipdeck'] : []), ...tools.map(t => t.name)],
    ideas,
    planned,
    review,
    done,
    wishes: without.filter(w => w.kind === 'wish').length,
    handoverTasks: without.filter(w => w.kind !== 'wish').length,
    loose: without.map(w => ({ text: w.title ?? '', state: w.kind ?? 'task', source: w.ref })),
  }
}
