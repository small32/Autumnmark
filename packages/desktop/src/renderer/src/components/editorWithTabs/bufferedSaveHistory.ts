import { LARGE_FILE_PAGE_BYTES, type BufferedEditBasis, type BufferedSaveProjection, type LargeFileDraft, type LargeFilePage } from '@shared/largeFile'
import { applyMarkdownEdits, type MarkdownEdit } from '@shared/markdownEdits'
import { pageTextEdit } from './largeFileText'

export type PatchChange = { index: number; before?: MarkdownEdit; after?: MarkdownEdit }
export type PageHistoryEntry = { page: number; changes: PatchChange[] }
export type PageHistoryBasis = LargeFilePage | BufferedEditBasis
export function historyBasisOffset(page: PageHistoryBasis): number {
  return 'offset' in page ? page.offset : 0
}

export function applyHistoryBasis(page: PageHistoryBasis, edit?: MarkdownEdit): string {
  if (!edit) return page.text
  const offset = historyBasisOffset(page)
  return applyMarkdownEdits(page.text, [{ ...edit, start: edit.start - offset, end: edit.end - offset }])
}

type PageProjection = Map<number, MarkdownEdit>
type PageHistory = { undo: PageHistoryEntry[]; redo: PageHistoryEntry[]; pages: Map<number, PageHistoryBasis> }

const utf8 = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const gbkWidth = (unit: number): number => unit < 0x80 || unit === 0x20ac ? 1 : 2

/** Reanchors live undo history using the saved byte ranges of its affected pages. */
export async function rebaseSavedPageHistory(
  history: PageHistory,
  projection: BufferedSaveProjection,
  version: string,
  encoding: { encoding: string; isBom?: boolean },
  loadWindow: (index: number) => Promise<LargeFilePage[]>,
  measure?: (text: string, byteOffset?: number) => Promise<number> | number
): Promise<PageHistory> {
  const savedDraft = projection.savedDraft ? JSON.parse(projection.savedDraft) as LargeFileDraft : undefined
  return rebasePageHistory(history, projection, new Map(savedDraft?.pages), version, encoding, loadWindow, measure)
}

export function rebaseMemoryPageHistory(
  history: PageHistory, edits: ReadonlyMap<number, MarkdownEdit>, version: string,
  loadWindow: (index: number) => LargeFilePage[]
): Promise<PageHistory> {
  const pageShifts: BufferedSaveProjection['pageShifts'] = [...edits].sort(([a], [b]) => a - b)
    .map(([page, edit]) => [page, edit.text.length - (edit.end - edit.start)])
  return rebasePageHistory(history, { pageShifts }, edits, version, { encoding: 'utf16-units' }, loadWindow)
}

async function rebasePageHistory(
  history: PageHistory,
  projection: Pick<BufferedSaveProjection, 'pageShifts' | 'lineEnding'>,
  savedEdits: ReadonlyMap<number, MarkdownEdit>,
  version: string,
  encoding: { encoding: string; isBom?: boolean },
  loadWindow: (index: number) => Promise<LargeFilePage[]> | LargeFilePage[],
  measure?: (text: string, byteOffset?: number) => Promise<number> | number
): Promise<PageHistory> {
  const codec = encoding.encoding.toLowerCase().replace(/[-_]/g, '')
  const width = codec === 'utf16le' || codec === 'utf16be' ? 2 :
    codec === 'cp1252' || codec === 'windows1252' || codec === 'utf16units' ? 1 : 0
  const bom = encoding.isBom ? (width || 3) : 0
  const byteLength = (text: string): number | Promise<number> => {
    if (width) return width * text.length
    if (codec === 'utf8') return utf8.encode(text).byteLength
    if (codec !== 'gbk') {
      if (!measure) throw new Error('The saved document codec is unavailable')
      return measure(text)
    }
    let bytes = 0
    for (let unit = 0; unit < text.length; unit++) bytes += gbkWidth(text.charCodeAt(unit))
    return bytes
  }
  const pages = new Map<number, LargeFilePage>()
  const variants = new Map<number, Map<MarkdownEdit | undefined, PageProjection>>()
  const withSavedFormat = (text: string): string => {
    if (!projection.lineEnding) return text
    if (text.endsWith('\r')) throw new Error('The old undo range spans a converted line ending')
    return text.replace(/\r\n?|\n/g, projection.lineEnding === 'crlf' ? '\r\n' : '\n')
  }

  const loadPages = async(index: number): Promise<LargeFilePage[]> => {
    const loaded = await loadWindow(index)
    if (!loaded.length || loaded.some(page => page.version !== version))
      throw new Error('The saved Markdown version is no longer available')
    for (const page of loaded) pages.set(page.index, page)
    return loaded
  }

  const locate = async(absolute: number): Promise<LargeFilePage> => {
    const contains = (page: LargeFilePage) => page.startByte <= absolute &&
      (absolute < page.endByte || page.index === page.count - 1 && absolute === page.endByte)
    const nominal = Math.floor((absolute - bom) / LARGE_FILE_PAGE_BYTES)
    for (const index of [nominal - 1, nominal, nominal + 1]) {
      const page = pages.get(index)
      if (page && contains(page)) return page
    }
    const loaded = await loadPages(Math.max(0, nominal))
    const page = loaded.find(contains)
    if (!page) throw new Error('The saved Markdown page does not cover the edit')
    return page
  }

  const charOffset = (page: LargeFilePage, absolute: number): number | Promise<number> => {
    if (absolute === page.startByte) return 0
    if (absolute === page.endByte) return page.text.length
    const offset = absolute - page.startByte
    if (width) return offset / width
    if (codec === 'utf8') return utf8Decoder.decode(utf8.encode(page.text).subarray(0, offset)).length
    if (codec !== 'gbk') {
      if (!measure) throw new Error('The saved document codec is unavailable')
      return measure(page.text, offset)
    }
    let bytes = 0
    let unit = 0
    while (bytes < offset && unit < page.text.length) bytes += gbkWidth(page.text.charCodeAt(unit++))
    if (bytes !== offset) throw new Error('A saved undo range splits a GBK character')
    return unit
  }

  const project = async(index: number, edit: MarkdownEdit | undefined): Promise<PageProjection> => {
    const cached = variants.get(index) ?? new Map()
    const match = cached.get(edit)
    if (match) return match
    const page = history.pages.get(index)
    if (!page) throw new Error('The source page for Markdown undo is no longer available')
    const before = savedEdits.get(index)
    const saved = withSavedFormat(applyHistoryBasis(page, before))
    const target = withSavedFormat(applyHistoryBasis(page, edit))
    const diff = pageTextEdit(saved, target)
    const projected: PageProjection = new Map()
    if (diff) {
      let shift = 0
      for (const [from, delta] of projection.pageShifts) {
        if (from >= index) break
        shift += delta
      }
      const lineEndingShift = 'lineEndingShifts' in page && projection.lineEnding ? page.lineEndingShifts[projection.lineEnding] : 0
      const base = page.startByte + shift + lineEndingShift
      const start = base + await byteLength(saved.slice(0, diff.start))
      const end = base + await byteLength(saved.slice(0, diff.end))
      let current = await locate(start)
      projected.set(current.index, {
        start: await charOffset(current, start),
        end: await charOffset(current, Math.min(end, current.endByte)),
        text: diff.text
      })
      while (current.endByte < end) {
        const index = current.index + 1
        const next = pages.get(index) ?? (await loadPages(index)).find(page => page.index === index)
        if (!next) throw new Error('The saved Markdown range extends beyond the document')
        projected.set(index, { start: 0, end: await charOffset(next, Math.min(end, next.endByte)), text: '' })
        current = next
      }
    }
    cached.set(edit, projected)
    variants.set(index, cached)
    return projected
  }

  const walk = async(entries: PageHistoryEntry[], redo: boolean): Promise<PageHistoryEntry[]> => {
    const projectedEntries: PageHistoryEntry[] = []
    const currentByOldPage = new Map<number, PageProjection>()
    const patches = new Map<number, MarkdownEdit>()
    for (let item = entries.length - 1; item >= 0; item--) {
      const changed = new Set<number>()
      for (const change of entries[item].changes) {
        const previous = currentByOldPage.get(change.index)
        const next = await project(change.index, redo ? change.after : change.before)
        if (previous) for (const page of previous.keys()) changed.add(page)
        for (const page of next.keys()) changed.add(page)
        if (next.size) currentByOldPage.set(change.index, next)
        else currentByOldPage.delete(change.index)
      }
      const changes: PatchChange[] = []
      const fragments = [...currentByOldPage].sort(([a], [b]) => a - b)
      for (const index of changed) {
        const page = pages.get(index)
        if (!page) throw new Error('The saved Markdown page did not load')
        const before = patches.get(index)
        const edits = fragments.flatMap(([, projection]) => {
          const edit = projection.get(index)
          return edit ? [edit] : []
        })
        const text = applyMarkdownEdits(page.text, edits)
        const after = pageTextEdit(page.text, text)
        if (after) patches.set(index, after)
        else patches.delete(index)
        if (before?.start === after?.start && before?.end === after?.end && before?.text === after?.text) continue
        changes.push(redo ? { index, before, after } : { index, before: after, after: before })
      }
      if (changes.length) projectedEntries.push({ page: changes[0].index, changes })
    }
    return projectedEntries.reverse()
  }

  const undo = await walk(history.undo, false)
  const redo = await walk(history.redo, true)
  const affected = new Set([...undo, ...redo].flatMap(entry => entry.changes.map(change => change.index)))
  return { undo, redo, pages: new Map([...pages].filter(([index]) => affected.has(index))) }
}
