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

const SESSIONS = '/home/.claude/sessions'
const file = (name: string) => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })

// Two sessions sit in the main checkout, one of them this one; „main ⌂“ stood twice in full.
for (const running of [false, true]) {
test(`a worktree two sessions share stands once in full; this session says so${running ? ', idle while its command runs in the background' : ', idle under a tail of bookkeeping lines'}`, { timeoutMs: 10_000 }, async ($, on) => {
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', (_, e) => (e.path === SESSIONS ? { value: [file('7.json'), file('8.json')] } : { value: [] }))
  // Both transcripts were written just now.
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: Date.now(), isLink: false } }) as never)
  on('fs.read', (_, e) =>
    e.path.endsWith('7.json')
      ? { value: JSON.stringify({ pid: 7, cwd: '/r', name: 'Architecture', sessionId: 's-7', status: 'busy' }) }
      : { value: JSON.stringify({ pid: 8, cwd: '/r', name: 'myrepo-38', sessionId: 's-self', status: 'idle' }) },
  )
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('ps -o')) return ran('7\n8\n')
    // One ps for both. What each process uses: Architektur (7) runs a suite (70) that started a worker (71); ps writes
    // „12,5“ in German. myrepo-38 ended its turn but runs the tests in the background: a shell from its snapshot under it.
    if (argv.startsWith('ps -axo pid=,ppid=,%cpu=,etime=,command='))
      return ran(
        '    7     1  12,5  1-00:00:00 claude\n   70     7  98,0       05:00 node\n   71    70  42,6       05:00 node\n    8     1   0,3  1-00:00:00 claude\n  999     1 300,0       01:00 x\n' +
          (running
            ? "   80     8   0,0 2-00:00:05 /bin/zsh -c source /home/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'zsh /private/tmp/x/scratchpad/all.sh en > /private/tmp/x/final.sum 2>&1' < /dev/null && pwd -P\n" +
              "   81     8   0,0    00:02 /bin/zsh -c source /home/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'git status' < /dev/null\n"
            : ''),
      )
    // Orca's profile store: the person renamed this session's tab; another tab has no name of its own.
    if (e.argv[0] === 'sqlite3')
      return ran(
        JSON.stringify([
          { customTitle: 'Mods im Tab', aiVaultTitle: { agent: 'claude', sessionId: 's-self', title: 'Claude Code CLI mods' } },
          { customTitle: null, aiVaultTitle: { agent: 'claude', sessionId: 's-7', title: 'Made up' } },
        ]) + '\n',
      )
    if (argv.startsWith('head ')) return ran('{"cwd":"/r"}')
    // The title the person sees: the one they gave (custom-title) wins over the made one (ai-title).
    if (argv.startsWith('tail ') && argv.includes('s-7'))
      return ran(
        '{"cwd":"/r"}\n{"type":"custom-title","customTitle":"Architektur \\"neu\\"","sessionId":"s-7"}\n{"type":"ai-title","aiTitle":"Made up","sessionId":"s-7"}\n' +
          // It read the suite's log on a server two minutes ago: at 97 %, or (the second run) through, two failed.
          JSON.stringify({
            type: 'user',
            timestamp: new Date(Date.now() - 120_000).toISOString(),
            message: { content: [{ type: 'tool_result', content: running ? '....F...  [ 99%]\n= 9120 passed, 2 failed, 40 warnings in 312.5s =' : '........ [ 96%]\n........ [ 97%]' }] },
          }),
      )
    // Further back in its transcript: the call of the long run, with its description.
    if (argv.startsWith('tail -c 2000000'))
      return ran(
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'zsh /private/tmp/x/scratchpad/all.sh en > /private/tmp/x/final.sum 2>&1', description: 'Full checks and the tour' } }] },
        }) + '\n',
      )
    // This one ended its turn without a question; bookkeeping lines followed. It waits for the person: idle. In the
    // first run they fill the whole tail (27.11.: the pane's own log lines), and the turn's end lies further back.
    const done = '{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Done."}]}}\n'
    if (argv.startsWith('tail '))
      return ran('{"cwd":"/r"}\n{"type":"ai-title","aiTitle":"Claude Code CLI mods","sessionId":"s-self"}\n' + (running ? done : '') + '{"type":"system","subtype":"informational"}\n'.repeat(5))
    if (e.argv[0] === 'sh' && argv.includes('tail -c 3000000')) return ran(done)
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (e.argv[0] === 'sh') return ran('main\t1\t3\t0\t0\t0\t0\tX\n')
    return ran('', 1)
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // On both sessions' rows, the second dim; no pointer to the other row (a pointer read as a riddle).
  const mains = await ui.findAll({ type: 'Text', text: /^main ⌂/ })
  expect(mains.map(m => m.props.bold === true)).toEqual([true, false])
  expect(mains.map(m => m.props.dimColor === true)).toEqual([false, true])
  expect(await ui.find({ type: 'Text', text: /shared with|also under/ })).toBeUndefined()
  // Not the tab's name „myrepo-38“ from the session file: the title from the chat.
  // The name the person gave the tab in Orca wins over the chat's own title; a tab without one keeps the chat's.
  expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^Mods im Tab/)).toBe('Idle')
  expect((await ui.find({ type: 'Text', text: /^ \(this\)$/ }))?.text ?? 'missing').toBe(' (this)')
  expect(await ui.find({ type: 'Text', text: /CLI mods/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /myrepo-38/ })).toBeUndefined()
  // Idle in orange, working in green: the state and the dot.
  expect((await ui.find({ type: 'Text', text: /^── Idle/ }))?.props).toMatchObject({ color: '#ff8700' })
  expect((await ui.find({ type: 'Text', text: /^── Working/ }))?.props).toMatchObject({ color: 'success' })
  // The test run it watches, as it last read it.
  // The longest command it runs, on a line of its own; the two-second one is not shown.
  // An idle session's command left running stays on its one line, dim, in the column of what it does now.
  expect((await ui.find({ type: 'Text', text: /^▸ \S+ +$/ }))?.text.trim() ?? 'none').toBe(running ? '▸ 2d' : 'none')
  if (running) expect((await ui.find({ type: 'Text', text: /^▸ \S+ +$/ }))?.props).toMatchObject({ dimColor: true })
  expect(await ui.find({ type: 'Text', text: /Full checks/ })).toBeUndefined()
  // On its own line under the session, not on the session's line.
  expect((await ui.find({ type: 'Text', text: /^tests / }))?.text ?? 'missing').toBe(running ? 'tests ✗ 9120 passed, 2 failed' : 'tests █████████▊ 97%')
  expect((await ui.find({ type: 'Text', text: /^tests / }))?.props).toMatchObject({ color: running ? 'error' : 'suggestion' })
  expect((await ui.find({ type: 'Text', text: /^ · (seen|done) / }))?.text ?? 'missing').toBe(running ? ' · done 2m ago' : ' · seen 2m ago')
  // The other has not ended its turn and its file says busy: working.
  expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^Architektur/)).toBe('Working')
  // Its cpu: itself and everything under it, 12.5 + 98 + 42.6; this session next to nothing, dim.
  const cpu = await ui.find({ type: 'Text', text: /^ *153% *$/ })
  expect(cpu?.props ?? 'missing').toMatchObject({ color: 'warning' })
  expect((await ui.find({ type: 'Text', text: /^ *0% *$/ }))?.props ?? 'missing').toMatchObject({ dimColor: true })
  await ui.unmount()
})
}
