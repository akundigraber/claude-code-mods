import type { EngineInterface } from 'claude-code'

import type { Card } from '../types'

// What a task tool hands the board: cards for Ideas or Planned, each with its way back to the tool.
// A new tool (Linear, Jira, Notion through their connector and `$.mcp.call`) is one more function of this shape,
// called beside githubIssues in readBoard.
export type Found = { name: string; ideas: Card[]; planned: Card[] }

type Issue = {
  number: number
  title: string
  body: string
  url: string
  updatedAt: string
  labels: { name: string }[]
  assignees: { login: string }[]
  milestone: { title: string } | null
}

// An issue someone took, put into a milestone or marked as urgent is planned; the rest are ideas.
const PLANNED = /^(priority: (high|critical)|planned|ready|next)$/i

// The repository's open GitHub issues. Where gh is missing, signed out or the repository has none, nothing is found.
export async function githubIssues($: EngineInterface, repo: string): Promise<Found | undefined> {
  const res = await $.process
    .run(['gh', 'issue', 'list', '--state', 'open', '--limit', '200', '--json', 'number,title,body,url,updatedAt,labels,assignees,milestone'], { cwd: repo })
    .catch(() => undefined)
  if (res?.exitCode !== 0) return undefined
  const issues = JSON.parse(res.stdout) as Issue[]
  if (issues.length === 0) return undefined

  const ideas: Card[] = []
  const planned: Card[] = []
  for (const i of issues) {
    const labels = i.labels.map(l => l.name)
    const card: Card = {
      title: i.title,
      // The number and only what changes the order of work: a bug, an urgent one. The rest is on the issue's page.
      meta: [`#${i.number}`, labels.some(l => /bug/i.test(l)) ? 'bug' : '', labels.some(l => PLANNED.test(l)) ? 'urgent' : '']
        .filter(Boolean)
        .join(' · '),
      when: Date.parse(i.updatedAt) / 1000,
      issue: i.number,
      url: i.url,
      body: i.body,
      from: 'GitHub',
    }
    const isPlanned = i.assignees.length > 0 || i.milestone !== null || labels.some(l => PLANNED.test(l))
    ;(isPlanned ? planned : ideas).push(card)
  }
  // Newest first, as the worktrees are.
  const newest = (a: Card, b: Card) => (b.when ?? 0) - (a.when ?? 0)
  return { name: 'GitHub issues', ideas: ideas.sort(newest), planned: planned.sort(newest) }
}
