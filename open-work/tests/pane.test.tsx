import { expect, test } from 'claude-code/testing'

import { groupOf } from './groups'

// The test's runtime has a timer; the hooks module's declarations leave it out.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const PANE = {
  plugin: 'open-work',
  component: 'Pane',
  requestId: 'open-work',
  props: {
    title: 'Open work',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

test('the pane lists a worktree with open work and its session', { timeoutMs: 10_000 }, async ($, on) => {
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  const asked: string[] = []
  const sent: string[] = []
  on('session.send', (_, e) => {
    sent.push(`${e.to}: ${e.text}`)
    return { isDelivered: true }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    asked.push(e.text)
    return { text: e.text }
  })
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', () => ({ value: [{ name: '1.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }))
  on('fs.read', () => ({ value: JSON.stringify({ pid: 7, cwd: '/r/.claude/worktrees/e56', name: 'English core', sessionId: 's-7' }) }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('ps ')) return ran('7\n')
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\nbranch refs/heads/main\n\nworktree /r/.claude/worktrees/e56\nbranch refs/heads/claude/e56\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    if (e.argv[0] === 'sh') return e.argv.includes('/r') ? ran('main\t0\t0\t0\t0\t0\n') : ran('claude/e56\t102\t1\t3\t0\t0\n')
    return ran('', 1)
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // The kit fills a person's command; only the name matters to the mod.
  await $.command.run({ command: 'open-work' } as never)
  await new Promise<void>(done => setTimeout(done, 200))

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /102/ }))?.text ?? 'no count').toContain('102')
  // The session stands by its name in the tree under the line; the line says what is going on.
  expect(groupOf((await ui.findAll({ type: 'Text' })).map(t => t.text), /^English core/)).toBe('Idle')
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  // The worktree stands under its session.
  expect(texts.findIndex(t => /^e56/.test(t))).toBeGreaterThan(texts.findIndex(t => /English core/.test(t)))
  expect(texts.findIndex(t => /English core/.test(t))).toBeGreaterThan(-1)
  await ui.press({ key: '/r/.claude/worktrees/e56' })
  // The worktree's own session is asked, not this one.
  await new Promise<void>(done => setTimeout(done, 50))
  expect(sent[0] ?? 'nothing sent').toContain('/r/.claude/worktrees/e56')
  expect(sent[0] ?? '').toContain('Change nothing')
  expect(asked.length).toBe(0)
  expect((await ui.find({ type: 'Text', text: /blinking: working now/ }))?.text).toContain('? asks you')
  expect((await ui.find({ type: 'Text', text: / · checked / }))?.text ?? 'missing').toMatch(/ · checked \d{1,2}:\d\d · \/open-work$/)
  await ui.unmount()
})

test('a branch whose work a newer branch holds says so in the pane', { timeoutMs: 10_000 }, async ($, on) => {
  on('command.register', () => ({ value: { command: 'open-work' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-self' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.list', () => ({ value: [{ name: '1.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }))
  on('fs.read', () => ({ value: JSON.stringify({ pid: 7, cwd: '/r/.claude/worktrees/new', name: 'Neu', sessionId: 's-7' }) }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('ps ')) return ran('7\n')
    if (argv.includes('--git-common-dir')) return ran('/r/.git\n')
    if (argv.includes('worktree list')) return ran('worktree /r\n\nworktree /r/.claude/worktrees/new\n\nworktree /r/.claude/worktrees/old\n\nworktree /r/.claude/worktrees/fence\n')
    if (argv.includes('refs/heads/main')) return ran('abc\n')
    // The old step arrived in the new branch rebased: merging it in changes nothing.
    if (argv.includes('merge-tree --write-tree s4/new s4/old')) return ran('tree-new\n')
    if (argv.includes('rev-parse s4/new^{tree}')) return ran('tree-new\n')
    if (argv.includes('log --no-merges --format=%s main..fix/fence')) return ran('fix(projects): Zaun (§305)\n')
    if (argv.includes('--grep=fix(projects): Zaun (§305)')) return ran('85312b4 fix(projects): Zaun (§305)\n')
    if (e.argv[0] === 'sh') {
      if (e.argv.includes('/r/.claude/worktrees/new')) return ran('s4/new\t0\t0\t9\t0\t0\t0\tNeu\n')
      if (e.argv.includes('/r/.claude/worktrees/fence')) return ran('fix/fence\t0\t0\t1\t0\t0\t0\tFence\n')
      if (e.argv.includes('/r/.claude/worktrees/old')) return ran('s4/old\t0\t0\t4\t0\t0\t0\tAlt\n')
      return ran('main\t0\t0\t0\t0\t0\t0\t\n')
    }
    return ran('', 1)
  })

  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  // Nothing runs before the person asks for the pane.
  await $.command.run({ command: 'open-work', args: '' } as never)
  await new Promise<void>(done => setTimeout(done, 300))
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 100 }, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /s4\/new, can go/ }))?.text ?? 'missing').toContain('in s4/new, can go')
  // A fix that went to main through a queue: a new commit there with the same message.
  expect((await ui.find({ type: 'Text', text: /as 85312b4 in main/ }))?.text ?? 'missing').toContain('same commit message as 85312b4 in main, compare before removing')
  await ui.unmount()
})
