import {
  BUFFERED_PAGE_END, LARGE_FILE_PAGE_EDIT_CHARS, LARGE_FILE_RECOVERY_CHARS, LARGE_FILE_SEARCH_CHARS,
  type BufferedEditCommand, type BufferedEditResult, type BufferedTextRange, type LargeFilePage
} from './largeFile'
import { applyMarkdownEdits, pageTextEdit, rawMarkdownOffset, type MarkdownEdit } from './markdownEdits'

type ReadPage = (index: number) => Promise<LargeFilePage> | LargeFilePage
type PageExtent = { index: number; start: number; end: number }
type WorkingPage = { base: LargeFilePage; text: string; edits: MarkdownEdit[]; size: number }

export async function prepareBufferedEdit(
  command: BufferedEditCommand, count: number, read: ReadPage, draft: ReadonlyMap<number, MarkdownEdit>,
  extents: readonly PageExtent[], byteLength: (text: string) => number, signal: AbortSignal
): Promise<BufferedEditResult> {
  const replacement = command.kind === 'source-edits' ? '' : command.replacement
  if (typeof replacement !== 'string' || !replacement.isWellFormed() || replacement.length > LARGE_FILE_PAGE_EDIT_CHARS)
    return { status: 'limit' }
  const changes: Extract<BufferedEditResult, { status: 'ready' }>['changes'] = []
  const prior = new Map(extents.map(extent => [extent.index, extent]))
  let payload = 0
  let matched = 0
  const load = async(index: number): Promise<WorkingPage> => {
    signal.throwIfAborted()
    const base = await read(index)
    const edit = draft.get(index)
    const text = edit ? applyMarkdownEdits(base.text, [edit]) : base.text
    return { base, text, edits: [], size: text.length }
  }
  const apply = (page: WorkingPage, start: number, end: number, text: string): boolean => {
    page.size += text.length - (end - start)
    if (page.size > LARGE_FILE_PAGE_EDIT_CHARS) return false
    page.edits.push({ start, end, text })
    return true
  }
  const collect = (page: WorkingPage): boolean => {
    if (!page.edits.length) return true
    const result = applyMarkdownEdits(page.text, page.edits)
    if (result === page.text) return true
    if (!result.isWellFormed()) return false
    const { index, text, startByte } = page.base
    const previous = draft.get(index)
    const edit = pageTextEdit(text, result)
    const extent = prior.get(index)
    let offset = Math.min(previous?.start ?? text.length, edit?.start ?? text.length, extent?.start ?? text.length)
    let end = Math.max(previous?.end ?? 0, edit?.end ?? 0, extent?.end ?? 0)
    // Keep adjacent CR/LF context so the saved format can be applied before or after the edit.
    if (text[offset - 1] === '\r') offset--
    if (text[end] === '\n') end++
    const prefix = text.slice(0, offset)
    const prefixBytes = byteLength(prefix)
    const basis = {
      index, offset, normalizedOffset: prefix.replace(/\r\n/g, '\n').length,
      startByte: startByte + prefixBytes, text: text.slice(offset, end),
      lineEndingShifts: {
        lf: byteLength(prefix.replace(/\r\n?|\n/g, '\n')) - prefixBytes,
        crlf: byteLength(prefix.replace(/\r\n?|\n/g, '\r\n')) - prefixBytes
      }
    }
    const change = { basis, edit }
    payload += JSON.stringify(change).length
    if (payload > LARGE_FILE_RECOVERY_CHARS) return false
    changes.push(change)
    return true
  }

  if (command.kind === 'source-edits') {
    const pending = command.edits
    async function* edits() { yield* pending }
    for await (const { page, changes } of sourceEditsByPage(count, load, edits())) {
      for (const edit of changes) {
        if (!apply(page, edit.start, edit.end, edit.text)) return { status: 'limit' }
      }
      if (!collect(page)) return { status: 'limit' }
    }
    matched = pending.length

  } else if (command.kind === 'range') {
    const { start, end } = command.range
    validateRange(command.range, count)
    for (let index = start.page; index <= end.page; index++) {
      const page = await load(index)
      const from = index === start.page ? selectionOffset(page.text, start.offset) : 0
      const to = index === end.page ? selectionOffset(page.text, end.offset) : page.text.length
      if (from > to || to > page.text.length) throw new Error('The selection is outside the document')
      if (!apply(page, from, to, index === start.page ? replacement : '') || !collect(page)) return { status: 'limit' }
    }
    matched = Number(changes.length > 0)
  } else {
    const { query, caseSensitive, wholeWord } = command
    if (typeof query !== 'string' || !query.length || query.length > LARGE_FILE_SEARCH_CHARS || !query.isWellFormed())
      throw new Error('Invalid replacement query')
    const literal = query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
    const pattern = new RegExp(wholeWord ? '\\b' + literal + '\\b' : literal, caseSensitive ? 'gu' : 'giu')
    const pending = new Map<number, WorkingPage>()
    let preceding = ''
    for (let index = 0; index < count; index++) {
      const page = pending.get(index) ?? await load(index)
      let suffix = ''
      for (let next = index + 1; page.text && next < count && suffix.length <= query.length; next++) {
        const following = pending.get(next) ?? await load(next)
        pending.set(next, following)
        suffix += following.text.slice(0, query.length + 1 - suffix.length)
      }

      pattern.lastIndex = preceding.length + (page.edits.at(-1)?.end ?? 0)
      const input = preceding + page.text + suffix
      for (let match = pattern.exec(input); match; match = pattern.exec(input)) {
        const start = match.index - preceding.length
        if (start >= page.text.length) break
        const end = start + match[0].length
        if (!apply(page, start, Math.min(end, page.text.length), replacement)) return { status: 'limit' }
        let remaining = end - page.text.length
        for (let next = index + 1; remaining > 0; next++) {
          const following = pending.get(next)
          if (!following) throw new Error('Invalid match range')
          const consumed = Math.min(remaining, following.text.length)
          if (!apply(following, 0, consumed, '')) return { status: 'limit' }
          remaining -= consumed
        }
        matched++
      }
      if (page.text) preceding = page.text.slice(-1)
      if (!collect(page)) return { status: 'limit' }
      pending.delete(index)
    }
  }
  signal.throwIfAborted()
  return { status: 'ready', changes, count: matched }
}

export function selectionOffset(text: string, offset: number): number {
  return offset === BUFFERED_PAGE_END ? text.length : rawMarkdownOffset(text, offset)
}

export async function readBufferedTextRange(
  range: BufferedTextRange, count: number, read: (page: number) => Promise<string> | string, maxUnits: number
): Promise<string | null> {
  const parts: string[] = []
  let units = 0
  for await (const text of streamBufferedTextRange(range, count, read)) {
    units += text.length
    if (units > maxUnits) return null
    parts.push(text)
  }
  return parts.join('')
}

export async function* streamBufferedTextRange(
  range: BufferedTextRange, count: number, read: (page: number) => Promise<string> | string
): AsyncGenerator<string> {
  validateRange(range, count)
  for (let index = range.start.page; index <= range.end.page; index++) {
    const text = await read(index)
    const start = index === range.start.page ? selectionOffset(text, range.start.offset) : 0
    const end = index === range.end.page ? selectionOffset(text, range.end.offset) : text.length
    if (start > end || end > text.length) throw new Error('The selection is outside the document')
    yield text.slice(start, end)
  }
}

export function validateRange(range: BufferedTextRange, count: number): void {
  const { start, end } = range
  if (!Number.isSafeInteger(start.page) || !Number.isSafeInteger(end.page) || start.page < 0 || end.page >= count ||
    !Number.isSafeInteger(start.offset) || !Number.isSafeInteger(end.offset) || start.offset < 0 || end.offset < 0 ||
    start.page > end.page || start.page === end.page && start.offset > end.offset)
    throw new Error('Invalid document selection')
}
export async function* sourceEditsByPage<Page extends { text: string }>(
  count: number, read: (index: number) => Promise<Page> | Page, edits: AsyncIterable<MarkdownEdit>
): AsyncGenerator<{ page: Page; changes: MarkdownEdit[] }> {
  const iterator = edits[Symbol.asyncIterator]()
  let previousEnd = 0
  const nextEdit = async(): Promise<MarkdownEdit | undefined> => {
    const next = await iterator.next()
    if (next.done) return
    const edit = next.value
    if (!Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.end) || edit.start < previousEnd ||
      edit.end < edit.start || typeof edit.text !== 'string' || !edit.text.isWellFormed())
      throw new Error('Invalid document edit coordinates')
    previousEnd = edit.end
    return edit
  }
  try {
    let pending = await nextEdit()
    let start = 0
    for (let index = 0; index < count; index++) {
      const page = await read(index)
      const end = start + page.text.replace(/\r\n/g, '\n').length
      const changes: MarkdownEdit[] = []
      while (pending && (pending.start < end || pending.start === end && index === count - 1)) {
        const left = rawMarkdownOffset(page.text, Math.max(0, pending.start - start))
        const right = rawMarkdownOffset(page.text, Math.min(end, pending.end) - start)
        changes.push({ start: left, end: right, text: pending.start >= start ? pending.text : '' })
        if (pending.end > end) break
        pending = await nextEdit()
      }
      yield { page, changes }
      start = end
    }
    if (pending) throw new Error('A document edit extends beyond the source')
  } finally {
    await iterator.return?.()
  }
}
