/** Keep two trailing blocks so a marker in the next batch can still alter their structure. */
export function completedMarkdownBlocks(offsets: Array<number | null>, length: number): { index: number; offset: number } | null {
  let boundaries = 0
  let next = length
  for (let index = offsets.length - 1; index >= 0; index--) {
    const offset = offsets[index]
    if (offset != null && offset < next) {
      next = offset
      if (++boundaries === 2) return index > 0 && offset > 0 ? { index, offset } : null
    }
  }
  return null
}
