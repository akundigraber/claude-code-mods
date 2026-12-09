import { expect, test } from 'claude-code/testing'

import { folderName, testsOfText } from '../hooks/live'

// 9.12.: a suite of node (4125 tests, 55 failed) ran for two hours and the pane showed nothing: only pytest was read.
const SPEC = '✔ the list (2.1ms)\n✖ the card (4.6ms)\nℹ tests 4125\nℹ suites 0\nℹ pass 4065\nℹ fail 55\nℹ cancelled 0\nℹ skipped 5\nℹ todo 0\nℹ duration_ms 6390961.1\n'

test('node --test closes with its counts: said like pytest, failed when one failed', async () => {
  expect(testsOfText(SPEC, 1)).toEqual({ result: '4065 passed, 55 failed, 5 skipped', failed: true, at: 1 })
  expect(testsOfText(SPEC.replace('ℹ fail 55', 'ℹ fail 0'), 1)).toEqual({ result: '4065 passed, 5 skipped', failed: false, at: 1 })
  // tap, as node writes it into a file in older versions
  expect(testsOfText('ok 1 - a\n# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n', 2)).toEqual({ result: '3 passed', failed: false, at: 2 })
  // a cancelled test is no pass
  expect(testsOfText('ℹ pass 9\nℹ fail 0\nℹ cancelled 1\n', 3)?.failed).toBe(true)
})

test('the newest run wins: a second run of node after the first, and node after pytest or pytest after node', async () => {
  expect(testsOfText(`${SPEC}\nℹ pass 55\nℹ fail 0\n`, 1)?.result).toBe('55 passed')
  expect(testsOfText(`= 9 passed, 2 failed in 3.1s =\n${SPEC}`, 1)?.result).toBe('4065 passed, 55 failed, 5 skipped')
  expect(testsOfText(`${SPEC}\n= 9 passed in 3.1s =`, 1)?.result).toBe('9 passed')
  expect(testsOfText(`${SPEC}\n.... [ 40%]`, 1)).toEqual({ percent: 40, at: 1 })
})

test('half a run of node is nothing yet, and pytest reads as before', async () => {
  expect(testsOfText('✔ the list (2.1ms)\nℹ tests 12\nℹ pass 12\n', 1)).toBeUndefined()
  expect(testsOfText('........ [ 97%]', 1)).toEqual({ percent: 97, at: 1 })
  expect(testsOfText('= 9120 passed, 2 failed, 40 warnings in 312.5s =', 1)?.result).toBe('9120 passed, 2 failed, 40 warnings')
})

test('a folder is named as Claude Code names it: every character but a letter or a digit a dash', async () => {
  expect(folderName('/Users/ak/Library/Application Support/Claude/x_y.z')).toBe('-Users-ak-Library-Application-Support-Claude-x-y-z')
  expect(folderName('/Users/ak/GIT/ai-os/.claude/worktrees/a')).toBe('-Users-ak-GIT-ai-os--claude-worktrees-a')
})
