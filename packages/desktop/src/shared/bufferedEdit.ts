import {
  BUFFERED_PAGE_END, LARGE_FILE_RECOVERY_CHARS, LARGE_FILE_SEARCH_CHARS,
  type BufferedEditCommand, type BufferedEditResult, type BufferedTextRange, type LargeFilePage
} from './largeFile'
import { applyMarkdownEdits, pageTextEdit, rawMarkdownOffset, type MarkdownEdit } from './markdownEdits'
import { DocumentSearchScanner } from './documentSearch'

type ReadPage = (index: number) => Promise<LargeFilePage> | LargeFilePage
type PageExtent = { index: number; start: number; end: number }
type WorkingPage = { base: LargeFilePage; text: string; edits: MarkdownEdit[]; size: number }

export async function prepareBufferedEdit(
  command: BufferedEditCommand, count: number, read: ReadPage, draft: ReadonlyMap<number, MarkdownEdit>,
  extents: readonly PageExtent[], byteLength: (text: string) => number, signal: AbortSignal
): Promise<BufferedEditResult> {
  const replacement = command.kind === 'source-edits' ? '' : command.replacement
  if (typeof replacement !== 'string' || !replacement.isWellFormed() || replacement.length > LARGE_FILE_RECOVERY_CHARS)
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
    if (page.size > Math.max(page.text.length, LARGE_FILE_RECOVERY_CHARS)) return false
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
      index, offset, normalizedOffset: prefix.replace(/\r\n?/g, '\n').length,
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
    // 跨页匹配可能延迟到下一页才确认，因此缓存最近两页，更早的页面只保留结束偏移。
    const recent = new Map<number, WorkingPage>()
    const scannedEnds: number[] = []
    async function* edits(): AsyncGenerator<MarkdownEdit> {
      const scanner = new DocumentSearchScanner({ query, caseSensitive, wholeWord, regexp: false },
        { index: 0, start: 0, context: 0 })
      for (let index = 0; index < count; index++) {
        const page = await load(index)
        recent.delete(index - 2)
        recent.set(index, page)
        const text = page.text.replace(/\r\n?/g, '\n')
        scannedEnds.push((scannedEnds[index - 1] ?? 0) + text.length)
        const pending: MarkdownEdit[] = []
        scanner.scan(text, index === count - 1, undefined, (start, end) => {
          pending.push({ start, end, text: replacement })
        })
        for (const edit of pending) {
          matched++
          yield edit
        }
      }
    }
    const reuse = (index: number) => {
      const page = recent.get(index)
      if (page) return page
      return load(index)
    }
    for await (const { page, changes } of sourceEditsByPage(count, reuse, edits(), scannedEnds)) {
      for (const edit of changes) {
        const applied = apply(page, edit.start, edit.end, edit.text)
        if (!applied) return { status: 'limit' }
      }
      const collected = collect(page)
      if (!collected) return { status: 'limit' }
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

/** 编辑按顺序应用，每个 CRLF 只需计入一次额外偏移。 */
function forwardOffsets(text: string) {
  let next = text.indexOf('\r\n')
  let shift = 0
  return (offset: number) => {
    while (next >= 0 && next < offset + shift) {
      shift++
      next = text.indexOf('\r\n', next + 2)
    }
    return offset + shift
  }
}

/** 只有替换扫描提供页尾偏移；归档写入仍需返回所有未修改页。 */
export async function* sourceEditsByPage<Page extends { text: string }>(
  count: number, read: (index: number) => Promise<Page> | Page, edits: AsyncIterable<MarkdownEdit>,
  scannedEnds?: readonly number[]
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
      if (scannedEnds && !pending) break
      const scannedEnd = scannedEnds?.[index]
      if (scannedEnd !== undefined && pending && pending.start >= scannedEnd && index < count - 1) {
        start = scannedEnd
        continue
      }
      const page = await read(index)
      const end = scannedEnd ?? start + page.text.replace(/\r\n?/g, '\n').length
      const rawOffset = forwardOffsets(page.text)
      const changes: MarkdownEdit[] = []
      while (pending && (pending.start < end || pending.start === end && index === count - 1)) {
        const left = rawOffset(Math.max(0, pending.start - start))
        const right = rawOffset(Math.min(end, pending.end) - start)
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
