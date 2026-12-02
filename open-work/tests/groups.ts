// The group a line stands in: the nearest status heading above it („── Idle (3) ───“), or 'none'.
export const groupOf = (texts: string[], words: RegExp) => {
  const at = texts.findIndex(t => words.test(t))
  if (at < 0) return 'missing'
  const heading = texts.slice(0, at).findLast(t => /^── .+ \(\d+\) ─/.test(t))
  return heading ? heading.replace(/^── (.+) \(\d+\) ─+$/, '$1') : 'none'
}
