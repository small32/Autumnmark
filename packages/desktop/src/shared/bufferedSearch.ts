import { LARGE_FILE_SEARCH_CHARS, type LargeFileMatch } from './largeFile'

/** A match may start in a preceding page. Carry only the suffix a future match can include. */
export async function findBufferedText(
  query: string, caseSensitive: boolean, startPage: number, startOffset: number, count: number,
  readPage: (page: number) => Promise<string> | string, signal: AbortSignal
): Promise<LargeFileMatch | null> {
  if (typeof query !== 'string' || !query.length || query.length > LARGE_FILE_SEARCH_CHARS ||
    !Number.isSafeInteger(startPage) || startPage < 0 || !Number.isSafeInteger(startOffset) || startOffset < 0) return null
  const pattern = caseSensitive ? null : new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'iu')
  const previous: Array<{ page: number; start: number; text: string }> = []
  const overlap = query.length - 1
  for (let page = startPage; page < count; page++) {
    signal.throwIfAborted()
    const start = page === startPage ? startOffset : 0
    const text = (await readPage(page)).slice(start)
    signal.throwIfAborted()
    const prefix = previous.map(part => part.text).join('')
    const combined = prefix + text
    let match = pattern ? combined.search(pattern) : combined.indexOf(query)
    if (match >= 0) {
      for (const part of previous) {
        if (match < part.text.length)
          return { page: part.page, start: part.start + match, end: part.start + Math.min(part.text.length, match + query.length) }
        match -= part.text.length
      }
      return { page, start: start + match, end: start + match + query.length }
    }
    if (!overlap || !text.length) continue
    if (text.length >= overlap) {
      previous.length = 0
      previous.push({ page, start: start + text.length - overlap, text: text.slice(-overlap) })
      continue
    }
    previous.push({ page, start, text })
    let excess = prefix.length + text.length - overlap
    let first = previous[0]
    while (excess > 0 && first.text.length <= excess) {
      excess -= first.text.length
      previous.shift()
      first = previous[0]
    }
    if (excess > 0) {
      first.text = first.text.slice(excess)
      first.start += excess
    }
  }
  return null
}
