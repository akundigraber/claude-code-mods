import { expect, test } from 'claude-code/testing'

import { plan } from '../hooks/past'

// 15.12.: every pass read each transcript written since in full again (ai-os: 13 GB), and the Mac stayed busy.
const A = '/w/a'
const B = '/w/b'
const kept = { '/t/1.jsonl': { at: 1000, size: 500, folders: A, title: 'one', hits: { [A]: 4 } } }

test('a transcript as it was is not read again', async () => {
  const { base, reads } = plan([{ file: '/t/1.jsonl', at: 1000, size: 500 }], kept, [A], {})
  expect(reads).toEqual([])
  expect(base).toEqual({})
})

test('a transcript written since is read only from where the last search stopped, its hits kept', async () => {
  const { base, reads } = plan([{ file: '/t/1.jsonl', at: 2000, size: 800 }], kept, [A], {})
  expect(reads).toEqual([{ file: '/t/1.jsonl', from: 500, size: 800, folders: [A] }])
  expect(base['/t/1.jsonl']).toEqual({ at: 2000, size: 800, folders: A, title: 'one', hits: { [A]: 4 } })
})

test('a transcript shorter than before is read from its start, its hits counted anew', async () => {
  const { base, reads } = plan([{ file: '/t/1.jsonl', at: 2000, size: 100 }], kept, [A], {})
  expect(reads).toEqual([{ file: '/t/1.jsonl', from: 0, size: 100, folders: [A] }])
  expect(base['/t/1.jsonl']?.hits).toEqual({})
})

test('a new folder is looked for only in transcripts written after it was made', async () => {
  const files = [{ file: '/t/1.jsonl', at: 1000, size: 500 }, { file: '/t/2.jsonl', at: 9000, size: 70 }]
  const { base, reads } = plan(files, kept, [A, B], { [B]: 5000 })
  expect(reads).toEqual([{ file: '/t/2.jsonl', from: 0, size: 70, folders: [A, B] }])
  // the older one counts as searched for B without a read
  expect(base['/t/1.jsonl']?.folders).toBe(`${A}\n${B}`)
})

test('a transcript kept before lengths were gets its length, with no read', async () => {
  const old = { '/t/1.jsonl': { at: 1000, folders: A, title: 'one', hits: { [A]: 4 } } }
  const { base, reads } = plan([{ file: '/t/1.jsonl', at: 1000, size: 500 }], old, [A], {})
  expect(reads).toEqual([])
  expect(base['/t/1.jsonl']?.size).toBe(500)
})
