import isEqual from 'lodash/isEqual'
import { LARGE_FILE_MEDIA_LOOKAHEAD_PAGES, type BufferedFootnote, type BufferedMarkdownContext } from './largeFile'
import { parseReferenceDefinition } from '@muyajs/core/inline/referenceDefinitions'
import { normalizeReferenceLabel } from '@muyajs/core/inline/referenceLabel'
import getFrontMatterInfo from '@muyajs/core/utils/marked/frontMatter'
import { parseMarkdownWithSourceOffsets } from '@muyajs/core/state/markdownToState'
import { projectMarkdownMedia } from '@muyajs/core/state/mediaProjection'
import { lexSourceBlocks } from '@muyajs/core/utils/marked/lexBlock'
import type { BufferedTextPosition } from './largeFile'

type OutlineLineKind = 'root' | 'boundary' | 'container'
type OutlineLine = (line: string, position: BufferedTextPosition, kind: OutlineLineKind) => void

// 分页边界只依赖块类型和正文行数，无需构建可编辑单元格。
function tableRows(input: string): number | undefined {
  const markdown = input.replace(/\r\n?/g, '\n')
  const source = projectMarkdownMedia(markdown)?.markdown ?? markdown
  const first = lexSourceBlocks(source).tokens[0]
  return first?.type === 'table' ? first.rows.length : undefined
}

interface Fence {
  marker: string
  length: number
  opening: string
  quoteDepth: number
  start: BufferedTextPosition
  bodyStart: BufferedTextPosition
}

export function splitQuotePrefix(line: string, limit = Number.POSITIVE_INFINITY): { depth: number; text: string } {
  let depth = 0
  let offset = 0
  while (depth < limit) {
    const marker = /^ {0,3}>[ \t]?/.exec(line.slice(offset))
    if (!marker) break
    offset += marker[0].length
    depth++
  }
  return { depth, text: line.slice(offset) }
}

interface ScanCheckpoint {
  fence: Fence | null
  math: boolean
  htmlTail: string
  htmlClosed: boolean
  htmlEnd: string | null
  htmlUntilBlank: boolean
  mayDefine: boolean
  insideList: boolean
  tablePrefix: string | null
  tableHeader: { line: string; page: number } | undefined
  pendingLine: string
  partialLinePage: number
  partialLineOffset: number
  lineTooLong: boolean
  mediaStartPage: number | undefined
  definitionCount: number
  ordered: OrderedContinuation | undefined
  footnoteCount: number
  listParents: ListParent[]
}

type OrderedContinuation = { delimiter: string; next: number; blank: boolean; quoteDepth: number; contentIndent: number; page: number }
type ListParent = { opening: string; indent: number; markerIndent: number; blank: boolean }
type PageContext = {
  fence: string | null; fenceStart?: BufferedTextPosition; fenceBodyStart?: BufferedTextPosition; table: string | null; orderedListStart?: number; orderedListQuoteDepth?: number; orderedListOffset?: number
  openingList?: string; mediaStartPage?: number
}
type Definition = { line: string; page: number }
type ContextSuffix = {
  start: number
  changedThrough: number
  pages: PageContext[]
  checkpoints: ScanCheckpoint[]
  definitions: Array<[string, Definition]>
  footnotes: Array<[string, BufferedFootnote]>
  end: ScanCheckpoint
}

export const MARKDOWN_CONTEXT_CHECKPOINT_PAGES = 16
const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/
const mathLine = /^ {0,3}\$\$[ \t]*$/
const thematicBreak = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/
const blankLine = /^[ \t]*$/
const tableDelimiter = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const listMarker = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/
const orderedMarker = /^( {0,3})(\d{1,9})([.)])([ \t]+|$)/
const explicitListMarker = /^( *)(?:\d{1,9}[.)]|[*+-])( +)(?=\S|$)/
const footnoteDefinition = /^ {0,3}\[\^([^^[\]\s]+)\]:[ \t]*(.*)$/
const commentOpeners = [
  ['<!--', '-->'],
  ['<?', '?>'],
  ['<![CDATA[', ']]>']
] as const
const rawTag = /^<(script|pre|style|textarea)(?:\s|>|$)/i
const mediaPayloadAtEnd = /data:(?:image|video)\/[\w.+;=-]+;base64,[a-z\d+/=]*$/i
const mediaPayloadContinuation = /^[a-z\d+/=]*$/i
const blockTag = /^<\/?(?:address|article|aside|base|blockquote|body|caption|center|col|colgroup|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|search|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[\s/>]|$)/i

/** Records prefix context using bounded line storage, including files with individual megabyte-long lines. */
export class MarkdownContextIndex {
  private _fence: Fence | null = null
  private _math = false
  private _htmlTail = ''
  private _htmlClosed = false
  private _htmlEnd: string | null = null
  private _htmlUntilBlank = false
  private _mayDefine = true
  private _insideList = false
  private _ordered: OrderedContinuation | undefined
  private _listParents: ListParent[] = []
  private _tablePrefix: string | null = null
  private _tableHeader: { line: string; page: number } | undefined
  private _pendingLine = ''
  private _partialLinePage = 0
  private _partialLineOffset = 0
  private _lineTooLong = false
  private _mediaStartPage: number | undefined
  private readonly _checkpoints: PageContext[] = []
  private readonly _resumePoints: ScanCheckpoint[] = []
  private readonly _definitions = new Map<string, Definition>()
  private readonly _definitionOrder: string[] = []
  private readonly _footnotes = new Map<string, BufferedFootnote>()
  private readonly _footnoteOrder: string[] = []
  private _suffix: ContextSuffix | undefined

  constructor(private readonly _outlineLine?: OutlineLine, private readonly _frontMatter = true, private readonly _texMathDollars = true) {}

  get pagesIndexed(): number {
    return this._checkpoints.length
  }

  get retainedPageCount(): number | undefined {
    const suffix = this._suffix
    if (suffix) return suffix.start + suffix.pages.length
  }

  get activeFence(): { opening: string; start: BufferedTextPosition; bodyStart: BufferedTextPosition } | undefined {
    return this._fence ? { opening: this._fence.opening, start: this._fence.start, bodyStart: this._fence.bodyStart } : undefined
  }

  seedOpeningFence(opening: string, start: BufferedTextPosition, bodyStart: BufferedTextPosition): void {
    const quote = splitQuotePrefix(opening)
    const match = fenceLine.exec(quote.text)
    if (!match || (match[1][0] === '`' && match[2].includes('`'))) return
    this._fence = { marker: match[1][0], length: match[1].length, opening, quoteDepth: quote.depth, start, bodyStart }
  }

  addPage(text: string, final = false, pageIndex = this.pagesIndexed): void {
    const page = this.pagesIndexed
    if (page % MARKDOWN_CONTEXT_CHECKPOINT_PAGES === 0) this._resumePoints.push(this._scanCheckpoint())
    this._checkpoints.push({
      fence: this._fence?.opening ?? null,
      fenceStart: this._fence?.start,
      fenceBodyStart: this._fence?.bodyStart,
      table: this._tablePrefix,
      mediaStartPage: this._mediaStartPage
    })
    const originalLength = text.length
    if (page === 0 && this._frontMatter) text = getFrontMatterInfo(text).src
    const frontMatterLength = originalLength - text.length
    const startsLine = !this._pendingLine && !this._lineTooLong
    let start = 0
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', start)) {
      this._appendLine(text.slice(start, end), pageIndex, start + frontMatterLength)
      this._finishLine(startsLine && start === 0, page, { page: pageIndex, offset: end + 1 + frontMatterLength })
      start = end + 1
    }
    if (start < text.length) {
      const tail = text.slice(start)
      const continued = this._mediaStartPage !== undefined && mediaPayloadContinuation.test(tail)
      const opening = !this._fence && mediaPayloadAtEnd.test(this._pendingLine + tail)
      this._appendLine(tail, pageIndex, start + frontMatterLength)
      this._mediaStartPage = continued || opening ? this._partialLinePage : undefined
    }
    if (final && (this._pendingLine || this._lineTooLong))
      this._finishLine(startsLine && start === 0, page, { page: pageIndex, offset: originalLength })
    if (this._suffix && this.pagesIndexed >= this._suffix.start + this._suffix.pages.length) this._suffix = undefined
  }

  invalidateFrom(page: number, changedThrough?: number): void {
    const suffix = this._suffix
    this._suffix = undefined
    if (page >= this.pagesIndexed) {
      if (suffix && changedThrough !== undefined) {
        suffix.changedThrough = Math.max(suffix.changedThrough, changedThrough)
        this._suffix = suffix
      }
      return
    }
    const index = Math.floor(page / MARKDOWN_CONTEXT_CHECKPOINT_PAGES)
    const start = index * MARKDOWN_CONTEXT_CHECKPOINT_PAGES
    const point = this._resumePoints[index]
    const end = this._scanCheckpoint()
    const pages = this._checkpoints.splice(start)
    const checkpoints = this._resumePoints.splice(index)
    const definitions = this._removeEntries(this._definitions, this._definitionOrder, point.definitionCount)
    const footnotes = this._removeEntries(this._footnotes, this._footnoteOrder, point.footnoteCount)
    if (changedThrough !== undefined) {
      // Repeated typing can interrupt a rescan before it has caught up to the old index.
      if (suffix?.start === start) {
        suffix.changedThrough = Math.max(suffix.changedThrough, changedThrough)
        this._suffix = suffix
      } else if (changedThrough < start + pages.length - 1) {
        this._suffix = { start, changedThrough, pages, checkpoints, definitions, footnotes, end }
      }
    }
    this._restoreCheckpoint(point)
  }

  canReuseSuffix(): boolean {
    const suffix = this._suffix
    const page = this.pagesIndexed
    if (!suffix || page <= suffix.changedThrough || page % MARKDOWN_CONTEXT_CHECKPOINT_PAGES) return false
    const point = suffix.checkpoints[(page - suffix.start) / MARKDOWN_CONTEXT_CHECKPOINT_PAGES]
    if (!point || !isEqual(this._scanCheckpoint(), point)) return false
    // A definition emitted before this boundary can change which later duplicate the index keeps.
    const first = suffix.checkpoints[0]
    return this._sameEntries(this._definitions, this._definitionOrder, first.definitionCount, suffix.definitions) &&
      this._sameEntries(this._footnotes, this._footnoteOrder, first.footnoteCount, suffix.footnotes)
  }

  reuseSuffix(): void {
    const suffix = this._suffix
    if (!suffix) return
    const start = this.pagesIndexed - suffix.start
    const first = suffix.checkpoints[0]
    for (let i = start; i < suffix.pages.length; i++) this._checkpoints.push(suffix.pages[i])
    for (let i = start / MARKDOWN_CONTEXT_CHECKPOINT_PAGES; i < suffix.checkpoints.length; i++)
      this._resumePoints.push(suffix.checkpoints[i])
    this._restoreEntries(this._definitions, this._definitionOrder, first.definitionCount, suffix.definitions)
    this._restoreEntries(this._footnotes, this._footnoteOrder, first.footnoteCount, suffix.footnotes)
    this._restoreCheckpoint(suffix.end)
    this._suffix = undefined
  }

  private _removeEntries<T>(entries: Map<string, T>, order: string[], start: number): Array<[string, T]> {
    return order.splice(start).map(key => {
      const value = entries.get(key) as T
      entries.delete(key)
      return [key, value]
    })
  }

  private _sameEntries<T>(entries: Map<string, T>, order: string[], start: number, previous: Array<[string, T]>): boolean {
    for (let i = start; i < order.length; i++) {
      const saved = previous[i - start]
      if (!saved || saved[0] !== order[i] || !isEqual(saved[1], entries.get(order[i]))) return false
    }
    return true
  }

  private _restoreEntries<T>(entries: Map<string, T>, order: string[], start: number, previous: Array<[string, T]>): void {
    for (let i = order.length - start; i < previous.length; i++) {
      const [key, value] = previous[i]
      entries.set(key, value)
      order.push(key)
    }
  }

  private _scanCheckpoint(): ScanCheckpoint {
    const hasLine = !!this._pendingLine || this._lineTooLong
    return {
      math: this._math, htmlTail: this._htmlTail, htmlClosed: this._htmlClosed,
      fence: this._fence, htmlEnd: this._htmlEnd, htmlUntilBlank: this._htmlUntilBlank,
      mayDefine: this._mayDefine, insideList: this._insideList, tablePrefix: this._tablePrefix,
      tableHeader: this._tableHeader, pendingLine: this._pendingLine, partialLinePage: hasLine ? this._partialLinePage : 0,
      partialLineOffset: hasLine ? this._partialLineOffset : 0, lineTooLong: this._lineTooLong,
      mediaStartPage: this._mediaStartPage, definitionCount: this._definitionOrder.length,
      ordered: this._ordered, footnoteCount: this._footnoteOrder.length, listParents: this._listParents
    }
  }

  private _restoreCheckpoint(point: ScanCheckpoint): void {
    this._fence = point.fence
    this._math = point.math
    this._htmlTail = point.htmlTail
    this._htmlClosed = point.htmlClosed
    this._htmlEnd = point.htmlEnd
    this._htmlUntilBlank = point.htmlUntilBlank
    this._mayDefine = point.mayDefine
    this._insideList = point.insideList
    this._ordered = point.ordered
    this._listParents = point.listParents
    this._tablePrefix = point.tablePrefix
    this._tableHeader = point.tableHeader
    this._pendingLine = point.pendingLine
    this._partialLinePage = point.partialLinePage
    this._partialLineOffset = point.partialLineOffset
    this._lineTooLong = point.lineTooLong
    this._mediaStartPage = point.mediaStartPage
  }

  hasDefinitions(labels: readonly string[]): boolean {
    return labels.every(label => this._definitions.has(normalizeReferenceLabel(label)))
  }

  footnote(identifier: string): BufferedFootnote | undefined {
    return this._footnotes.get(identifier)
  }

  referenceLines(): string[] {
    return [...this._definitions.values()].map(definition => definition.line)
  }

  needsMediaLookahead(last: number): boolean {
    return this._checkpoints[last + 1]?.mediaStartPage !== undefined && this._mediaStartPage !== undefined &&
      this.pagesIndexed <= last + LARGE_FILE_MEDIA_LOOKAHEAD_PAGES
  }

  context(first: number, last: number, labels: readonly string[], pageCount = this.pagesIndexed): BufferedMarkdownContext {
    const definitionsBefore: string[] = []
    const definitionsAfter: string[] = []
    for (const label of labels) {
      const definition = this._definitions.get(normalizeReferenceLabel(label))
      if (!definition) continue
      if (definition.page < first) definitionsBefore.push(definition.line)
      else if (definition.page > last) definitionsAfter.push(definition.line)
    }
    // These bounds extend the render input while recovery and edits keep their original page coordinates.
    let mediaFirst = first
    for (let opening = this._checkpoints[mediaFirst]?.mediaStartPage; opening !== undefined &&
      opening < mediaFirst && first - opening <= LARGE_FILE_MEDIA_LOOKAHEAD_PAGES;
      opening = this._checkpoints[mediaFirst]?.mediaStartPage) mediaFirst = opening
    let mediaLast = last
    while (mediaLast - last < LARGE_FILE_MEDIA_LOOKAHEAD_PAGES &&
      this._checkpoints[mediaLast + 1]?.mediaStartPage !== undefined) mediaLast++
    return {
      openingFence: this._checkpoints[first]?.fence ?? null,
      openingFenceStart: this._checkpoints[first]?.fenceStart,
      openingFenceBodyStart: this._checkpoints[first]?.fenceBodyStart,
      openingTable: this._checkpoints[first]?.table ?? null,
      orderedListStart: this._checkpoints[first]?.orderedListStart,
      orderedListQuoteDepth: this._checkpoints[first]?.orderedListQuoteDepth,
      orderedListOffset: this._checkpoints[first]?.orderedListOffset,
      openingList: this._checkpoints[first]?.openingList,
      endsInsideFence: last + 1 < this._checkpoints.length ? this._checkpoints[last + 1].fence !== null : !!this._fence,
      ...(mediaFirst < first || mediaLast > last ? { mediaPages: { first: mediaFirst, last: mediaLast } } : {}),
      definitionsBefore, definitionsAfter,
      referencesPending: this.pagesIndexed < pageCount && !this.hasDefinitions(labels) ? true : undefined
    }
  }

  private _appendLine(content: string, page: number, offset: number): void {
    if (this._lineTooLong) {
      this._scanHtmlEnd(content)
      return
    }
    if (!this._pendingLine) {
      this._partialLinePage = page
      this._partialLineOffset = offset
    }
    if (this._pendingLine.length + content.length > 64 * 1024) {
      // 超长结束围栏只需保留足够的标记和一个空白，后续非空白字符仍会使它失效。
      if (this._fence) {
        const line = this._pendingLine + content
        const quote = splitQuotePrefix(line, this._fence.quoteDepth)
        const match = fenceLine.exec(quote.text)
        if (quote.depth === this._fence.quoteDepth && match && match[1][0] === this._fence.marker &&
            match[1].length >= this._fence.length && blankLine.test(match[2])) {
          const prefix = line.slice(0, line.length - match[1].length - match[2].length)
          this._pendingLine = prefix + this._fence.marker.repeat(this._fence.length) + (match[2] ? ' ' : '')
          return
        }
      }
      this._scanHtmlEnd(this._pendingLine)
      this._scanHtmlEnd(content)
      this._pendingLine = ''
      this._lineTooLong = true
      return
    }
    this._pendingLine += content
  }

  private _scanHtmlEnd(content: string): void {
    const end = this._htmlEnd
    if (!end || this._htmlClosed) return
    for (let i = 0; i < content.length; i += 4096) {
      const chunk = this._htmlTail + content.slice(i, i + 4096).toLowerCase()
      if (chunk.includes(end)) {
        this._htmlClosed = true
        return
      }
      this._htmlTail = chunk.slice(Math.max(0, chunk.length - end.length + 1))
    }
  }

  private _finishLine(firstOnPage: boolean, checkpointPage: number, nextLineStart: BufferedTextPosition): void {
    const line = this._pendingLine
    const page = this._partialLinePage
    this._pendingLine = ''
    this._mediaStartPage = undefined
    const tooLong = this._lineTooLong
    this._lineTooLong = false
    if (tooLong) {
      if (this._htmlClosed) this._htmlEnd = null
      this._mayDefine = this._htmlClosed
      this._htmlClosed = false
      this._htmlTail = ''
      this._reportOutlineLine('', 'boundary')
      this._tableHeader = undefined
      return
    }
    if (this._math) {
      if (mathLine.test(line)) {
        this._math = false
        this._mayDefine = true
      }
      return
    }
    if (this._fence) {
      const quote = splitQuotePrefix(line, this._fence.quoteDepth)
      if (quote.depth === this._fence.quoteDepth) {
        const match = fenceLine.exec(quote.text)
        if (match && match[1][0] === this._fence.marker && match[1].length >= this._fence.length && blankLine.test(match[2])) {
          this._fence = null
          this._mayDefine = true
        }
        return
      }
      this._fence = null
      this._mayDefine = true
      if (firstOnPage) {
        this._checkpoints[checkpointPage].fence = null
        this._checkpoints[checkpointPage].fenceStart = undefined
        this._checkpoints[checkpointPage].fenceBodyStart = undefined
      }
    }
    if (this._htmlEnd) {
      if (line.toLowerCase().includes(this._htmlEnd)) this._htmlEnd = null
      return
    }
    if (this._htmlUntilBlank) {
      if (blankLine.test(line)) {
        this._htmlUntilBlank = false
        this._mayDefine = true
      }
      return
    }
    if (this._tablePrefix) {
      if (this._continuesTable(line)) return
      this._tablePrefix = null
      this._mayDefine = true
      if (firstOnPage) this._checkpoints[checkpointPage].table = null
    }
    const header = this._tableHeader
    this._tableHeader = undefined
    if (header && tableDelimiter.test(line)) {
      const table = header.line + '\n' + line + '\n'
      if (tableRows(table) !== undefined) {
        this._reportOutlineLine('', 'boundary')
        this._tablePrefix = table
        if (firstOnPage && header.page < page) this._checkpoints[checkpointPage].table = header.line + '\n'
        return
      }
    }
    const quote = splitQuotePrefix(line)
    this._trackOrderedList(quote.text, quote.depth, page, checkpointPage)
    this._trackListParent(line, checkpointPage, firstOnPage)
    if (blankLine.test(line)) {
      this._reportOutlineLine('', 'boundary')
      this._mayDefine = true
      return
    }
    if (listMarker.test(line)) this._insideList = true
    else if (!line.startsWith('\t') && (!line.startsWith(' ') || (this._mayDefine && !this._listParents.length)))
      this._insideList = false
    if (this._texMathDollars && !this._insideList && mathLine.test(line)) {
      this._reportOutlineLine('', 'boundary')
      this._math = true
      return
    }
    const match = fenceLine.exec(quote.text)
    if (match && !this._insideList && (match[1][0] === '~' || !match[2].includes('`'))) {
      this._reportOutlineLine('', 'boundary')
      this._fence = {
        marker: match[1][0],
        length: match[1].length,
        opening: line,
        quoteDepth: quote.depth,
        start: { page, offset: this._partialLineOffset },
        bodyStart: nextLineStart
      }
      return
    }
    if (/^ {0,3}</.test(line) && this._startHtml(line.trimStart())) {
      this._reportOutlineLine(line, 'boundary')
      return
    }
    const note = this._mayDefine && !this._insideList ? footnoteDefinition.exec(line) : null
    if (note && !this._footnotes.has(note[1])) {
      this._footnotes.set(note[1], { position: { page, offset: this._partialLineOffset }, preview: note[2].slice(0, 100) })
      this._footnoteOrder.push(note[1])
    }
    if (this._mayDefine && !this._insideList && line.includes('|') && !/^ {0,3}(?:#|>)/.test(line))
      this._tableHeader = { line, page }
    const definition = this._mayDefine && !this._insideList && /^ {0,3}\[/.test(line)
      ? parseReferenceDefinition(line) : null
    if (definition) {
      const label = normalizeReferenceLabel(definition.label + definition.backlash)
      if (!this._definitions.has(label)) {
        this._definitions.set(label, { line, page })
        this._definitionOrder.push(label)
      }
    }
    if (this._outlineLine) {
      const parent = this._listParents[0]
      const inContainer = quote.depth > 0 || listMarker.test(line) ||
        !!parent && line.startsWith(' '.repeat(parent.indent))
      this._reportOutlineLine(line, inContainer ? 'container' : definition || note ? 'boundary' : 'root')
    }
    this._mayDefine = !!definition || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line) ||
      (this._mayDefine && thematicBreak.test(line))
  }

  private _reportOutlineLine(line: string, kind: OutlineLineKind): void {
    this._outlineLine?.(line, { page: this._partialLinePage, offset: this._partialLineOffset }, kind)
  }

  private _trackOrderedList(line: string, quoteDepth: number, page: number, checkpointPage: number): void {
    const marker = orderedMarker.exec(line)
    const current = this._ordered?.quoteDepth === quoteDepth ? this._ordered : undefined
    this._ordered = current
    if (marker) {
      const [, indentation, number, delimiter, whitespace] = marker
      if (current && indentation.length >= current.contentIndent) return
      const literal = Number(number)
      const ordinal = current?.delimiter === delimiter ? current.next : literal
      if (current && current.page < page && ordinal !== literal) {
        this._checkpoints[checkpointPage].orderedListStart = ordinal
        if (quoteDepth) this._checkpoints[checkpointPage].orderedListQuoteDepth = quoteDepth
        if (this._partialLineOffset) this._checkpoints[checkpointPage].orderedListOffset = this._partialLineOffset
      }
      const markerWidth = indentation.length + number.length + delimiter.length
      let spacing = 0
      for (const char of whitespace) spacing += char === '\t' ? 4 - (markerWidth + spacing) % 4 : 1
      const contentIndent = markerWidth + (spacing >= 1 && spacing <= 4 ? spacing : 1)
      this._ordered = { delimiter, next: ordinal + 1, blank: false, quoteDepth, contentIndent, page }
      return
    }
    if (!current) return
    if (blankLine.test(line)) {
      this._ordered = { ...current, blank: true }
      return
    }
    const content = line.trimStart()
    if (line.length - content.length >= current.contentIndent || line.startsWith('\t')) return
    if (current.blank || fenceLine.test(content) || /^(?:#+[ \t]|>|<[!/a-z?]|(?:[*_~-]){3,}[ \t]*$|[*+-][ \t])/i.test(content))
      this._ordered = undefined
  }

  private _trackListParent(line: string, page: number, firstOnPage: boolean): void {
    const marker = explicitListMarker.exec(line)
    if (marker) {
      const indent = marker[1].length
      const parents = this._listParents.filter(item => item.markerIndent < indent)
      const parent = parents.at(-1)
      if (indent === 0 || parent?.indent === indent) {
        if (firstOnPage && parents.length) this._checkpoints[page].openingList = parents.map(item => item.opening).join('\n')
        this._listParents = [...parents, { opening: marker[0], indent: marker[0].length, markerIndent: indent, blank: false }]
      }
      return
    }
    const parent = this._listParents[0]
    if (!parent) return
    if (blankLine.test(line)) {
      this._listParents = this._listParents.map(item => ({ ...item, blank: true }))
    } else if (!line.startsWith(' '.repeat(parent.indent)) &&
      (parent.blank || fenceLine.test(line) || /^(?:#+[ \t]|>|<[!/a-z?])/i.test(line))) {
      this._listParents = []
    }
  }

  private _continuesTable(line: string): boolean {
    if (blankLine.test(line)) return false
    // 普通字母和数字不会中断 GFM 表格，列表标记仍交给词法分析器判断。
    if (/^ {0,3}(?:\||\p{L}|\d(?![.)]))/u.test(line)) return true
    return (tableRows(this._tablePrefix + line + '\n') ?? 0) > 0
  }

  private _startHtml(text: string): boolean {
    const tag = rawTag.exec(text)
    const comment = commentOpeners.find(([opener]) => text.startsWith(opener))
    const declaration = /^<![a-z]/i.test(text)
    const end = tag ? '</' + tag[1].toLowerCase() + '>' : comment?.[1].toLowerCase() ?? (declaration ? '>' : undefined)
    if (end) {
      const body = comment ? text.slice(comment[0].length) : text
      if (!body.toLowerCase().includes(end)) this._htmlEnd = end
      return true
    }
    if (!blockTag.test(text)) {
      if (!this._outlineLine || !this._mayDefine || !/^<\/?[a-z]/i.test(text)) return false
      const block = parseMarkdownWithSourceOffsets(text + '\n', { frontMatter: false }).state[0]
      if (block?.name !== 'html-block') return false
    }
    this._htmlUntilBlank = true
    return true
  }
}
