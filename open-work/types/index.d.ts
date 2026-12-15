// What one session's transcript says, kept between passes: when it was written, how long it was then (the next
// search reads on from there), the worktree folders it was searched for (one per line), its title, and how often it
// names each.
export type Transcript = { at: number; size?: number; folders: string; title: string; hits: Record<string, number> }

export type Worktree = {
  repo: string
  path: string
  name: string
  branch: string
  isMain: boolean
  changed: number
  added: number
  unmerged: number
  landed: boolean
  lastCommit: number
  sessions: string[]
  sessionIds: string[]
  // A session on it is working right now, not waiting: its dot blinks.
  busy: boolean
  // Each session on it as it stands now, with its forks and running agents: the tree under the line.
  seats: Seat[]
  // The last commit's subject, whether merging into main conflicts, and the branch's newest pull request.
  subject: string
  conflicts: boolean
  pr?: { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; url?: string; title?: string; draft?: boolean }
  // Another open branch that already holds all of this one's work: a step of a chain the work moved on from.
  inside?: string
  // The sessions placed here only because their chat names it: they sit in the main checkout, so it is a guess.
  guessed?: string[]
  // The files git does not track, when every one is a leftover (a preview, a log, a screenshot): removing may take them.
  junk?: string[]
  // With no session open on it: the closed session that worked here most, to resume.
  last?: { id: string; name: string; at: number; times: number }
  // A worktree on another machine, read over SSH: that machine's name on the switch. Absent: this machine.
  place?: string
}

// One session on a worktree: working, asking the person (a question or a plan to approve), or idle; the session it
// was forked from; the agents it started that still run.
export type Seat = {
  id: string
  name: string
  parent?: string
  busy: boolean
  asks?: 'question' | 'plan'
  // Where the one conversation is open when it is open more than once: „app + terminal“.
  twice?: string
  agents: { type: string; what: string }[]
  // The test run it watches: pytest's last „[ 97%]“, or its closing line („9120 passed, 2 failed“; node's „ℹ pass“ and „ℹ fail“ said so too), and when it said so.
  tests?: { percent?: number; result?: string; failed?: boolean; at: number }
  // The longest-running command of its Bash tool now: what it is (the call's own description where the transcript
  // still holds it) and since how many seconds.
  command?: { what: string; seconds: number }
  // The share of a core it and every process under it use now, as ps counts it: 100 is one core busy.
  cpu?: number
  // When its transcript was last written, in ms: how long an idle session has been idle.
  since?: number
  // A session that is closed, found by its transcript: when it last wrote, in ms.
  closed?: number
}

// The quick check of a worktree, run on a press: what it found, line by line.
export type Check = { state: 'running' | 'pass' | 'fail' | 'none'; text: string; at: number }

// An open pull request whose branch has no worktree on this machine: someone else's, or one whose worktree is gone.
export type LonePr = { repo: string; branch: string; number: number; title: string; url: string; draft: boolean }

// The other machine's rows as last read, when (0: never yet), and why the last look got no answer.
export type Remote = { rows: Worktree[]; at: number; error?: string }

export type OpenWork = { rows: Worktree[]; checkedAt: number; error?: string; note?: string; progress?: string; prs?: LonePr[] }

// One card of the factory board: a feature of the deck, an issue of a task tool, a pull request, a merged branch.
export type Task = { text: string; state: string; source?: string }
export type Card = {
  title: string
  meta: string
  when?: number
  slide?: string
  tasks?: Task[]
  // A card from a task tool: the tool's name, its number there, its page and its text.
  from?: string
  issue?: number
  url?: string
  body?: string
}

// A repository with a Shiipdeck deck or a task tool, its lanes as the deck, the tools, GitHub and git name them.
export type Board = {
  repo: string
  path: string
  // When the deck was last saved; 0 when the repository has none.
  deckAt: number
  // The task tools the board found cards in.
  sources: string[]
  ideas: Card[]
  planned: Card[]
  review: Card[]
  done: Card[]
  wishes: number
  handoverTasks: number
  // What Shiipdeck found in handovers and put on no card yet.
  loose: Task[]
}

declare module 'claude-code' {
  interface PluginState {
    'open-work': { work: OpenWork; boards: Board[]; opened: string[]; checks: Record<string, Check>; transcripts: Record<string, Transcript>; remote: Remote; place: string }
  }
}
