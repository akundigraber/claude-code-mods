import { expect, test } from 'claude-code/testing'

import { groupOf } from './groups'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const PANE = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'open-work',
  props: { title: 'Open work', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const file = (name: string) => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })
const SESSIONS = '/home/.claude/sessions'
const AGENTS = '/home/.claude/projects/-r--claude-worktrees-e56/s-7/subagents'
const line = (o: object) => JSON.stringify(o)

test('a worktree with two sessions shows them as a tree: working, asking, forked, with their agents', { timeoutMs: 10_000 }, async ($, on) => {
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', (_, e) =>
    e.path === SESSIONS
      ? { value: [file('7.json'), file('8.json'), file('9.json'), file('10.json')] }
      : e.path === AGENTS
        ? { value: [file('a1.meta.json'), file('a1.jsonl'), file('a2.meta.json'), file('a2.jsonl')] }
        : { value: [] },
  )
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: e.path.startsWith(AGENTS) ? Date.now() : 0, isLink: false } }) as never)
  on('fs.read', (_, e) => {
    const files: Record<string, object> = {
      [`${SESSIONS}/7.json`]: { pid: 7, cwd: '/r/.claude/worktrees/e56', name: 'English core', sessionId: 's-7', status: 'idle', entrypoint: 'claude-desktop' },
      // The same conversation, opened again with `claude --resume` in a terminal.
      [`${SESSIONS}/9.json`]: { pid: 9, cwd: '/r/.claude/worktrees/e56', name: 'English core', sessionId: 's-7', status: 'idle', entrypoint: 'cli' },
      [`${SESSIONS}/8.json`]: { pid: 8, cwd: '/r/.claude/worktrees/e56', name: 'Englisch fork', sessionId: 's-8', status: 'idle' },
      [`${SESSIONS}/10.json`]: { pid: 10, cwd: '/r/.claude/worktrees/e56', name: 'English core', sessionId: 's-7', status: 'idle', entrypoint: 'cli' },
      [`${AGENTS}/a1.meta.json`]: { agentType: 'Explore', description: 'Rules and docs on language' },
      [`${AGENTS}/a2.meta.json`]: { agentType: 'Plan', description: 'Done long ago', finished: true },
    }
    return { value: JSON.stringify(files[e.path] ?? {}) }
  })
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('ps ')) return ran('7\n8\n9\n10\n')
    // The fork's transcript opens with its parent's lines; it ends on an open question to the person.
    if (argv.startsWith('head ')) return ran(line({ sessionId: 's-7' }))
    if (argv.startsWith('tail ') && argv.includes('s-8'))
      return ran(
        [line({ cwd: '/r/.claude/worktrees/e56' }), line({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'AskUserQuestion' }] } })].join('\n'),
      )
    // Its turn ended while the Explore agent it started still runs: it waits for the agent, so it works.
    if (argv.startsWith('tail '))
      return ran([line({ cwd: '/r/.claude/worktrees/e56' }), line({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Läuft im Hintergrund.' }] } })].join('\n'))
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n\nworktree /r/.claude/worktrees/e56\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (e.argv[0] === 'sh') return e.argv.includes('/r/.claude/worktrees/e56') ? ran('claude/e56\t0\t0\t3\t0\t0\t0\tEnglish\n') : ran('main\t0\t0\t0\t0\t0\t0\t\n')
    return ran('', 1)
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (words: RegExp) => (await ui.find({ type: 'Text', text: words }))?.text ?? `missing ${words}`

  // A session that waits for the person marks the line with „?“ and says who asks.
  // One „?“ in the legend, one on the line.
  expect(await ui.findAll({ type: 'Text', text: /^\?$/ })).toHaveLength(2)
  expect(await has(/Englisch fork asks you/)).toContain('Englisch fork asks you')
  // Under the line, the tree: each session, what it does now, its parent, its running agents; a finished one is gone.
  // Sessions first: each session's line, then under it its agents, its forks and its worktrees.
  expect((await has(/^English core/)).trim()).toBe('English core')
  expect((await has(/^ ×3$/))).toBe(' ×3')
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (words: RegExp) => texts.findIndex(t => words.test(t))
  // Under the heading of its status; the asking fork stays under its parent, so there is no „Asks you“ group.
  const order = [at(/^── Working \(1\) ─/), at(/^English core/), at(/^e56/), at(/^ +🤖 Explore/), at(/^↳ Englisch fork/)]
  expect(at(/^── Asks you/)).toBe(-1)
  // The bar at the top: one green part for the working session, and its key below it.
  expect((await ui.findAll({ type: 'Text', text: /^█+$/ })).map(t => t.props.color).filter(Boolean)).toEqual(['success'])
  expect(at(/^ Working 1 /)).toBeGreaterThan(-1)
  expect(order.every((n, i) => n > (i === 0 ? -1 : (order[i - 1] ?? 0)))).toBe(true)
  // One conversation open twice is one session: one branch of the tree, one name on the line.
  expect(await ui.findAll({ type: 'Text', text: /^English core/ })).toHaveLength(1)
  // A subagent it started: a robot at the start of its line.
  expect((await has(/^ +🤖 Explore/)).trim()).toBe('🤖 Explore: Rules and docs on language')
  expect((await has(/^↳ Englisch fork/)).trim()).toBe('↳ Englisch fork')
  expect((await has(/\? Englisch fork/)).trim()).toBe('? Englisch fork asks you')
  // The fork works in the same worktree: it stands once, under the parent, not again under the fork.
  expect(await ui.findAll({ type: 'Text', text: /^e56/ })).toHaveLength(1)
  expect(await ui.find({ type: 'Text', text: /Done long ago/ })).toBeUndefined()
  await ui.unmount()
})
