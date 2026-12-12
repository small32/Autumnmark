import {
  LARGE_FILE_PAGE_BYTES, type BufferedEditCommand, type BufferedMarkdownContext, type BufferedReferenceLookup,
  type BufferedTextRange, type LargeFileMatch, type LargeFilePage
} from '@shared/largeFile'
import { applyMarkdownEdits, changedPageEdits, type MarkdownEdit } from '@shared/markdownEdits'
import { MarkdownContextIndex } from '@shared/markdownContextIndex'
import { findBufferedText } from '@shared/bufferedSearch'
import { prepareBufferedEdit, readBufferedTextRange } from '@shared/bufferedEdit'
import { normalizePageText } from './largeFileText'

/** Memory storage for documents that have no disk baseline yet. */
export class MemoryMarkdownBuffer {
  private readonly _offsets = [0]
  private _patches: ReadonlyMap<number, MarkdownEdit> = new Map()
  private readonly _index = new MarkdownContextIndex()
  private _scan: Promise<void> = Promise.resolve()

  constructor(private readonly _text: string, private readonly _version: string) {
    const length = _text.length
    for (let offset = LARGE_FILE_PAGE_BYTES; offset + 2048 < length; offset += LARGE_FILE_PAGE_BYTES) {
      const lookahead = _text.slice(offset, offset + 2048).indexOf('\n')
      const code = _text.charCodeAt(offset)
      const boundary = _text[offset - 1] === '\n' ? offset :
        lookahead >= 0 ? offset + lookahead + 1 :
          code >= 0xdc00 && code <= 0xdfff ? offset + 1 : offset
      this._offsets.push(boundary)
    }
    this._offsets.push(length)
  }

  private _raw(index: number): string {
    return this._text.slice(this._offsets[index], this._offsets[index + 1])
  }

  private _pageText(index: number, edits: ReadonlyMap<number, MarkdownEdit>): string {
    const edit = edits.get(index)
    const text = this._raw(index)
    return edit ? applyMarkdownEdits(text, [edit]) : text
  }

  window(index: number): LargeFilePage[] {
    const count = this._offsets.length - 1
    const center = Math.min(index, count - 1)
    const first = Math.max(0, center - 1)
    return this.pages(first, center - first + 2)
  }

  pages(first: number, length: number): LargeFilePage[] {
    const count = this._offsets.length - 1
    const pages: LargeFilePage[] = []
    for (let item = first; item < Math.min(count, first + length); item++) {
      // At the host boundary these coordinates are opaque; the memory source uses UTF-16.
      pages.push({
        index: item, count, text: this._raw(item), version: this._version,
        sizeBytes: this._text.length, startByte: this._offsets[item], endByte: this._offsets[item + 1]
      })
    }
    return pages
  }

  prepareEdit(command: BufferedEditCommand, edits: ReadonlyMap<number, MarkdownEdit>,
    extents: Array<{ index: number; start: number; end: number }>, signal: AbortSignal) {
    return prepareBufferedEdit(command, this._offsets.length - 1, async index => {
      if (index % 8 === 7) await new Promise<void>(resolve => setTimeout(resolve, 0))
      return {
        index, count: this._offsets.length - 1, text: this._raw(index), version: this._version,
        sizeBytes: this._text.length, startByte: this._offsets[index], endByte: this._offsets[index + 1]
      }
    }, edits, extents, text => text.length, signal)
  }

  readRange(range: BufferedTextRange, edits: ReadonlyMap<number, MarkdownEdit>, maxUnits?: number) {
    return readBufferedTextRange(range, this._offsets.length - 1, page => this._pageText(page, edits), maxUnits ?? (this._text.length +
      [...edits.values()].reduce((length, edit) => length + edit.text.length, 0)))
  }

  snapshot(edits: ReadonlyMap<number, MarkdownEdit>): string {
    if (!edits.size) return this._text
    return applyMarkdownEdits(this._text, [...edits].sort(([a], [b]) => a - b).map(([page, edit]) => ({
      start: this._offsets[page] + edit.start, end: this._offsets[page] + edit.end, text: edit.text
    })))
  }

  /** The new buffer contains the edited text with the tab's trailing newline policy applied. */
  firstReflowedPage(next: MemoryMarkdownBuffer, edits: ReadonlyMap<number, MarkdownEdit>): number | undefined {
    let shift = 0
    const count = Math.min(this._offsets.length, next._offsets.length) - 1
    for (let page = 0; page < count; page++) {
      const edit = edits.get(page)
      if (edit) shift += edit.text.length - (edit.end - edit.start)
      if (this._offsets[page + 1] + shift !== next._offsets[page + 1]) return page
    }
    if (this._offsets.length !== next._offsets.length) return count - 1
  }

  context(
    first: number, last: number, labels: string[], edits: ReadonlyMap<number, MarkdownEdit>,
    signal?: AbortSignal, references: BufferedReferenceLookup = 'complete'
  ): Promise<BufferedMarkdownContext> {
    const count = this._offsets.length - 1
    const limit = Math.min(count, last + 2)
    return this._scanSyntax(edits, index => index.pagesIndexed < limit || index.needsMediaLookahead(last) ||
      (references === 'complete' && !index.hasDefinitions(labels)), index => index.context(first, last, labels, count), signal)
  }

  footnote(identifier: string, edits: ReadonlyMap<number, MarkdownEdit>) {
    return this._scanSyntax(edits, index => !index.footnote(identifier), index => index.footnote(identifier) ?? null)
  }

  private _rebaseSyntax(edits: ReadonlyMap<number, MarkdownEdit>): void {
    if (edits !== this._patches) {
      let first = Number.POSITIVE_INFINITY
      let last = -1
      for (const page of changedPageEdits(this._patches, edits)) {
        first = Math.min(first, page)
        last = Math.max(last, page)
      }
      if (last >= 0) this._index.invalidateFrom(first, last)
      this._patches = edits
    }
  }

  private _scanSyntax<T>(
    edits: ReadonlyMap<number, MarkdownEdit>, needsPage: (index: MarkdownContextIndex) => boolean,
    read: (index: MarkdownContextIndex) => T, signal?: AbortSignal
  ): Promise<T> {
    const operation = this._scan.then(async() => {
      signal?.throwIfAborted()
      this._rebaseSyntax(edits)
      const index = this._index
      const count = this._offsets.length - 1
      while (index.pagesIndexed < count && needsPage(index)) {
        signal?.throwIfAborted()
        const page = index.pagesIndexed
        index.addPage(normalizePageText(this._pageText(page, edits)), page === count - 1)
        if (index.canReuseSuffix()) index.reuseSuffix()
        if (page % 8 === 7) await new Promise(resolve => setTimeout(resolve, 0))
      }
      signal?.throwIfAborted()
      return read(index)
    })
    this._scan = operation.then(() => {}, () => {})
    return operation
  }

  find(
    query: string, fromPage: number, caseSensitive: boolean, edits: ReadonlyMap<number, MarkdownEdit>,
    signal = new AbortController().signal, fromOffset = 0
  ): Promise<LargeFileMatch | null> {
    return findBufferedText(query, caseSensitive, fromPage, fromOffset, this._offsets.length - 1, async page => {
      if (page % 8 === 7) await new Promise<void>(resolve => setTimeout(resolve, 0))
      return normalizePageText(this._pageText(page, edits))
    }, signal)
  }
}
