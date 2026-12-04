import { expect, mock, test } from 'claude-code/testing'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const FACTORY = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'factory',
  props: {
    title: 'Factory',
    isFocused: false,
    bodyColumns: 90,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const DECK = {
  slides: {
    mail: { type: 'feature', feature: { name: 'Marketing betreiben', priority: 'later' }, tasks: [] },
    phone: { type: 'feature', feature: { name: 'Telefon annehmen', priority: 'start' }, tasks: [{ state: 'open', text: 'Anrufe annehmen', imported: { ref: 'docs/handover/phone_menu_handover.md' } }, { state: 'open', text: 'Weiterleiten' }] },
    old: { type: 'feature', feature: { name: 'Verworfen', priority: 'not' } },
  },
  openWork: { without: [{ kind: 'wish', title: 'Sitzungs-Tisch' }, { kind: 'task' }, { kind: 'bug' }] },
}

const ISSUES = [
  { number: 141, title: 'Vision hängt', body: 'Die Vision hängt am Steward.\n\nSchritt zwei.', url: 'https://github.com/o/r/issues/141', updatedAt: '2026-11-20T10:00:00Z', labels: [{ name: 'bug' }, { name: 'priority: low' }], assignees: [], milestone: null },
  { number: 150, title: 'Telefon-Menü', body: '', url: 'https://github.com/o/r/issues/150', updatedAt: '2026-11-21T10:00:00Z', labels: [], assignees: [{ login: 'someone' }], milestone: null },
  { number: 160, title: 'Schon in Arbeit', body: '', url: 'https://github.com/o/r/issues/160', updatedAt: '2026-11-22T10:00:00Z', labels: [], assignees: [], milestone: null },
]

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

test('the board lays the deck, the worktrees, the pull requests and merged branches into lanes', { timeoutMs: 10_000 }, async ($, on) => {
  on('command.register', () => ({ value: { command: 'x' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.log', () => ({ value: undefined }))
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  const file = (name: string) => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })
  on('fs.list', () => ({ value: [file('1.json'), file('2.json'), file('3.json')] }) as never)
  on('fs.exists', (_, e) => ({ value: ['/r/deck.json', '/r/.claude/worktrees/old/package.json', '/r/.claude/worktrees/old/node_modules'].includes(e.path) }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } }) as never)
  on('fs.read', (_, e) =>
    e.path === '/r/deck.json'
      ? { value: JSON.stringify(DECK) }
      : e.path.endsWith('package.json')
        ? { value: JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' } }) }
        : e.path.endsWith('2.json')
          ? { value: JSON.stringify({ pid: 8, cwd: '/r', name: 'Englisch', sessionId: 's-8' }) }
          : e.path.endsWith('3.json')
            ? { value: JSON.stringify({ pid: 9, cwd: '/r', name: 'Dieses Fenster', sessionId: 's-self' }) }
            : { value: JSON.stringify({ pid: 7, cwd: '/r/.claude/worktrees/s4', name: 'S4-D Brücke', sessionId: 's-7', status: s4 }) },
  )
  let s4 = 'busy'
  const opened: string[] = []
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('shiipdeck open')) {
      opened.push(argv)
      return ran('')
    }
    if (argv.startsWith('ps ')) return ran('7\n8\n9\n')
    // A session in the main checkout that works on e56 through its paths, and one (this one) that only looks at it.
    if (argv.startsWith('tail ') && argv.includes('s-8'))
      return ran(`{"cwd":"/r"} ${'git -C /r/.claude/worktrees/e56/ log '.repeat(12)} ${'/r/.claude/worktrees/old-copy/ '.repeat(15)}`)
    if (argv.startsWith('tail ') && argv.includes('s-self')) return ran(`{"cwd":"/r"} ${'/r/.claude/worktrees/fence" '.repeat(20)}`)
    if (argv.startsWith('open ')) {
      opened.push(argv)
      return ran('')
    }
    if (argv.startsWith('gh issue list')) return ran(JSON.stringify(ISSUES))
    if (argv.startsWith('gh pr list --state all')) return ran(JSON.stringify([{ number: 306, state: 'CLOSED', headRefName: 'fix/fence' }]))
    if (argv.startsWith('npm run')) {
      opened.push(`npm in ${e.init?.cwd}`)
      return ran("src/a.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.\n", 2)
    }
    if (e.argv[0] === 'git' && argv.includes('diff --name-only')) return ran('src/a.ts\n')
    if (e.argv[0] === 'git' && argv.includes('status --porcelain')) return ran('')
    if (argv.startsWith('gh pr list')) return ran(JSON.stringify([{ number: 238, title: 'Storefront', isDraft: true, closingIssuesReferences: [{ number: 160 }] }]))
    if (argv.includes('branch --merged')) return ran(`${Math.round(Date.now() / 1000) - 3600}\ts4/land\n`)
    // s4/step's tip is in s4/bruecke, the branch a session works on.
    if (argv.includes('branch --contains s4/step')) return ran('s4/step\ns4/bruecke\n')
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list'))
      return ran('worktree /r\n\nworktree /r/.claude/worktrees/s4\n\nworktree /r/.claude/worktrees/meeting\n\nworktree /r/.claude/worktrees/old\n\nworktree /r/.claude/worktrees/fence\n\nworktree /r/.claude/worktrees/e56\n\nworktree /r/.claude/worktrees/step\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (e.argv[0] === 'sh') {
      if (e.argv.includes('/r/.claude/worktrees/s4')) return ran('s4/bruecke\t0\t0\t13\t0\t0\t0\tBrücke steht\n')
      if (e.argv.includes('/r/.claude/worktrees/meeting')) return ran('feat/meeting-verlauf\t8\t0\t0\t0\t0\t0\t\n')
      if (e.argv.includes('/r/.claude/worktrees/old')) return ran('s4/alt\t0\t0\t3\t0\t0\t1\tAlter Stand\n')
      if (e.argv.includes('/r/.claude/worktrees/step')) return ran('s4/step\t0\t0\t4\t0\t0\t0\tZwischenschritt\n')
      if (e.argv.includes('/r/.claude/worktrees/e56')) return ran('claude/e56-english\t0\t0\t32\t0\t0\t1\tEnglish\n')
      if (e.argv.includes('/r/.claude/worktrees/fence')) return ran('fix/fence\t0\t0\t1\t0\t0\t0\tZaun\n')
      return ran('main\t0\t0\t0\t0\t0\n')
    }
    return ran('', 1)
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))

  const ui = await $.ui.mount({ ...FACTORY, surface: 'terminal' })
  const has = async (words: RegExp) => (await ui.find({ type: 'Text', text: words }))?.text ?? `missing ${words}`
  // Each lane marks its cards: · an idea, ▸ planned.
  expect(await has(/Marketing betreiben/)).toContain('· Marketing betreiben')
  expect(await has(/Telefon annehmen/)).toContain('▸ Telefon annehmen')
  expect(await has(/2 tasks/)).toContain('2 tasks')
  expect(await has(/1 wishes, 2 tasks from handovers/)).toContain('1 wishes')
  expect(await has(/S4-D Brücke/)).toContain('13 commits')
  expect(await has(/#238/)).toContain('Storefront')
  // Needs you asks the one thing to decide, from git and the pull requests.
  expect(await has(/meeting-verlauf/)).toContain('8 files not committed: keep them?')
  expect(await has(/s4\/alt/)).toContain('3 commits, conflict with main: resolve or drop?')
  expect(await has(/fix\/fence/)).toContain('PR #306 was closed unmerged, 1 commit left: drop the branch?')
  expect(await has(/s4\/land/)).toContain('s4/land')
  expect((await ui.find({ type: 'Text', text: /Verworfen/ }))?.text).toBeUndefined()

  // A press opens the card: its tasks with their handover, and the way into Shiipdeck at that slide.
  expect((await ui.find({ type: 'Text', text: /Anrufe annehmen/ }))?.text).toBeUndefined()
  await ui.press({ key: 'card:r:phone' })
  expect(await has(/Anrufe annehmen/)).toContain('Anrufe annehmen')
  expect(await has(/phone menu/)).toBe('phone menu')
  await ui.press({ key: 'card:r:phone:shiipdeck' })
  expect(opened[0] ?? 'not opened').toBe('shiipdeck open /r phone')

  // GitHub issues: an open one is an idea, a taken one is planned, one a pull request closes is in review.
  // The issues in Ideas fold into one row; the deck's ideas stay in sight.
  expect((await ui.find({ type: 'Text', text: /Vision hängt/ }))?.text).toBeUndefined()
  expect(await has(/\d GitHub issues/)).toContain('1 GitHub issues · 1 bugs')
  await ui.press({ key: 'tool:r:GitHub' })
  expect(await has(/Vision hängt/)).toContain('▸ Vision hängt')
  expect(await has(/Vision hängt/)).toContain('#141 · bug')
  expect(await has(/Vision hängt/)).not.toContain('priority: low')
  expect(await has(/Telefon-Menü/)).toContain('#150')
  expect((await ui.find({ type: 'Text', text: /Schon in Arbeit/ }))?.text).toBeUndefined()
  expect(await has(/#238/)).toContain('closes #160')
  expect(await has(/deck from/)).toContain('GitHub issues')
  const ideas = (await ui.findAll({ type: 'Text', text: /Marketing betreiben|Vision hängt|Telefon-Menü/ })).map(t => t.text)
  expect(ideas.findIndex(t => t.includes('Telefon-Menü'))).toBeGreaterThan(ideas.findIndex(t => t.includes('Vision hängt')))
  expect((await ui.find({ type: 'Text', text: /Steward/ }))?.text).toBeUndefined()
  await ui.press({ key: 'card:r:#141' })
  expect(await has(/Steward/)).toBe('Die Vision hängt am Steward.')
  expect(await has(/Schritt zwei/)).toBe('Schritt zwei.')
  await ui.press({ key: 'card:r:#141:open' })
  expect(opened[1] ?? 'not opened').toBe('open https://github.com/o/r/issues/141')

  // A session in the main checkout counts for the worktree its work names; this session's looking does not count.
  expect(await has(/e56-english/)).toContain('Englisch · 32 commits')
  expect(await has(/fix\/fence/)).not.toContain('Dieses Fenster')

  // The dot of a worktree whose session works right now blinks; an idle session's dot stands still.
  expect((await ui.find({ type: 'Client', key: 'dot:/r/.claude/worktrees/s4' }))?.key).toBe('dot:/r/.claude/worktrees/s4')
  expect(await ui.find({ type: 'Client', key: 'dot:/r/.claude/worktrees/e56' })).toBeUndefined()
  // It blinks: after one beat of its own clock the full dot is an empty one.
  const shown = async () => (await ui.find({ type: 'Text', text: /^[●○]$/, in: 'dot:/r/.claude/worktrees/s4' }))?.text
  expect(await shown()).toBe('●')
  await ui.advance(600)
  expect(await shown()).toBe('○')
  // Every ten seconds the sessions are asked again: once S4 waits, its dot stops.
  s4 = 'idle'
  await clock.advance(10_000)
  await new Promise<void>(done => setTimeout(done, 200))
  expect(await ui.find({ type: 'Client', key: 'dot:/r/.claude/worktrees/s4' })).toBeUndefined()

  // A branch whose work another open branch already holds is a step the work moved on from: not in Needs you.
  expect(await ui.find({ type: 'Text', text: /s4\/step/ })).toBeUndefined()
  expect(await has(/can go/)).toContain('1 worktree can go, the work is in main or a newer branch')

  // A worktree opens: its last commit, and a press checks its types; the result stays on its line.
  expect((await ui.find({ type: 'Text', text: /Alter Stand/ }))?.text).toBeUndefined()
  await ui.press({ key: 'factory:/r/.claude/worktrees/old' })
  expect(await has(/Alter Stand/)).toContain('last commit: Alter Stand')
  await ui.press({ key: 'factory:/r/.claude/worktrees/old:check' })
  await new Promise<void>(done => setTimeout(done, 200))
  expect(opened).toContain('npm in /r/.claude/worktrees/old')
  expect(await has(/s4\/alt/)).toContain('✗ types')
  expect(await has(/TS2322/)).toContain('1 type errors')

  // The handover items on no card open the same way.
  await ui.press({ key: 'loose:r' })
  expect(await has(/Sitzungs-Tisch/)).toContain('Sitzungs-Tisch')
  await ui.unmount()
})
