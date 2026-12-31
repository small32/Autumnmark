import { getMarkdownOutline, parseMarkdownWithSourceOffsets, type IViewportOverlap, type Muya } from '@muyajs/core'
import { getMarkdownToStateOptions } from '@muyajs/core/state/markdownToState'
import { ReferenceDefinitionIndex } from '@muyajs/core/inline/referenceDefinitions'
import { buildRegexValue } from '@muyajs/core/utils/search'
import { MarkdownParserWorker } from '@/services/markdownParserWorker'
import { BufferedDocumentSearch, type DocumentSearchStatus } from '@/services/documentSearch'
import { BufferedOutlineReader } from '@/services/bufferedOutline'
import type { BufferedOutlineHeading, BufferedOutlineStatus, BufferedOutlineTitle } from '@shared/bufferedOutline'
import type { BufferedReplaceRequest, BufferedReplaceResponse } from '@/services/bufferedReplace.worker'
import type { DocumentSearchOptions } from '@shared/documentSearch'
import {
  BUFFERED_PAGE_END, LARGE_FILE_CLIPBOARD_MAX_UNITS, LARGE_FILE_RECOVERY_CHARS, LARGE_FILE_SCAN_PAGES, LARGE_FILE_SEARCH_CHARS,
  bufferedDraftLengthLimit, type BufferedEditRequest, type BufferedEditResult, type BufferedMarkdownContext, type BufferedReferenceLookup, type BufferedSaveProjection,
  type BufferedTextPosition, type BufferedTextRange,
  type LargeFileDraft, type LargeFilePage
} from '@shared/largeFile'
import { applyMarkdownEdits, changedPageEdits, rawMarkdownOffset, type MarkdownEdit } from '@shared/markdownEdits'
import { mapCanonicalOffset, textChanges } from '@shared/reversibleText'
import type { IFileState } from '@shared/types/files'
import { isDocumentScrollStart, usesMarkdownViewport } from '@shared/types/files'
import {
  applyRenderedRangeEdits, applyRenderedWindowEdits, excludeSyntheticFenceLines, excludeSyntheticListParent, excludeSyntheticTableHeader,
  getOrderedListStart, getViewportReferenceLabels, hasFencedBoundary, limitFencedViewportRows, limitListViewportItems, limitParagraphViewport,
  limitTableViewportRows, listVisibleItems, normalizePageText, pageTextEdit, visibleFenceText, withOrderedListStart,
  selectMarkdownViewport, sourceOffsetsWithoutPrefix, tableRowOffsets,
  type MarkdownViewportRange, type ParagraphSpans
} from './largeFileText'
import { MemoryMarkdownBuffer } from './memoryMarkdownBuffer'
import {
  applyHistoryBasis, historyBasisOffset, rebaseMemoryPageHistory, rebaseSavedPageHistory,
  type PageHistoryBasis, type PageHistoryEntry, type PatchChange
} from './bufferedSaveHistory'
import { markTabPrewarmed } from '@/services/tabSwitchPerf'
import { sectionEdit, type BeginOutlineMove } from '@/util/outlineMove'
import { TOC_HEADING_TOP_GAP } from '@/util/tocNavigation'

type Parsed = ReturnType<typeof parseMarkdownWithSourceOffsets>
type Page = { disk: LargeFilePage; text: string; normalized: string }
type SourcePosition = { index: number; page: number; offset: number; tableOffsets?: number[] }
type Position = SourcePosition & { element: HTMLElement }
type Anchor = { page: number; offset: number; inset: number }
type SourceSelection = { anchor: Anchor; focus: Anchor; anchorSticky?: string; focusSticky?: string }
type Typing = { time: number; index: number; edit: MarkdownEdit }
type HistoryEntry = PageHistoryEntry & { typing?: Typing }
type ViewportHistory = { version?: string; undo: HistoryEntry[]; redo: HistoryEntry[]; pages: Map<number, PageHistoryBasis> }
type ArchivedState = {
  snapshot: string
  patches: Map<number, MarkdownEdit>
  position?: BufferedTextPosition
  history?: ViewportHistory
}
type ArchivedHistory = { version: string; undo: Array<{ before: ArchivedState; after: ArchivedState }>;
  redo: Array<{ before: ArchivedState; after: ArchivedState }> }
type SavedViewport = {
  anchor: Anchor
  version?: string
  atEnd: boolean
  visual?: {
    range: MarkdownViewportRange; width: number; height: number; top: number; expanded: string[]
    first: number; last: number; content?: string
  }
  source?: {
    center: number
    first: number
    last: number
    split: boolean
    version?: string
    draft?: string
    memory?: string
    range?: MarkdownViewportRange
    syntax?: ViewportSyntax
    selection?: SourceSelection
  }
}
type SavedOutline = {
  status: BufferedOutlineStatus
  reader: BufferedOutlineReader
  version?: string
  snapshot?: string
  markdown?: string
  patches: Map<number, MarkdownEdit>
  indexedPatches?: ReadonlyMap<number, MarkdownEdit>
  dirtyPage?: number
  dirtyThrough?: number
}
type Placement = 'top' | 'bottom' | 'anchor'
type Seek = {
  page: number
  fraction: number
  atEnd: boolean
  focus?: boolean
  previousSelection?: { range?: BufferedTextRange; anchor?: BufferedTextPosition }
}
type WheelHandoff = { direction: number; pixels: number }
type WindowLoadOptions = {
  selection?: SourceSelection
  preventSelectionScroll?: boolean
  historyCaret?: BufferedTextPosition
  archive?: { snapshot?: string; patches: Map<number, MarkdownEdit>; draft: string; commit(): void }
  trackScroll?: boolean
  preserveSavedView?: boolean
  scrollEdge?: { position: BufferedTextPosition; direction: number; distance?: number }
  wheelHandoff?: WheelHandoff
  isCurrent?: () => boolean
}
export type BufferedReplacementProgress = { phase: 'scan'; percent: number } | { phase: 'prepare' | 'commit' }
type PointerSelection = {
  id: number
  x: number
  y: number
  startX: number
  startY: number
  anchor?: BufferedTextPosition
  frame?: number
}
type ReadContext = (labels: string[], references?: BufferedReferenceLookup) => Promise<BufferedMarkdownContext | null>
type OutsideViewport = { before: Parsed['state']; after: Parsed['state'] }
type ParsedWindow = {
  context?: BufferedMarkdownContext
  external?: BufferedMarkdownContext
  pendingLabels?: string[]
  prepared?: Parsed
  hasDefinitions?: boolean
  paragraphSpans?: ParagraphSpans
  orderedList?: { index: number; quoteDepth?: number }
}
type PreparedWindow = { diskPages: LargeFilePage[]; pages: Page[]; markdown: string; parsed: ParsedWindow }
type MemoryRevision = { buffer: MemoryMarkdownBuffer; patches: ReadonlyMap<number, MarkdownEdit> }
type PendingViewportReferences = {
  file: IFileState
  parsed: ParsedWindow
  first: number
  last: number
  labels: string[]
  apply: (context: BufferedMarkdownContext) => void
}
type WarmTab = {
  fileId: string
  key: string | undefined
  draft: string | undefined
  index: number
  settings: string
  controller?: AbortController
  memory?: MemoryRevision
  ready?: PreparedWindow
  promise?: Promise<void>
}
export interface ViewportSyntax {
  prefix: string
  overlap?: IViewportOverlap
  orderedList?: { index: number; start: number; quoteDepth?: number }
  before: Parsed['state']
  after: Parsed['state']
}

export interface LargeFileSourceWindow {
  documentId: string
  revision: number
  startsDocument: boolean
  endsDocument: boolean
  markdown: string
  offset: number
  inset: number
  end: boolean
  focus: boolean
  scrolling?: boolean
  selection?: { start: number; end: number; anchorSticky?: string; focusSticky?: string }
  syntax?: ViewportSyntax
}

export interface LargeFileSourceAnchor {
  offset: number
  inset: number
}

export interface LargeFileSourceScroll extends LargeFileSourceAnchor {
  revision: number
  direction: number
  atEnd: boolean
  nearStart: boolean
  nearEnd: boolean
}

const ipc = () => window.electron.ipcRenderer
const missingSource = (file: IFileState) => file.diskMissing && !file.bufferedMemory
const visiblePage = (disk: LargeFilePage, text: string): Page => ({ disk, text, normalized: normalizePageText(text) })

function atScrollLimit(container: HTMLElement, direction: number): boolean {
  return direction > 0
    ? container.scrollTop + container.clientHeight >= container.scrollHeight - 1
    : container.scrollTop <= 1
}

function wheelCanReachEditor(event: WheelEvent, container: HTMLElement, direction: number): boolean {
  for (const target of event.composedPath()) {
    if (target === container) return true
    if (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) continue
    const style = getComputedStyle(target)
    if (/^(auto|scroll|overlay)$/.test(style.overflowY) &&
        (!atScrollLimit(target, direction) || style.overscrollBehaviorY !== 'auto')) return false
  }
  return false
}

function projectOffset(before: string, after: string, offset: number, end = false): number {
  let shift = 0
  for (const edit of textChanges(before, after)) {
    if (offset < edit.start || !end && offset === edit.start) break
    if (offset < edit.end) return edit.start + shift + (end ? edit.text.length : 0)
    shift += edit.text.length - (edit.end - edit.start)
  }
  return offset + shift
}

function textCursor(text: string, offset: number) {
  const before = text.slice(0, offset).split('\n')
  return { line: before.length - 1, ch: before.at(-1)?.length ?? 0 }
}

function renderedTable(element: HTMLElement) {
  return element.querySelector<HTMLTableElement>(':scope > .mu-table-inner')
}

function positionedTable({ element, tableOffsets }: Position) {
  if (!tableOffsets) return
  const table = renderedTable(element)
  if (table && table.rows.length + 1 === tableOffsets.length) return { rows: table.rows, offsets: tableOffsets }
}

function findRow(count: number, startsAfter: (row: number) => boolean): number {
  let left = 1
  let right = count
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (startsAfter(middle)) right = middle
    else left = middle + 1
  }
  return left - 1
}

function rowBounds(rows: HTMLCollection, figure: DOMRect, index: number) {
  const top = index === 0 ? figure.top : rows[index].getBoundingClientRect().top
  const bottom = rows[index + 1]?.getBoundingClientRect().top ?? figure.bottom
  return { top, height: bottom - top }
}

/** A scroll window rendered by the same Muya instance that owns ordinary documents. */
export class LargeFileViewport {
  private _file: IFileState | undefined
  private _memory: MemoryMarkdownBuffer | undefined
  private _memoryNeedsSnapshot = false
  private _pages: Page[] = []
  private _patches = new Map<number, MarkdownEdit>()
  private _snapshot: string | undefined
  private _pendingHistoryActions: boolean[] = []
  private _archivedHistory = new Map<string, ArchivedHistory>()
  private _savedArchive = new Map<string, { version: string; draft: LargeFileDraft }>()
  private _cache = new Map<number, LargeFilePage>()
  private _history = new Map<string, ViewportHistory>()
  private _historyRebases = new Map<string, { version: string; promise: Promise<void> }>()
  private _savedViewportLoads = new Map<string, Promise<boolean>>()
  private _tabPositions = new Map<string, SavedViewport>()
  private _positions: Position[] = []
  private _positionsReusable = false
  private _tableOffsetPages: Page[] | undefined
  private _endLayout: ResizeObserver | undefined
  private _epoch = 0
  private _scrollLoadEpoch: number | undefined
  private _caretEvicted = false
  private _caretScrollEpoch: number | undefined
  private _wheelHandoff: WheelHandoff | undefined
  private _loading = false
  private _center = 0
  private _atEnd = false
  private _restoredScroll = -1
  private _seekTarget: Seek | undefined
  private _seekFrame: number | undefined
  private _seekBusy = false
  private _contextNumber = 0
  private _contextRequest: {
    id: number
    file: IFileState
    first: number
    last: number
    references: boolean
    memory?: AbortController
  } | undefined
  private _pendingViewportReferences: PendingViewportReferences | undefined
  private _referenceTimer: ReturnType<typeof setTimeout> | undefined
  private _seekLoadingTimer: ReturnType<typeof setTimeout> | undefined
  private _seekLoading = false
  private _scrollbarDriven = false
  private _source = false
  private _sourceRevision = 0
  private _sourceAnchor: Anchor | undefined
  private _sourceSelection: SourceSelection | undefined
  private _renderedBeforeSource: {
    anchor: Anchor
    epoch: number
    followingEnd: boolean
    patches: ReadonlyMap<number, MarkdownEdit>
    selection?: SourceSelection
  } | undefined
  private _rendered = ''
  private _renderedRange: MarkdownViewportRange | undefined
  private _sourceSyntax: ViewportSyntax | undefined
  private _syntheticFence = { opening: false, closing: false }
  private _syntheticTable = false
  private _syntheticList = 0
  private _lastScrollTop = 0
  private _composition = false
  private _pointerEditing = false
  private _placeholder: string | undefined
  private _search: BufferedDocumentSearch | undefined
  private _searchRequest: { options: DocumentSearchOptions; select: boolean; direction?: 'next' | 'previous' } | undefined
  private _searchTimer: ReturnType<typeof setTimeout> | undefined
  private _outlineVisible = false
  private _outline: BufferedOutlineStatus | undefined
  private _outlinePatches: ReadonlyMap<number, MarkdownEdit> | undefined
  private _outlineScan: AbortController | undefined
  private _outlineReader: BufferedOutlineReader | undefined
  private _outlineDirtyPage: number | undefined
  private _outlineDirtyThrough: number | undefined
  private _outlineAnchor: string | undefined
  private _outlineTimer: ReturnType<typeof setTimeout> | undefined
  private readonly _tabOutlines = new Map<string, SavedOutline>()
  private _documentEdit: {
    file: IFileState; controller: AbortController; memory: boolean; replacement: boolean; committing: boolean
  } | undefined
  private _documentRange: BufferedTextRange | undefined
  private _documentRangeAnchor: BufferedTextPosition | undefined
  private _compositionRange: BufferedTextRange | undefined
  private _pointerSelection: PointerSelection | undefined
  private readonly _parser = new MarkdownParserWorker()
  private readonly _prewarmer = new MarkdownParserWorker()
  private _warmTab: WarmTab | undefined
  private _warmScroll: (WarmTab & { direction: number }) | undefined
  private _recentTabs = new Map<string, WarmTab>()

  constructor(private readonly port: {
    editor(): Muya | null | undefined
    show(
      file: IFileState, markdown: string, state: Parsed['state'],
      outside: OutsideViewport,
      overlap?: IViewportOverlap
    ): void
    sourceMode(): boolean
    splitMode(): boolean
    rememberScrollPosition(): boolean
    showSource(view: LargeFileSourceWindow): void
    updateSourceSyntax(documentId: string, revision: number, syntax: ViewportSyntax): void
    selectSource(start: number, end: number): void
    stopSourceEndFollow(): void
    sourceScroller(): HTMLElement | undefined
    sourcePointer(x: number, y: number): number | undefined
    sourceAnchorForVisibleOffset(offset: number): LargeFileSourceAnchor | undefined
    updateSource(markdown: string): void
    progress(file: IFileState, progress: number): void
    seeking(file: IFileState, loading: boolean): void
    replacing(file: IFileState, progress?: BufferedReplacementProgress): void
    searching(file: IFileState, status?: DocumentSearchStatus): void
    outline(status?: BufferedOutlineStatus): void
    activeHeading(slug: string | null): void
    customAnchor(anchor: string): void
    searchRevealed(match?: string): void
    refreshHighlights?(id: string): void
    publish(file: IFileState, markdown: string | undefined, partial: boolean, sizeBytes: number): void
    update(file: IFileState, edits: string): void
    touchMemory(file: IFileState): void
    updateMemory(file: IFileState, markdown: string): void
    remember(file: IFileState, page: number): void
    error(error: unknown): void
    showClipboardLimit(): void
    showPasteLimit(): void
    replaceBlockLimit(): string
    editLimit(hasPendingEdits?: boolean): string
  }) {}

  get active(): boolean { return !!this._file }
  get hasDocumentRange(): boolean { return this._documentRange !== undefined }
  get hasPassiveScrolledCaret(): boolean {
    return !this._source && !this._documentRange && (this._caretEvicted || (this._loading && this._caretScrollEpoch === this._epoch))
  }
  get complete(): boolean {
    return this._pages.length > 0 && this._pages.length === this._pages[0].disk.count
  }
  get viewportComplete(): boolean {
    return this.complete && !this._isClipped()
  }

  async resolveExternalFootnote(identifier: string): Promise<{ preview: string; reveal: () => void } | null> {
    const file = this._file
    if (!file || this.viewportComplete) return null
    const patches = this._patches
    const note = this._memory ? await this._memory.footnote(identifier, patches) :
      await ipc().invoke('mt::large-file::footnote', file.id, file.largeFileEdits ?? '', identifier)
    if (!note || file !== this._file || patches !== this._patches) return null
    return {
      preview: note.preview,
      reveal: () => {
        if (file !== this._file || patches !== this._patches) return
        this.dismissRange()
        this.takeScrollControl()
        void this.goTo(note.position.page, 'anchor', false, 0, { ...note.position, inset: 35 })
      }
    }
  }

  private _isClipped(): boolean {
    const range = this._renderedRange
    return !!range && (range.startOffset > 0 || range.endOffset < this._sourceLength())
  }

  private _sourceLength(): number {
    return this._pages.reduce((length, page) => length + page.normalized.length, 0)
  }

  open(file: IFileState | undefined, reload = false): void {
    const old = this._file
    const sameFile = !!old && old.id === file?.id
    const search = sameFile ? this._searchRequest?.options : undefined
    if (sameFile && file.bufferedMemory && !reload) return
    let savedVersion = false
    if (sameFile) {
      this._epoch++
      this.takeScrollControl()
      this.cancelFind()
      const patches = new Map<number, MarkdownEdit>()
      const outline = this._outline
      const projection = !reload && this._matchingSaveProjection(file)
      savedVersion = !!projection
      if (outline && projection) this._reuseSavedOutline(outline, projection, patches)
      else this._resetOutline()
      this.cancelDocumentEdit()
      this.dismissRange()
      this._cache.clear()
      this._patches = patches
      this._memoryNeedsSnapshot = false
      if (file.bufferedMemory) this._history.delete(file.id)
    } else {
      if (old) {
        const anchor = this._captureAnchor()
        const container = this.port.editor()?.domNode
        const range = this._renderedRange
        const layout = container?.closest('.document-body')?.parentElement ?? container
        const first = this._pages[0]?.disk.index
        const last = this._pages.at(-1)?.disk.index
        const visual = !this._source && container && range && first !== undefined && last !== undefined ? {
          first, last, content: old.bufferedMemory ? old.markdown : old.largeFileEdits,
          range, width: layout?.clientWidth ?? 0, height: container.clientHeight, top: container.scrollTop,
          expanded: this.port.editor()?.editor.compactBlocks.expandedPaths() ?? []
        } : undefined
        const source = this._source && first !== undefined && last !== undefined ? {
          center: this._center, first, last, split: this.port.splitMode(), version: old.largeFileVersion, draft: old.largeFileEdits,
          memory: old.bufferedMemory ? old.markdown : undefined, range, syntax: this._sourceSyntax, selection: this._sourceSelection
        } : undefined
        const position = anchor ?? this._sourcePosition(range?.startOffset ?? 0, 0)
        if (position) this._tabPositions.set(old.id, { anchor: position, version: old.largeFileVersion, atEnd: this._atEnd, visual, source })
      }
      this._clear(true)
    }
    if (!file || !usesMarkdownViewport(file)) return
    this._file = file
    file.bufferedViewportStatus = undefined
    try {
      this._memory = file.bufferedMemory ? new MemoryMarkdownBuffer(file.markdown, 'memory:' + file.id) : undefined
      this._source = this.port.sourceMode()
      this.restoreHistoryAfterSave(file)
      if (file.largeFileEdits) {
        const draft = JSON.parse(file.largeFileEdits) as LargeFileDraft
        this._snapshot = draft.snapshot
        this._patches = new Map(draft.pages)
      } else this._snapshot = undefined
      if (!sameFile) this._restoreTabOutline(file)
      const view = this._tabPositions.get(file.id)
      const retained = view?.version === file.largeFileVersion && !sameFile ? view : undefined
      const saved = !retained && !sameFile && this.port.rememberScrollPosition() ? file.scrollPosition : undefined
      const page = this._tabStart(file, retained) ?? (sameFile ? this._center : saved?.page ?? file.largeFilePage ?? 0)
      const placement = this._atEnd || retained?.atEnd || saved?.atEnd ? 'bottom'
        : sameFile || retained || (saved && !isDocumentScrollStart(saved)) ? 'anchor' : 'top'
      const load = this.goTo(page, placement, false, 0, retained?.anchor ?? saved, false, { preserveSavedView: savedVersion && !this._loading })
      this._trackOpening(file, load)
      if (savedVersion) {
        // Until the viewport uses the new disk version, it cannot translate keystrokes into page edits.
        file.bufferedHistoryRebasing = true
        this._savedViewportLoads.set(file.id, load)
        void load.finally(() => {
          if (this._savedViewportLoads.get(file.id) !== load) return
          this._savedViewportLoads.delete(file.id)
          if (!this._historyRebases.has(file.id)) file.bufferedHistoryRebasing = false
        })
      }
      if (search) this.findDocument(search, false)
    } catch (error) {
      this._failOpening(file)
      this.port.error(error)
    }
  }

  private _failOpening(file: IFileState): void {
    file.bufferedViewportStatus = 'failed'
    this._recentTabs.delete(file.id)
    if (this._warmTab?.fileId === file.id) this._cancelWarmTab()
    this._resetOutline()
  }

  private _trackOpening(file: IFileState, load: Promise<boolean>): void {
    const epoch = this._epoch
    const version = file.largeFileVersion
    const current = () => this._file === file && this._epoch === epoch && file.largeFileVersion === version
    void load.then(mounted => {
      if (!current()) return
      if (mounted) file.bufferedViewportStatus = undefined
      else this._failOpening(file)
    }, error => {
      if (!current()) return
      this._failOpening(file)
      this.port.error(error)
    })
  }

  async retryViewport(): Promise<void> {
    const file = this._file
    if (file?.bufferedViewportStatus !== 'failed' || file.largeFileSaving) return
    if (!file.bufferedMemory && (!this._snapshot || file.diskMissing || file.diskConflict)) {
      const epoch = this._epoch
      const version = file.largeFileVersion
      const current = () => this._file === file && this._epoch === epoch && file.largeFileVersion === version
      file.bufferedViewportStatus = 'loading'
      try {
        const result = await ipc().invoke('mt::large-file::refresh', file.id, version)
        if (!current()) return
        if (typeof result !== 'string' || (version && version !== result)) {
          if (result && typeof result !== 'string' && result.missing) {
            file.diskMissing = true
            file.diskConflict = false
          }
          file.bufferedViewportStatus = 'failed'
          return
        }
        file.diskMissing = false
        file.diskConflict = false
        file.notifications = file.notifications.filter(item => item.exclusiveType !== 'file_changed')
        if (!version) {
          file.largeFileVersion = result
          return
        }
      } catch (error) {
        if (!current()) return
        file.bufferedViewportStatus = 'failed'
        this.port.error(error)
        return
      }
    }
    this.open(file, true)
  }

  restoreHistoryAfterSave(file: IFileState): void {
    const history = this._history.get(file.id)
    const version = file.largeFileVersion
    const projection = file.bufferedSaveProjection
    const archived = this._archivedHistory.get(file.id)
    if (version && archived && archived.version !== version) {
      if (projection?.previousVersion === archived.version) {
        archived.version = version
        const draft = projection.savedDraft ? JSON.parse(projection.savedDraft) as LargeFileDraft : undefined
        if (draft?.snapshot && !projection.lineEnding) this._savedArchive.set(file.id, { version, draft })
        else this._savedArchive.delete(file.id)
      } else {
        this._archivedHistory.delete(file.id)
        this._savedArchive.delete(file.id)
      }
    }
    if (!history) {
      file.bufferedSaveProjection = undefined
      return
    }
    if (history.version === version || this._historyRebases.get(file.id)?.version === version) return
    if (!version || !projection || history.version !== projection.previousVersion) {
      this._history.delete(file.id)
      return
    }
    file.bufferedHistoryRebasing = true
    const promise = rebaseSavedPageHistory(history, projection, version, file.encoding,
      index => ipc().invoke('mt::large-file::window', file.id, index),
      (text, byteOffset) => ipc().invoke('mt::large-file::measure-offset', file.id, text, byteOffset))
      .then(result => {
        if (file.largeFileVersion === version && this._history.get(file.id) === history)
          this._history.set(file.id, { ...result, version })
      }, error => {
        if (this._history.get(file.id) === history) this._history.delete(file.id)
        if (this._file === file && file.largeFileVersion === version) this.port.error(error)
      }).finally(() => {
        if (this._historyRebases.get(file.id)?.version === version) {
          this._historyRebases.delete(file.id)
          if (!this._savedViewportLoads.has(file.id)) file.bufferedHistoryRebasing = false
          if (file.bufferedSaveProjection === projection) file.bufferedSaveProjection = undefined
        }
      })
    this._historyRebases.set(file.id, { version, promise })
  }

  private _clear(retainOutline = false): void {
    const file = this._file
    if (!file) return
    this.flushMemory()
    if (this._memory && this._patches.size) this._rebaseMemoryHistory(file)
    this.cancelFind()
    if (retainOutline) this._saveTabOutline(file)
    this._resetOutline()
    this.cancelDocumentEdit()
    this.dismissRange()
    this.pointerUp()
    this._cancelContext()
    this._pendingViewportReferences = undefined
    clearTimeout(this._referenceTimer)
    this._cancelSeek()
    this._cancelWarmScroll()
    if (this._recentTabs.get(file.id)?.memory) this._recentTabs.delete(file.id)
    this._stopFollowingEnd()
    this._epoch++
    this._file = undefined
    this._caretEvicted = false
    this._pendingHistoryActions.length = 0
    this._snapshot = undefined
    this._memory = undefined
    this._loading = false
    this._wheelHandoff = undefined
    this._atEnd = false
    this._composition = false
    this._compositionRange = undefined
    this._pointerEditing = false
    this._placeholder = undefined
    this._scrollbarDriven = false
    this._sourceAnchor = undefined
    this._sourceRevision = 0
    this._sourceSelection = undefined
    this._renderedBeforeSource = undefined
    this._pages = []
    this._positions = []
    this._positionsReusable = false
    this._tableOffsetPages = undefined
    this._patches = new Map()
    this._cache.clear()
    this._rendered = ''
    this._renderedRange = undefined
    this._sourceSyntax = undefined
    this._syntheticFence = { opening: false, closing: false }
    this._syntheticTable = false
    this._syntheticList = 0
    this._lastScrollTop = 0
    const container = this.port.editor()?.domNode
    this.port.editor()?.editor.inlineEngine.setViewportReferenceDefinitions([], [])
    container?.removeAttribute('data-large-file')
    container?.removeAttribute('data-virtual-document')
  }

  private _rebaseMemoryHistory(file: IFileState): void {
    const history = this._history.get(file.id)
    if (!history) return
    const markdown = file.markdown
    const version = 'memory:' + file.id
    const memory = new MemoryMarkdownBuffer(markdown, version)
    const promise = rebaseMemoryPageHistory(history, this._patches, version, index => memory.window(index))
      .then(result => {
        if (file.markdown === markdown && this._history.get(file.id) === history)
          this._history.set(file.id, { ...result, version: history.version })
      }, error => {
        if (this._history.get(file.id) === history) this._history.delete(file.id)
        if (file === this._file) this.port.error(error)
      }).finally(() => {
        if (this._historyRebases.get(file.id)?.promise === promise) this._historyRebases.delete(file.id)
      })
    this._historyRebases.set(file.id, { version, promise })
  }

  dispose(): void {
    this._clear()
    this.invalidateTabOutlines()
    this._parser.dispose()
    this._cancelWarmTab()
    this._prewarmer.dispose()
  }

  private _warmIndex(file: IFileState): number {
    const saved = this._tabPositions.get(file.id)
    const position = this.port.rememberScrollPosition() ? file.scrollPosition : undefined
    return this._tabStart(file, saved) ?? position?.page ?? file.largeFilePage ?? 0
  }

  private _tabStart(file: IFileState, view: SavedViewport | undefined): number | undefined {
    if (!view || view.version !== file.largeFileVersion) return
    const source = view.source
    if (this.port.sourceMode() && source && this._matchesSourceScope(file, source)) return source.center
    return view.anchor.page
  }

  private _matchesSourceScope(file: IFileState, source: NonNullable<SavedViewport['source']>): boolean {
    return this.port.splitMode() === source.split && file.largeFileVersion === source.version && file.largeFileEdits === source.draft &&
      (!file.bufferedMemory || file.markdown === source.memory)
  }

  private _warmSettings(): string {
    const editor = this.port.editor()
    return JSON.stringify([this.port.sourceMode(), this.port.splitMode(),
      editor && getMarkdownToStateOptions(editor.options)])
  }

  private _matchingTab(file: IFileState, index: number, warm: WarmTab | undefined): WarmTab | undefined {
    if (!missingSource(file) && !file.largeFileSaving && warm?.fileId === file.id &&
      warm.key === (file.largeFileVersion ?? file.markdown) && warm.draft === file.largeFileEdits &&
      warm.index === index && warm.settings === this._warmSettings()) {
      if (warm.memory) {
        if (warm.memory.buffer === this._memory && warm.memory.patches === this._patches) return warm
      } else if (this._canReuseCachedWindow(file)) return warm
    }
  }

  isTabReady(file: IFileState): boolean {
    return !!this._preparedTab(file, this._warmIndex(file))
  }

  private _canReuseCachedWindow(file: IFileState): boolean {
    // The tab cache uses the stored snapshot. Active memory edits can be newer than that snapshot.
    return file !== this._file || !this._memory ||
      (!this._patches.size && this._memory.snapshot(this._patches) === file.markdown)
  }

  private _preparedTab(file: IFileState, index: number) {
    return this._matchingTab(file, index, this._warmTab)?.ready ??
      this._matchingTab(file, index, this._recentTabs.get(file.id))?.ready
  }

  private _cancelWarmTab(): void {
    const warm = this._warmTab
    this._warmTab = undefined
    warm?.controller?.abort()
  }

  private _cancelWarmScroll(): void {
    const warm = this._warmScroll
    this._warmScroll = undefined
    warm?.controller?.abort()
  }

  private _prewarmAdjacent(file: IFileState, first: LargeFilePage, last: LargeFilePage, direction: number): void {
    if (!direction) return
    if (this._warmScroll && this._warmScroll.direction !== direction) this._cancelWarmScroll()
    if (direction > 0 && last.index < last.count - 1 && last.index > this._center)
      this._prewarmScroll(file, last.index, direction)
    else if (direction < 0 && first.index > 0 && first.index < this._center)
      this._prewarmScroll(file, first.index, direction)
  }

  private _prewarmScroll(file: IFileState, index: number, direction: number): void {
    const editor = this.port.editor()
    if (!editor || this._matchingTab(file, index, this._warmScroll) || this._preparedTab(file, index)) return
    this._cancelWarmScroll()
    const controller = new AbortController()
    const pending = file.largeFileEdits ?? ''
    const warm: WarmTab & { direction: number } = {
      fileId: file.id, key: file.largeFileVersion ?? file.markdown, draft: file.largeFileEdits,
      index, settings: this._warmSettings(), controller, direction,
      memory: this._memory ? { buffer: this._memory, patches: this._patches } : undefined
    }
    this._warmScroll = warm
    const wanted = () => !controller.signal.aborted && this._file === file &&
      this._matchingTab(file, index, this._warmScroll) === warm
    warm.promise = this._readWarmTab(file, index, editor, pending, controller.signal, wanted, warm.memory).then(ready => {
      if (ready && wanted()) warm.ready = ready
    }).catch(() => {}).finally(() => {
      if (this._warmScroll === warm && !warm.ready) this._warmScroll = undefined
    })
  }

  prewarmTab(file: IFileState): Promise<void> | undefined {
    const editor = this.port.editor()
    if (!editor || !usesMarkdownViewport(file) || missingSource(file) || file.largeFileSaving || file.id === this._file?.id) return
    const index = this._warmIndex(file)
    const existing = this._matchingTab(file, index, this._warmTab)
    if (existing) return existing.promise
    if (this._preparedTab(file, index)) return
    this._cancelWarmTab()
    const controller = new AbortController()
    const warm: WarmTab = {
      fileId: file.id, key: file.largeFileVersion ?? file.markdown, draft: file.largeFileEdits, index, settings: this._warmSettings(),
      controller
    }
    this._warmTab = warm
    const pending = file.largeFileEdits ?? ''
    const wanted = () => !controller.signal.aborted && this._matchingTab(file, index, this._warmTab) === warm &&
      pending === (file.largeFileEdits ?? '')
    warm.promise = this._readWarmTab(file, index, editor, pending, controller.signal, wanted).then(ready => {
      if (!ready || !wanted()) return
      warm.ready = ready
      markTabPrewarmed(file.id)
    }).catch(() => {}).finally(() => {
      if (this._warmTab === warm && !warm.ready) this._warmTab = undefined
    })
    return warm.promise
  }

  private async _readWarmTab(
    file: IFileState, index: number, editor: Muya, pending: string, signal: AbortSignal, wanted: () => boolean,
    active?: MemoryRevision
  ) {
    const memory = active?.buffer ?? (file.bufferedMemory ? new MemoryMarkdownBuffer(file.markdown, 'memory:' + file.id) : undefined)
    const draft = pending ? JSON.parse(pending) as LargeFileDraft : undefined
    const snapshot = draft?.snapshot
    const diskPages = memory ? memory.window(index) : await ipc().invoke('mt::large-file::window', file.id, index, snapshot)
    if (!wanted()) return
    const patches = active?.patches ?? new Map(draft?.pages)
    const readContext = async(first: number, last: number, labels: string[], references?: BufferedReferenceLookup) => {
      if (memory) return memory.context(first, last, labels, patches, signal, references)
      const request = ++this._contextNumber
      const cancel = () => { void ipc().invoke('mt::large-file::cancel-context', file.id, request).catch(() => {}) }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        return await ipc().invoke('mt::large-file::context', file.id, pending, first, last, labels, request, true, references)
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    return this._prepareWindow(diskPages, patches, editor, this._prewarmer, wanted, {
      readContext,
      readPages: (first, count) => memory ? memory.pages(first, count) : ipc().invoke('mt::large-file::pages', file.id, first, count, snapshot),
      styled: !this.port.sourceMode() || this.port.splitMode()
    })
  }

  setSourceMode(source: boolean, layoutChanged = false): void {
    if (!this._file || source === this._source && !layoutChanged) return
    const previousEdit = this._history.get(this._file.id)?.undo.at(-1)
    if (previousEdit) previousEdit.typing = undefined
    const anchor = this._captureAnchor()
    const enteringSource = source && !this._source
    const transferFocus = this._source
      ? !!this.port.sourceScroller()?.contains(document.activeElement)
      : !!this.port.editor()?.hasFocus()
    const followingEnd = this._atEnd && !!this._endLayout
    const cursor = enteringSource ? this.port.editor()?.getCursorOffset() : undefined
    const renderedAnchor = cursor?.anchor && this._renderedPosition(cursor.anchor)
    const renderedFocus = cursor?.focus && this._renderedPosition(cursor.focus)
    const renderedSelection = renderedAnchor && renderedFocus
      ? { anchor: renderedAnchor, focus: renderedFocus } : undefined
    const previousView = this._renderedBeforeSource
    const saved = !source && previousView?.epoch === this._epoch && previousView.patches === this._patches
      ? previousView : undefined
    // A quick toggle can return before the source window installs its selection.
    const selection = source ? renderedSelection : saved && this._sourceRevision !== saved.epoch
      ? saved.selection : this._sourceSelection
    const samePosition = (a?: Anchor, b?: Anchor) => a?.page === b?.page && a?.offset === b?.offset
    // Source and rendered views lay out the same text differently, especially near the end.
    const restored = saved && samePosition(saved.selection?.anchor, selection?.anchor) &&
      samePosition(saved.selection?.focus, selection?.focus)
      ? saved : undefined
    this._sourceSelection = undefined
    this._pendingViewportReferences = undefined
    this._source = source
    this.takeScrollControl()
    const target = restored?.anchor ?? (source ? anchor ?? selection?.focus : selection?.focus ?? anchor)
    const atEnd = restored?.followingEnd ?? this._atEnd
    const load = this.goTo(atEnd ? this._center : target?.page ?? this._center,
      atEnd ? 'bottom' : 'anchor', transferFocus, 0, target, false, { selection, preventSelectionScroll: !!restored })
    this._trackOpening(this._file, load)
    this._renderedBeforeSource = enteringSource && anchor
      ? { anchor, epoch: this._epoch, followingEnd, patches: this._patches, selection: renderedSelection } : undefined
  }

  rememberSourceSelection(revision: number, anchorOffset: number, focusOffset: number, anchorSticky?: string, focusSticky?: string): void {
    if (!this._source || revision !== this._sourceRevision) return
    const start = this._renderedRange?.startOffset ?? 0
    const anchor = this._sourcePosition(start + anchorOffset, 35)
    const focus = this._sourcePosition(start + focusOffset, 35)
    if (anchor && focus) this._sourceSelection = { anchor, focus, anchorSticky, focusSticky }
  }

  canFormatLocalSelection(): boolean {
    return !this._loading && !this._documentRange && !this._compositionRange
  }

  seek(progress: number, continuingOpen = false): void {
    const count = this._pages[0]?.disk.count
    if (!count) return
    this._wheelHandoff = undefined
    this._cancelWarmScroll()
    if (this._seekTarget?.focus) this.takeScrollControl()
    this._stopFollowingEnd()
    if (!this._scrollbarDriven) {
      this._epoch++
      this._cancelContext()
      this._loading = false
    }
    this._scrollbarDriven = true
    const page = Math.min(count - 1, Math.floor(progress * count))
    const context = this._contextRequest
    if (context && (page < context.first || context.references && page > context.last)) this._cancelContext()
    this._seekTarget = { page, fraction: progress * count - page, atEnd: progress >= 1 }
    if (this._file && !this._seekAnchor(this._seekTarget)) this._markSeekMissing(this._file, continuingOpen)
    this._queueSeek()
  }

  finishSeek(): void {
    if (this._seekFrame !== undefined) cancelAnimationFrame(this._seekFrame)
    this._seekFrame = undefined
    void this._runSeek()
  }

  takeScrollControl(keepWheelHandoff = false): void {
    if (!keepWheelHandoff) {
      this._wheelHandoff = undefined
      this._cancelWarmScroll()
    }
    this._scrollbarDriven = false
    this._stopFollowingEnd()
    const target = this._seekTarget
    if (target) {
      if (target.previousSelection) {
        this._documentRange = target.previousSelection.range
        this._documentRangeAnchor = target.previousSelection.anchor
      }
      this._epoch++
      this._cancelContext()
      this._cancelSeek()
      this._loading = false
    }
  }

  private _cancelSeek(): void {
    this._seekTarget = undefined
    if (this._seekFrame !== undefined) cancelAnimationFrame(this._seekFrame)
    this._seekFrame = undefined
    this._clearSeekLoading()
  }

  private _stopFollowingEnd(): void {
    this._endLayout?.disconnect()
    this._endLayout = undefined
    this.port.stopSourceEndFollow()
  }

  private _followEnd(container: HTMLElement, anchor: Anchor, epoch: number): void {
    const content = container.querySelector(':scope > .mu-container')
    if (!content) return
    // Compact blocks and syntax decorations can settle after the initial viewport reveal.
    this._endLayout = new ResizeObserver(() => {
      if (epoch === this._epoch) this._reveal(container, 'bottom', anchor)
    })
    this._endLayout.observe(content)
    for (const { element } of this._positions.slice(-3)) this._endLayout.observe(element)
  }

  private _queueSeek(): void {
    if (!this._seekTarget || this._seekFrame !== undefined) return
    this._seekFrame = requestAnimationFrame(() => {
      this._seekFrame = undefined
      void this._runSeek()
    })
  }

  private _clearSeekLoading(): void {
    clearTimeout(this._seekLoadingTimer)
    this._seekLoadingTimer = undefined
    if (this._seekLoading && this._file) this.port.seeking(this._file, false)
    this._seekLoading = false
  }

  private _markSeekMissing(file: IFileState, immediate = false): void {
    if (this._seekLoading || this._seekLoadingTimer !== undefined) return
    const show = () => {
      this._seekLoadingTimer = undefined
      if (file !== this._file || !this._seekTarget || this._seekAnchor(this._seekTarget)) return
      this._seekLoading = true
      this.port.seeking(file, true)
    }
    if (immediate) show()
    else this._seekLoadingTimer = setTimeout(show, 80)
  }

  private _seekAnchor(target: Seek): Anchor | undefined {
    const page = this._pages.find(entry => entry.disk.index === target.page)
    const last = this._pages.at(-1)?.disk
    if (!page || !last) return
    const anchor = { page: target.page, offset: Math.floor(page.normalized.length * target.fraction), inset: 0 }
    const offset = this._sourceOffset(anchor)
    const bounds = this._renderedRange
    if (!target.atEnd && last.index < last.count - 1 && offset === this._sourceLength()) return
    if (bounds && (offset < bounds.startOffset || offset > bounds.endOffset ||
      !target.atEnd && offset === bounds.endOffset && bounds.endOffset < this._sourceLength())) return
    return anchor
  }

  private _scrollWithin(target: Seek, file: IFileState): boolean {
    const anchor = this._seekAnchor(target)
    if (!anchor) return false
    if (this._source) {
      this._renderedBeforeSource = undefined
      const offset = this._sourceOffset(anchor)
      const bounds = this._renderedRange
      const markdown = this._pages.map(entry => entry.normalized).join('').slice(bounds?.startOffset, bounds?.endOffset)
      this._sourceAnchor = anchor
      const last = this._pages.at(-1)?.disk
      this.port.showSource({
        documentId: file.id, revision: this._sourceRevision, markdown,
        startsDocument: this._pages[0].disk.index === 0 && !bounds?.startOffset,
        endsDocument: !!last && last.index === last.count - 1 && (!bounds || bounds.endOffset === this._sourceLength()),
        offset: offset - (bounds?.startOffset ?? 0), inset: 0, end: target.atEnd, focus: false, syntax: this._sourceSyntax
      })
    } else {
      const container = this.port.editor()?.domNode
      if (!container || !this._positions.length) return false
      this._reveal(container, target.atEnd ? 'bottom' : 'top', anchor)
      if (target.atEnd) this._followEnd(container, anchor, this._epoch)
    }
    this._atEnd = target.atEnd
    this.port.remember(file, target.page)
    return true
  }

  private async _runSeek(): Promise<void> {
    const file = this._file
    const target = this._seekTarget
    if (!file || !target) return
    if (!target.focus && this._scrollWithin(target, file)) {
      this._cancelContext()
      this._cancelSeek()
      return
    }
    if (!this.port.editor() || missingSource(file) || file.bufferedViewportStatus) {
      this._cancelSeek()
      return
    }
    this._markSeekMissing(file)
    if (this._seekBusy) return
    this._seekBusy = true
    try {
      await this.goTo(target.page, target.atEnd ? 'bottom' : 'top', target.focus ?? false, target.fraction, undefined, true)
    } catch (error) {
      if (this._file === file && this._seekTarget === target) {
        this.takeScrollControl()
        this.port.error(error)
      }
    } finally {
      this._seekBusy = false
      this._queueSeek()
    }
  }

  keepHistory(ids: readonly string[]): void {
    const warm = this._warmTab
    if (warm && !ids.includes(warm.fileId)) {
      this._cancelWarmTab()
    }
    for (const id of this._history.keys()) {
      if (!ids.includes(id)) this._history.delete(id)
    }
    for (const id of this._archivedHistory.keys()) {
      if (!ids.includes(id)) {
        this._archivedHistory.delete(id)
        this._savedArchive.delete(id)
      }
    }
    for (const id of this._tabPositions.keys()) {
      if (!ids.includes(id)) this._tabPositions.delete(id)
    }
    for (const id of this._recentTabs.keys()) {
      if (!ids.includes(id)) this._recentTabs.delete(id)
    }
    for (const [id, outline] of this._tabOutlines) {
      if (!ids.includes(id)) {
        outline.reader.close()
        this._tabOutlines.delete(id)
      }
    }
  }

  cancelFind(): void {
    this._search?.close()
    this._search = undefined
    this._searchRequest = undefined
    clearTimeout(this._searchTimer)
    this._searchTimer = undefined
    if (this._file) this.port.searching(this._file)
  }

  findDocument(options: DocumentSearchOptions, select: boolean): void {
    const current = this._searchRequest?.options
    if (current?.query === options.query && current.caseSensitive === options.caseSensitive &&
      current.wholeWord === options.wholeWord && current.regexp === options.regexp) return
    this.cancelFind()
    if (!options.query || !this._file) return
    this._searchRequest = { options, select }
    this.port.searching(this._file, { index: -1, count: 0, scanning: true })
    this._startFind()
  }

  navigateFind(direction: 'next' | 'previous'): void {
    if (this._search) this._search.navigate(direction)
    else if (this._searchRequest) this._searchRequest.direction = direction
  }

  jumpToFindMatch(index: number): void {
    this._search?.jumpTo(index)
  }

  cancelFindJump(): void {
    this._search?.cancelJump()
  }

  async replaceSearchMatch(replacement: string): Promise<void> {
    const selection = this._search?.selection
    if (!selection) return
    const { groups, range } = selection
    const text = groups ? buildRegexValue({ match: groups[0] ?? '', subMatches: groups.slice(1) }, replacement) : replacement
    await this._replaceRange(range, text)
  }

  private _refreshFind(): void {
    const options = this._searchRequest?.options
    if (!options || !this._file) return
    this.cancelFind()
    this._searchRequest = { options, select: false }
    this.port.searching(this._file, { index: -1, count: 0, scanning: true })
    this._searchTimer = setTimeout(() => {
      this._searchTimer = undefined
      this._startFind()
    }, 150)
  }

  private _startFind(): void {
    const file = this._file
    const first = this._pages[0]?.disk
    const request = this._searchRequest
    if (!file || !first || !request || this._search || this._loading || this._searchTimer !== undefined) return
    const memory = this._memory
    const patches = this._patches
    const snapshot = this._snapshot
    const search: BufferedDocumentSearch = new BufferedDocumentSearch(request.options, first.count, async index => {
      const pages = await this._readScanPages(file.id, index, first, memory, snapshot)
      return pages.map(({ text, index }) => {
        const edit = patches.get(index)
        return normalizePageText(edit ? applyMarkdownEdits(text, [edit]) : text)
      })
    }, status => this.port.searching(file, status), async(range, match, signal) => {
      const isCurrent = () => this._search === search && !signal.aborted
      if (!isCurrent()) return false
      const editor = this._source || document.activeElement?.closest('.search-bar') ? undefined : this.port.editor()
      this.takeScrollControl()
      const { page, offset } = range.start
      const visible = this._renderedRange
      const inWindow = this._pages.some(item => item.disk.index === page)
      const local = this._sourceOffset(range.start)
      if (this._source || !inWindow || visible && (local < visible.startOffset || local >= visible.endOffset)) {
        const loaded = await this.goTo(page, 'top', false, 0, { page, offset, inset: 72 }, false, { isCurrent })
        if (!loaded || !isCurrent()) return false
      }
      this.dismissRange()
      editor?.domNode.focus({ preventScroll: true })
      this._paintRange(range, false)
      const selection = editor?.getSelectionState()
      this.port.searchRevealed(match)
      if (selection) editor?.setSelection(selection, { preventScroll: true })
      return true
    })
    this._search = search
    if (request.direction) search.navigate(request.direction)
    const selection = this._searchSelection()
    const origin = selection?.start ?? this._captureAnchor() ?? { page: this._center, offset: 0 }
    void search.scan(origin, request.select, selection)
  }

  private async _readScanPages(
    id: string, index: number, first: LargeFilePage, memory: MemoryMarkdownBuffer | undefined, snapshot: string | undefined
  ): Promise<LargeFilePage[]> {
    const pages = memory ? memory.pages(index, LARGE_FILE_SCAN_PAGES) :
      await ipc().invoke('mt::large-file::pages', id, index, LARGE_FILE_SCAN_PAGES, snapshot)
    if (pages.length !== Math.min(LARGE_FILE_SCAN_PAGES, first.count - index) ||
      pages.some((page, offset) => page.index !== index + offset || page.version !== first.version || page.count !== first.count))
      throw new Error('The document changed during scanning')
    return pages
  }

  setOutlineVisible(visible: boolean): void {
    this._outlineVisible = visible
    if (visible) this._startOutline()
    else if (this._outline?.failed) this._resetOutline()
    else if (!this._outlineAnchor) this._pauseOutline()
  }

  onSavingChange(saving: boolean): void {
    if (saving) this._pauseOutline()
    else this._scheduleOutline()
  }

  private _matchingSaveProjection(file: IFileState): BufferedSaveProjection | undefined {
    const projection = file.bufferedSaveProjection
    if (!projection || !file.largeFileVersion || projection.previousVersion === file.largeFileVersion ||
      projection.previousVersion !== this._pages[0]?.disk.version) return
    const draft = projection.savedDraft ? JSON.parse(projection.savedDraft) as LargeFileDraft : undefined
    if (draft?.snapshot === this._snapshot && changedPageEdits(this._patches, new Map(draft?.pages)).next().done)
      return projection
  }

  private _reuseSavedOutline(
    outline: BufferedOutlineStatus, projection: BufferedSaveProjection, patches: ReadonlyMap<number, MarkdownEdit>
  ): void {
    this._pauseOutline()
    const reflow = projection.lineEnding ? 0 : projection.firstReflowedPage
    this._outlinePatches = reflow === undefined && this._outlinePatches === this._patches ? patches : undefined
    if (reflow !== undefined) {
      this._outlineDirtyPage = Math.min(this._outlineDirtyPage ?? reflow, reflow)
      // An edit can move every later page boundary, so the scanner cannot splice in the old suffix.
      this._outlineDirtyThrough = Infinity
    }
    if (reflow !== undefined || outline.failed) {
      this._outline = { ...outline, updating: reflow !== undefined || outline.updating, failed: undefined }
      this.port.outline(this._outline)
    }
  }

  private _pauseOutline(): void {
    this._outlineScan?.abort()
    this._outlineScan = undefined
    clearTimeout(this._outlineTimer)
    this._outlineTimer = undefined
  }

  private _saveTabOutline(file: IFileState): void {
    const { _outline: status, _outlineReader: reader, _memory: memory } = this
    const disk = this._pages[0]?.disk
    if (!status || status.failed || !reader || !disk || (!memory && disk.version !== file.largeFileVersion)) return
    if (memory && !this._patches.size && memory.snapshot(this._patches) !== file.markdown) return
    const nextMemory = memory && this._patches.size ? new MemoryMarkdownBuffer(file.markdown, disk.version) : undefined
    const reflow = memory && nextMemory && memory.firstReflowedPage(nextMemory, this._patches)
    const patches = nextMemory ? new Map<number, MarkdownEdit>() : this._patches
    const indexedPatches = !nextMemory ? this._outlinePatches :
      reflow === undefined && this._outlinePatches === this._patches ? patches : undefined
    this._tabOutlines.set(file.id, {
      status: reflow === undefined ? status : { ...status, updating: true, liveTitles: undefined }, reader,
      version: file.largeFileVersion, snapshot: this._snapshot, markdown: memory && file.markdown, patches,
      indexedPatches,
      dirtyPage: reflow === undefined ? this._outlineDirtyPage : Math.min(reflow, this._outlineDirtyPage ?? Infinity),
      dirtyThrough: reflow === undefined ? this._outlineDirtyThrough : Infinity
    })
    this._outlineReader = undefined
  }

  private _restoreTabOutline(file: IFileState): void {
    const saved = this._tabOutlines.get(file.id)
    if (!saved) return
    this._tabOutlines.delete(file.id)
    if (saved.version !== file.largeFileVersion || saved.snapshot !== this._snapshot ||
      saved.markdown !== (file.bufferedMemory ? file.markdown : undefined) ||
      !changedPageEdits(saved.patches, this._patches).next().done) {
      saved.reader.close()
      return
    }
    this._outline = saved.status
    this._outlineReader = saved.reader
    this._outlinePatches = saved.indexedPatches
    this._patches = saved.patches
    this._outlineDirtyPage = saved.dirtyPage
    this._outlineDirtyThrough = saved.dirtyThrough
    this.port.outline(saved.status)
  }

  invalidateTabOutlines(fileId?: string): void {
    for (const [id, outline] of this._tabOutlines) {
      if (fileId === undefined || fileId === id) {
        outline.reader.close()
        this._tabOutlines.delete(id)
      }
    }
  }

  private _resetOutline(): void {
    this._pauseOutline()
    this._outlineReader?.close()
    this._outlineReader = undefined
    this._outlineDirtyPage = undefined
    this._outlineDirtyThrough = undefined
    this._outlineAnchor = undefined
    this._outline = undefined
    this._outlinePatches = undefined
    this.port.outline()
    this.port.activeHeading(null)
  }

  refreshOutline(): void {
    this._resetOutline()
    this._scheduleOutline()
  }

  private _invalidateOutline(patches: ReadonlyMap<number, MarkdownEdit>): void {
    const outline = this._outline
    if (!outline) return
    let first = Number.POSITIVE_INFINITY
    let last = -1
    const liveTitles = new Map(outline.liveTitles)
    for (const page of changedPageEdits(this._patches, patches)) {
      first = Math.min(first, page)
      last = Math.max(last, page)
      this._updateLiveOutlineTitle(outline, liveTitles, page, patches.get(page))
    }
    if (last < 0) return
    this._outlineDirtyPage = Math.min(this._outlineDirtyPage ?? first, first)
    this._outlineDirtyThrough = Math.max(this._outlineDirtyThrough ?? last, last)
    this._pauseOutline()
    if (!outline.updating || outline.liveTitles || liveTitles.size) {
      this._outline = { ...outline, updating: true, failed: undefined, liveTitles: liveTitles.size ? liveTitles : undefined }
      this.port.outline(this._outline)
    }
    this._scheduleOutline()
  }

  private _updateLiveOutlineTitle(
    outline: BufferedOutlineStatus, titles: Map<string, BufferedOutlineTitle>,
    page: number, patch: MarkdownEdit | undefined
  ): void {
    for (const [slug, title] of titles) {
      if (title.position.page === page) titles.delete(slug)
    }
    const disk = this._pages.find(candidate => candidate.disk.index === page)?.disk
    const editor = this.port.editor()
    if (!this._outlinePatches || !disk || !editor || page >= outline.scannedPages) return
    const last = outline.items[this._headingIndex(outline.items, { page, offset: Infinity })]
    if (last?.position.page !== page) return
    const indexed = this._outlinePatches.get(page)
    if (indexed === patch) return
    const before = normalizePageText(indexed ? applyMarkdownEdits(disk.text, [indexed]) : disk.text)
    const after = normalizePageText(patch ? applyMarkdownEdits(disk.text, [patch]) : disk.text)
    const edits = textChanges(before, after)
    let shift = 0
    for (let index = 0; index < edits.length;) {
      const start = edits[index].start
      const offset = start ? before.lastIndexOf('\n', start - 1) + 1 : 0
      const lineEnd = before.indexOf('\n', start)
      const end = lineEnd < 0 ? before.length : lineEnd
      const adjustedStart = offset + shift
      while (index < edits.length && edits[index].start <= end) {
        const { end: editEnd, start: editStart, text } = edits[index++]
        if (editEnd > end || text.includes('\n')) return
        shift += text.length - (editEnd - editStart)
      }
      if (lineEnd < 0 && page + 1 < outline.pageCount) return
      const heading = outline.items[this._headingIndex(outline.items, { page, offset })]
      const line = before.slice(offset, end)
      const adjustedLine = after.slice(adjustedStart, end + shift)
      if (heading?.position.page !== page || heading.position.offset !== offset) {
        // A preceding syntax change can put later titles inside a container.
        const plainParagraph = /^[\p{L}\p{N}][^<>`~|]*$/u
        if (plainParagraph.test(line) && plainParagraph.test(adjustedLine)) continue
        return
      }
      const atx = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)
      const underline = atx ? undefined : /^\n {0,3}(?:=+|-+)[ \t]*(?=\n|$)/.exec(before.slice(end))
      const headingEnd = end + (underline?.[0].length ?? 0)
      if ((!atx && !underline) || (headingEnd === before.length && page + 1 < outline.pageCount) ||
        edits[index]?.start <= headingEnd) return
      try {
        const [title] = getMarkdownOutline(after.slice(adjustedStart, headingEnd + shift), {
          ...editor.options, frontMatter: false
        }).headings
        if (title?.offset !== 0 || title.lvl !== heading.lvl) return
        titles.set(heading.slug, { content: title.content, contentHtml: title.contentHtml, position: { page, offset: adjustedStart } })
      } catch {
        return
      }
    }
  }

  private _scheduleOutline(): void {
    if ((!this._outlineVisible && !this._outlineAnchor) || this._outlineScan || this._outlineTimer !== undefined) return
    this._outlineTimer = setTimeout(() => {
      this._outlineTimer = undefined
      this._startOutline()
    }, 25)
  }

  private _startOutline(): void {
    const file = this._file
    const first = this._pages[0]?.disk
    const editor = this.port.editor()
    if ((!this._outlineVisible && !this._outlineAnchor) || !file || !first || !editor || this.viewportComplete ||
        this._loading || file.largeFileSaving || (!this._memory && first.version !== file.largeFileVersion) ||
        this._outlineScan || this._outline?.failed || this._outlineTimer !== undefined) return
    const status = this._outline ?? { fileId: file.id, items: [], scannedPages: 0, pageCount: first.count }
    const publishFrom = Math.min(status.scannedPages, first.count)
    const startPage = Math.min(publishFrom, this._outlineDirtyPage ?? publishFrom)
    if (startPage === first.count) return
    const controller = new AbortController()
    const { signal } = controller
    const memory = this._memory
    const patches = this._patches
    const snapshot = this._snapshot
    let items: BufferedOutlineHeading[] = status.items
    this._outlineScan = controller
    if (!this._outline) {
      this._outline = status
      this.port.outline(status)
    }
    const { cjkEmphasis, superSubScript, highlightSyntax, inlineDiff } = editor.options
    const options = { ...getMarkdownToStateOptions(editor.options), cjkEmphasis, superSubScript, highlightSyntax, inlineDiff }
    this._outlineReader ??= new BufferedOutlineReader()
    let percent = Math.floor(100 * status.scannedPages / status.pageCount)
    void this._outlineReader.scan(first.count, startPage, this._outlineDirtyThrough, status.projection, options, signal,
      async index => {
        const pages = await this._readScanPages(file.id, index, first, memory, snapshot)
        return pages.map(({ text, index }) => ({ text, edit: patches.get(index) }))
      },
      ({ start, items: batch, scannedPages, projection, change: diff, replacesProjection }) => {
        const rewound = start !== items.length
        const updating = this._outline?.updating
        const change = diff && status.projection !== undefined ? { ...diff, previousProjection: status.projection } : undefined
        if (replacesProjection && change) {
          items = change.previousEnd === start && !batch.length
            ? status.items : status.items.slice(0, start).concat(batch, status.items.slice(change.previousEnd))
        } else {
          if (rewound || (updating && batch.length && items === status.items)) items = items.slice(0, start)
          for (const heading of batch) items.push(heading)
        }

        // Publish once the new scan covers the displayed range, including any document-wide anchors.
        if (updating && scannedPages < publishFrom) return
        this._outline = { ...status, items, liveTitles: undefined, scannedPages, pageCount: first.count, updating: undefined, projection, change }
        this._outlinePatches = patches
        this._outlineDirtyPage = undefined
        this._outlineDirtyThrough = undefined
        const nextPercent = Math.floor(100 * scannedPages / first.count)
        if (updating || rewound || batch.length || nextPercent !== percent) {
          percent = nextPercent
          this.port.outline(this._outline)
          this.updateOutlineHighlight()
        }
        if (scannedPages === first.count) this._revealPendingAnchor()
      }).catch(error => {
      if (signal.aborted || !this._outline) return
      console.error('Could not load the document outline', error)
      this._outline = { ...this._outline, updating: undefined, failed: true }
      this.port.outline(this._outline)
      this._revealPendingAnchor()
    }).finally(() => {
      if (this._outlineScan === controller) this._outlineScan = undefined
    })
  }

  updateOutlineHighlight(viewportY?: number): void {
    const outline = this._outline
    if (!outline || this.viewportComplete) return
    const container = this.port.editor()?.domNode
    const position = this._source ? this._sourceAnchor : container && this._visibleAnchor(container, viewportY)
    if (!position || position.page >= Math.min(outline.scannedPages, this._outlineDirtyPage ?? Infinity)) return
    const index = this._headingIndex(outline.items, position)
    this.port.activeHeading(outline.items[index]?.slug ?? null)
  }

  private _headingIndex(items: BufferedOutlineHeading[], position: BufferedTextPosition): number {
    let low = 0
    let high = items.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      const candidate = items[middle].position
      if (candidate.page < position.page || candidate.page === position.page && candidate.offset <= position.offset)
        low = middle + 1
      else high = middle
    }
    return low - 1
  }

  indexedAnchorFor(element: Element): string | undefined {
    const items = this._outline?.items
    const position = this._positions.find(candidate => candidate.element === element)
    if (!items || !position || (this._outlineDirtyThrough === Infinity && position.page >= (this._outlineDirtyPage ?? Infinity))) return
    const heading = items[this._headingIndex(items, position)]
    if (heading?.position.page === position.page && heading.position.offset === position.offset)
      return heading.anchor
  }

  revealOutlineAnchor(anchor: string): void {
    const outline = this._outline
    this._outlineAnchor = anchor
    if (outline && (outline.failed || (!outline.updating && outline.scannedPages === outline.pageCount)))
      this._revealPendingAnchor()
    else this._startOutline()
  }

  private _revealPendingAnchor(): void {
    const anchor = this._outlineAnchor
    if (!anchor) return
    this._outlineAnchor = undefined
    const heading = this._outline?.items.find(item => item.anchor === anchor)
    if (heading && heading.position.page < (this._outlineDirtyPage ?? Infinity))
      void this.revealOutlineHeading(heading.slug)
    else this.port.customAnchor(anchor)
  }

  async revealOutlineHeading(slug: string): Promise<void> {
    const outline = this._outline
    if (!outline) return
    const heading = outline.items.find(item => item.slug === slug)
    if (!heading) return
    const title = outline.liveTitles?.get(slug)
    if ((!title || this._outlineDirtyThrough === Infinity) && heading.position.page >= (this._outlineDirtyPage ?? Infinity)) {
      if (outline.updating) this.revealOutlineAnchor(heading.anchor)
      return
    }
    const patches = this._patches
    this.dismissRange()
    this.takeScrollControl()
    const target = { ...(title?.position ?? heading.position), inset: TOC_HEADING_TOP_GAP }
    const loaded = await this.goTo(target.page, 'anchor', false, 0, target, false, {
      isCurrent: () => this._patches === patches && this._outline?.fileId === outline.fileId
    })
    if (loaded) this.port.activeHeading(slug)
  }

  beginOutlineMove(send: BeginOutlineMove): void {
    const outline = this._outline
    const file = this._file
    const editor = this.port.editor()
    if (!outline || outline.updating || outline.failed || outline.scannedPages !== outline.pageCount ||
      !file || file.readOnly || file.largeFileSaving || !editor || this._loading) return
    editor.flush()
    if (outline !== this._outline) return
    const range = this._renderedRange
    const startOffset = range?.startOffset ?? 0
    const markdown = this._sourceSlice()
    const startsDocument = this._pages[0]?.disk.index === 0 && startOffset === 0
    const local = getMarkdownOutline(markdown, { ...editor.options, frontMatter: startsDocument && editor.options.frontMatter })
    const first = local.headings[0] && this._sourcePosition(startOffset + local.headings[0].offset, 0)
    if (!first) return
    const firstHeading = this._headingIndex(outline.items, first)
    if (firstHeading < 0 || local.headings.some((heading, index) => {
      const position = this._sourcePosition(startOffset + heading.offset, 0)
      const item = outline.items[firstHeading + index]
      return !position || item?.position.page !== position.page || item.position.offset !== position.offset
    })) return
    const epoch = this._epoch
    const patches = this._patches
    const endsDocument = this._pages.at(-1)?.disk.index === outline.pageCount - 1 &&
      (!range || range.endOffset === this._sourceLength())
    send({
      outline: local, firstHeading,
      accepts: ([from, , to]) => (to < local.length || endsDocument) &&
        !/<!--\s*\/?(?:tabs|fold)\b/i.test(markdown.slice(from, to)),
      apply: ([from, pivot, to]) => {
        editor.flush()
        if (this._file !== file || this._patches !== patches || this._epoch !== epoch || file.readOnly) return
        const start = this._sourcePosition(startOffset + from, 0)
        const end = this._sourcePosition(startOffset + to, 0)
        if (!start || !end) return
        const raw = this._pages.map(page => page.text).join('')
        const edit = sectionEdit(raw, [
          rawMarkdownOffset(raw, startOffset + from),
          rawMarkdownOffset(raw, startOffset + pivot),
          rawMarkdownOffset(raw, startOffset + to)
        ])
        void this._editDocument({ kind: 'range', range: { start, end }, replacement: edit.text })
      }
    })
  }

  private _searchSelection(): BufferedTextRange | undefined {
    const cursor = this._source ? undefined : this.port.editor()?.getCursorOffset()
    const anchor = this._source ? this._sourceSelection?.anchor : cursor?.anchor && this._renderedPosition(cursor.anchor)
    const focus = this._source ? this._sourceSelection?.focus : cursor?.focus && this._renderedPosition(cursor.focus)
    if (!anchor || !focus) return
    return anchor.page < focus.page || anchor.page === focus.page && anchor.offset <= focus.offset
      ? { start: anchor, end: focus } : { start: focus, end: anchor }
  }

  private async _loadWindow(file: IFileState, index: number): Promise<LargeFilePage[]> {
    const count = this._pages[0]?.disk.count
    if (count) {
      const center = Math.min(index, count - 1)
      const first = Math.max(0, center - 1)
      const last = Math.min(count - 1, center + 1)
      const pages: LargeFilePage[] = []
      for (let page = first; page <= last; page++) {
        const cached = this._cache.get(page)
        if (cached) pages.push(cached)
      }
      if (pages.length === last - first + 1) return pages
    }
    return this._memory ? this._memory.window(index) : ipc().invoke('mt::large-file::window', file.id, index, this._snapshot)
  }

  private _cancelContext(): void {
    const request = this._contextRequest
    if (!request) return
    this._contextRequest = undefined
    if (request.memory) request.memory.abort()
    else void ipc().invoke('mt::large-file::cancel-context', request.file.id, request.id).catch(() => {})
  }

  private async _markdownContext(
    file: IFileState, first: number, last: number, labels: string[],
    references: BufferedReferenceLookup = 'available', draft = file.largeFileEdits ?? ''
  ) {
    this._cancelContext()
    const memory = this._memory ? new AbortController() : undefined
    const request = { id: ++this._contextNumber, file, first, last, references: references === 'complete', memory }
    this._contextRequest = request
    try {
      if (this._memory) return await this._memory.context(first, last, labels, this._patches, memory?.signal, references)
      return await ipc().invoke('mt::large-file::context', file.id, draft, first, last, labels, request.id, false, references)
    } catch (error) {
      if (memory?.signal.aborted) return null
      throw error
    } finally {
      if (this._contextRequest === request) this._contextRequest = undefined
    }
  }

  private _scheduleViewportReferences(delay = 50): void {
    clearTimeout(this._referenceTimer)
    const pending = this._pendingViewportReferences
    if (!pending || this._loading || this._composition) return
    if (this._contextRequest?.references) this._cancelContext()
    this._referenceTimer = setTimeout(() => {
      const { file, first, last, labels } = pending
      if (pending !== this._pendingViewportReferences || this._loading || this._composition) return
      const { largeFileVersion: version, largeFileEdits: draft } = file
      const patches = this._patches
      const epoch = this._epoch
      const wanted = () => pending === this._pendingViewportReferences && epoch === this._epoch &&
        this._file === file && version === file.largeFileVersion && draft === file.largeFileEdits && patches === this._patches
      void this._markdownContext(file, first, last, labels, 'complete').then(context => {
        if (!context || !wanted() || this._composition) return
        this.port.editor()?.flush()
        if (!wanted()) return
        this._pendingViewportReferences = undefined
        if (pending.parsed === this._preparedTab(file, this._center)?.parsed) {
          pending.parsed.external = context
          pending.parsed.pendingLabels = undefined
          pending.parsed.paragraphSpans?.clear()
        }
        pending.apply(context)
      }).catch(error => {
        if (wanted()) console.error('Could not resolve references for the Markdown viewport', error)
      })
    }, delay)
  }

  private _visibleAnchor(container: HTMLElement, top = container.getBoundingClientRect().top): Position | undefined {
    let left = 0
    let right = this._positions.length
    while (left < right) {
      const middle = Math.floor((left + right) / 2)
      const position = this._livePosition(container, this._positions[middle])
      if (position && position.element.getBoundingClientRect().bottom <= top) left = middle + 1
      else right = middle
    }
    const position = this._positions[left]
    if (position) return this._livePosition(container, position)
  }

  private _sourceLocations(pages: Page[], offsets: Parsed['offsets']): SourcePosition[] {
    const positions: SourcePosition[] = []
    const starts: number[] = []
    let length = 0
    for (const page of pages) {
      starts.push(length)
      length += page.normalized.length
    }
    let pageIndex = 0
    offsets.forEach((offset, index) => {
      if (offset === null) return
      while (pageIndex + 1 < starts.length && offset >= starts[pageIndex + 1]) pageIndex++
      positions.push({ index, page: pages[pageIndex].disk.index, offset: offset - starts[pageIndex] })
    })
    return positions
  }

  private _locate(container: HTMLElement, positions: SourcePosition[]): Position[] {
    const root = container.querySelector(':scope > .mu-container')
    return positions.flatMap(position => {
      const element = root?.children[position.index]
      return element instanceof HTMLElement ? [{ ...position, element }] : []
    })
  }

  private _livePosition(container: HTMLElement, position: Position): Position | undefined {
    // Block conversion can replace an element before the viewport refreshes its positions.
    return position.element.isConnected ? position : this._locate(container, [position])[0]
  }

  private _overlap(positions: SourcePosition[], range: MarkdownViewportRange, previousRange?: MarkdownViewportRange): IViewportOverlap | undefined {
    if (!this._positionsReusable) return
    if (previousRange && previousRange.first === range.first && previousRange.end === range.end && range.end === range.first + 1) {
      const shift = (unit: 'row' | 'item', delta: number): IViewportOverlap =>
        ({ unit, previous: Math.max(0, delta), next: Math.max(0, -delta) })
      if (range.table && previousRange.table) return shift('row', range.table.firstRow - previousRange.table.firstRow)
      if (range.list && previousRange.list && !range.list.nested && !previousRange.list.nested)
        return shift('item', range.list.firstItem - previousRange.list.firstItem)
    }
    const key = (position: SourcePosition) => String(position.page) + '/' + String(position.offset)
    const previous = new Map(this._positions.map(position => [key(position), position.index]))
    for (const position of positions) {
      const index = previous.get(key(position))
      if (index !== undefined) return { previous: index, next: position.index }
    }
  }

  private _refreshTableOffsets(): void {
    const previous = this._tableOffsetPages
    if (!previous || previous === this._pages) return
    this._tableOffsetPages = this._pages
    const markdown = this._pages.map(page => page.normalized).join('')
    const projection = textChanges(markdown, previous.map(page => page.normalized).join(''))
    for (const position of this._positions) {
      const offsets = position.tableOffsets
      if (!offsets) continue
      const table = renderedTable(position.element)
      if (!table?.isConnected) {
        position.tableOffsets = undefined
        continue
      }
      const start = mapCanonicalOffset(projection, offsets[0], true)
      const end = mapCanonicalOffset(projection, offsets[offsets.length - 1], false)
      position.tableOffsets = tableRowOffsets(markdown, start, end, table.rows.length, offsets[0] === offsets[1])
    }
  }

  captureScrollPosition(): void {
    const file = this._file
    const last = this._pages.at(-1)
    if (!file || !last || this._loading || !this.port.rememberScrollPosition()) return
    const container = this._source ? this.port.sourceScroller() : this.port.editor()?.domNode
    if (!container?.clientHeight) return
    if (this._atEnd && (!this.viewportComplete || this._scrollbarDriven || this._endLayout)) {
      file.scrollPosition = { page: last.disk.index, offset: last.normalized.length, inset: 0, atEnd: true }
    } else if (container.scrollTop === 0 && this._pages[0].disk.index === 0 && !this._renderedRange?.startOffset) {
      file.scrollPosition = { page: 0, offset: 0, inset: 0, atEnd: false }
    } else {
      const anchor = this._captureAnchor()
      if (anchor) file.scrollPosition = { ...anchor, atEnd: false }
    }
  }

  private _positionedRows(position: Position) {
    if (position.tableOffsets) return positionedTable(position)
    const range = this._renderedRange
    const list = range?.list
    if (!this._positionsReusable || !range || !list || list.nested || position.index !== list.index - range.first) return
    const rows = position.element.children
    if (rows.length + 1 === list.itemOffsets.length) return { rows, offsets: list.itemOffsets }
  }

  private _captureAnchor(): Anchor | undefined {
    if (this._source) return this._sourceAnchor
    const container = this.port.editor()?.domNode
    if (!container) return
    const top = container.getBoundingClientRect().top
    const visible = this._visibleAnchor(container, top)
    if (!visible) return
    const figure = visible.element.getBoundingClientRect()
    if (visible.tableOffsets) this._refreshTableOffsets()
    const positioned = this._positionedRows(visible)
    if (positioned) {
      const { rows, offsets } = positioned
      const index = findRow(rows.length, row => rows[row].getBoundingClientRect().top > top)
      const bounds = rowBounds(rows, figure, index)
      const span = offsets[index + 1] - offsets[index]
      if (bounds.height > 0) {
        // A repeated header shares the source position of the first body row.
        if (!span) return this._sourcePosition(offsets[index], bounds.top + bounds.height - top)
        const local = Math.floor(Math.max(0, top - bounds.top) / bounds.height * span)
        const inset = bounds.top + local / span * bounds.height - top
        return this._sourcePosition(offsets[index] + local, inset)
      }
    }
    const range = this._renderedRange
    const segment = range?.code ?? range?.table ?? range?.paragraph ?? range?.list
    if (range && segment && visible.index === segment.index - range.first) {
      const body = this._clippedBody(visible.element, range)
      if (body && body.height > 0 && top >= body.top && top < body.bottom) {
        const offset = segment.startOffset + Math.floor((top - body.top) / body.height * (segment.endOffset - segment.startOffset))
        return this._sourcePosition(offset, 0)
      }
    }
    return {
      page: visible.page,
      offset: visible.offset,
      inset: figure.top - top
    }
  }

  private _sourceOffset(anchor: BufferedTextPosition, pages = this._pages): number {
    let offset = 0
    for (const page of pages) {
      if (page.disk.index === anchor.page) return offset + Math.min(anchor.offset, page.normalized.length)
      if (page.disk.index > anchor.page) return offset
      offset += page.normalized.length
    }
    return offset
  }

  private _sourcePosition(offset: number, inset: number): Anchor | undefined {
    for (const page of this._pages) {
      if (offset < page.normalized.length || page === this._pages.at(-1)) return { page: page.disk.index, offset, inset }
      offset -= page.normalized.length
    }
  }

  private _progress(anchor: Anchor): void {
    const file = this._file
    const page = this._pages.find(part => part.disk.index === anchor.page)
    if (!file || !page || this._scrollbarDriven) return
    this.port.progress(file, (page.disk.index + Math.min(anchor.offset / Math.max(page.normalized.length, 1), 1)) / page.disk.count)
  }

  private async _prepareWindow(
    diskPages: LargeFilePage[], patches: ReadonlyMap<number, MarkdownEdit>, editor: Muya,
    parser: MarkdownParserWorker, wanted: () => boolean,
    { readContext, readPages, styled }: {
      readContext: (first: number, last: number, ...args: Parameters<ReadContext>) => ReturnType<ReadContext>
      readPages: (first: number, count: number) => LargeFilePage[] | Promise<LargeFilePage[]>
      styled: boolean
    }
  ): Promise<PreparedWindow | null> {
    let first = diskPages[0].index
    let last = diskPages[diskPages.length - 1].index
    const count = diskPages[0].count
    let context = styled && diskPages.length < count ? await readContext(first, last, []) : undefined
    if (context === null || !wanted()) return null
    if (context?.mediaPages) {
      const { first: mediaFirst, last: mediaLast } = context.mediaPages
      const before: LargeFilePage[] = []
      const after: LargeFilePage[] = []
      for (let index = mediaFirst; index < first; index += LARGE_FILE_SCAN_PAGES) {
        before.push(...await readPages(index, Math.min(first - index, LARGE_FILE_SCAN_PAGES)))
        if (!wanted()) return null
      }
      for (let index = last + 1; index <= mediaLast; index += LARGE_FILE_SCAN_PAGES) {
        after.push(...await readPages(index, Math.min(mediaLast - index + 1, LARGE_FILE_SCAN_PAGES)))
        if (!wanted()) return null
      }
      diskPages = [...before, ...diskPages, ...after]
      first = mediaFirst
      last = mediaLast
      context = diskPages.length < count ? await readContext(first, last, []) : undefined
      if (context === null || !wanted()) return null
    }
    const pages = diskPages.map(page => {
      const edit = patches.get(page.index)
      return visiblePage(page, edit ? applyMarkdownEdits(page.text, [edit]) : page.text)
    })
    const markdown = pages.map(page => page.normalized).join('')
    const options = getMarkdownToStateOptions({
      ...editor.options,
      frontMatter: first === 0,
      preserveLeadingEmptyParagraphs: first === 0,
      preserveTrailingEmptyParagraphs: last === count - 1
    })
    const definitions: ReadContext | undefined = diskPages.length < count
      ? (labels, references) => readContext(first, last, labels, references) : undefined
    const parsed = styled ? await this._parseWindow(markdown, options, parser, wanted, context, definitions) : {}
    return parsed && wanted() ? { diskPages, pages, markdown, parsed } : null
  }

  private async _parseWindow(
    markdown: string, options: ReturnType<typeof getMarkdownToStateOptions>,
    parser: MarkdownParserWorker, wanted: () => boolean, context?: BufferedMarkdownContext, readContext?: ReadContext
  ): Promise<ParsedWindow | null> {
    const prefix = (context?.openingFence ? context.openingFence + '\n' : '') || context?.openingTable ||
      (context?.openingList ? context.openingList + '\n' : '')
    const input = prefix + markdown
    const parsed = await parser.parse(input, options, 'preview')
    if (!wanted()) return null
    const result = parsed?.offsets ? { state: parsed.state, offsets: parsed.offsets } : parseMarkdownWithSourceOffsets(input, options)
    const state = result.state.slice()
    const offsets = sourceOffsetsWithoutPrefix(result.offsets, prefix)
    let orderedList: ParsedWindow['orderedList']
    if (context?.orderedListStart !== undefined) {
      const marker = context.orderedListOffset ?? 0
      let index = 0
      for (let i = 0; i < offsets.length; i++) {
        const offset = offsets[i]
        if (offset === null) continue
        if (offset > marker) break
        index = i
      }
      const list = state[index]
      const quoteDepth = context.orderedListQuoteDepth
      if (getOrderedListStart(list, quoteDepth) !== undefined) {
        state[index] = withOrderedListStart(list, context.orderedListStart, quoteDepth)
        orderedList = { index, quoteDepth }
      }
    }
    const prepared = { state, offsets }
    const labels = readContext ? getViewportReferenceLabels(prepared.state) : []
    const external = readContext && labels.length ? await readContext(labels, 'available') : undefined
    if (external === null || !wanted()) return null
    return {
      context, prepared, external, orderedList, hasDefinitions: input.includes(']:'),
      pendingLabels: external?.referencesPending ? labels : undefined
    }
  }

  async goTo(
    index: number, placement: Placement = 'top', focus = false, fraction = 0, previous?: Anchor, fromScrollbar = false,
    { selection, preventSelectionScroll, historyCaret, archive, trackScroll, preserveSavedView, scrollEdge, wheelHandoff, isCurrent }: WindowLoadOptions = {}
  ): Promise<boolean> {
    const file = this._file
    const editor = this.port.editor()
    if (!file || !editor || missingSource(file) || file.bufferedViewportStatus) return false
    this._cancelContext()
    this._stopFollowingEnd()
    const epoch = ++this._epoch
    this._loading = true
    this._scrollLoadEpoch = trackScroll ? epoch : undefined
    this._caretScrollEpoch = trackScroll || scrollEdge ? epoch : undefined
    this._wheelHandoff = wheelHandoff
    const container = editor.domNode
    const outgoingPatches = this._patches
    const version = file.largeFileVersion
    try {
      const rebase = this._historyRebases.get(file.id)
      if (rebase) await rebase.promise
      if (epoch !== this._epoch) return false
      const pending = trackScroll && this._matchingTab(file, index, this._warmScroll)
      if (pending && !pending.ready) await pending.promise
      if (epoch !== this._epoch) return false
      editor.flush()
      const warmedScroll = this._matchingTab(file, index, this._warmScroll)?.ready
      // Many DOM slices fit in one disk window. Advancing a slice must not cancel the next window's read.
      if (!trackScroll || index !== this._center || warmedScroll) this._cancelWarmScroll()
      const warm = archive ? undefined : warmedScroll ?? this._preparedTab(file, index)
      if (warm && this._warmTab?.ready === warm) this._warmTab = undefined
      if (this._warmTab?.fileId === file.id) this._cancelWarmTab()
      let diskPages = archive ? await ipc().invoke('mt::large-file::window', file.id, Math.max(index, 0), archive.snapshot)
        : warm?.diskPages ?? await this._loadWindow(file, Math.max(index, 0))
      if (epoch !== this._epoch) return false
      const acceptsSeek = (target: Seek | undefined) => {
        const last = diskPages[diskPages.length - 1].index
        return target && target.page >= diskPages[0].index &&
          (target.page < last || target.page === last && last === diskPages[0].count - 1)
      }
      if (fromScrollbar && !acceptsSeek(this._seekTarget)) return false
      if (!warm) editor.flush()
      const edits = this._memory ? this._patches : file.largeFileEdits
      const patches = archive?.patches ?? this._patches
      const styled = !this._source || this.port.splitMode()
      const wanted = () => epoch === this._epoch && (!isCurrent || isCurrent()) &&
        (!fromScrollbar || !!acceptsSeek(this._seekTarget))
      const memory = this._memory
      const snapshot = archive ? archive.snapshot : this._snapshot
      // The synchronous tab watcher runs before the store clears the outgoing outline.
      if (warm && !trackScroll) await Promise.resolve()
      const window = warm ?? await this._prepareWindow(diskPages, patches, editor, this._parser, wanted, {
        readContext: (first, last, labels, references) => this._markdownContext(file, first, last, labels, references, archive?.draft),
        readPages: (first, count) => memory ? memory.pages(first, count) : ipc().invoke('mt::large-file::pages', file.id, first, count, snapshot),
        styled
      })
      if (!window || !wanted()) return false
      diskPages = window.diskPages
      const { pages, markdown, parsed } = window
      const first = diskPages[0].index
      const last = diskPages[diskPages.length - 1].index
      const { context, prepared, external, pendingLabels } = parsed
      const fencePrefix = context?.openingFence ? context.openingFence + '\n' : ''
      const tablePrefix = context?.openingTable ?? ''
      const listPrefix = context?.openingList ? context.openingList + '\n' : ''
      const prefix = fencePrefix || tablePrefix || listPrefix
      editor.flush()
      if (archive && (outgoingPatches !== this._patches || version !== file.largeFileVersion || file.largeFileSaving || file.readOnly))
        return false
      if (edits !== (this._memory ? this._patches : file.largeFileEdits)) {
        if (fromScrollbar && this._seekTarget) this._seekTarget = { ...this._seekTarget }
        if (trackScroll && !archive) {
          const anchor = this._captureAnchor() ?? previous
          const range = this._renderedRange
          const offset = range && scrollEdge && this._sourcePosition(scrollEdge.direction > 0 ? range.endOffset : range.startOffset, 0)
          return this.goTo(index, placement, focus, fraction, anchor, fromScrollbar, {
            trackScroll, scrollEdge: offset && scrollEdge && { ...scrollEdge, position: offset },
            wheelHandoff: this._wheelHandoff, isCurrent
          })
        }
        return false
      }
      const seek = fromScrollbar ? this._seekTarget : undefined
      if (seek) {
        index = seek.page
        fraction = seek.fraction
        placement = seek.atEnd ? 'bottom' : 'top'
      }
      const center = diskPages[Math.max(0, Math.min(index, last) - first)]
      const latest = trackScroll ? this._captureAnchor() : undefined
      if (latest && (latest.page < first || latest.page > last))
        return this.goTo(latest.page, 'anchor', false, 0, latest, false, { trackScroll, scrollEdge, wheelHandoff: this._wheelHandoff })
      const anchor = latest ?? previous ?? (placement === 'anchor' ? this._captureAnchor() : undefined)
      const editorFocused = container.contains(document.activeElement)
      const sameVersion = !archive && this._pages[0]?.disk.version === center.version
      const previousPages = this._pages
      const previousRange = this._renderedRange
      // Parsing a saved viewport would discard live empty paragraphs even when its Markdown is identical.
      const keepView = preserveSavedView && !this._source && previousRange && previousPages[0]?.disk.index === first &&
        previousPages.map(page => page.normalized).join('').slice(0, previousRange.endOffset) === markdown.slice(0, previousRange.endOffset)
      const cursor = !this._caretEvicted && !archive && !keepView && (placement === 'anchor' || preserveSavedView) && !this._source && editorFocused &&
        previousPages[0]?.disk.index === first ? editor.getCursorOffset() : null
      if (archive) archive.commit()
      if (!keepView) this._pendingViewportReferences = undefined
      this._center = center.index
      this._atEnd = placement === 'bottom'
      this._pages = pages
      const recent = this._recentTabs.get(file.id)
      if (recent?.ready !== window || center.index !== recent.index) {
        this._recentTabs.delete(file.id)
        this._recentTabs.set(file.id, {
          fileId: file.id, key: file.largeFileVersion ?? file.markdown, draft: file.largeFileEdits, index: center.index,
          memory: this._memory && !this._canReuseCachedWindow(file) ? { buffer: this._memory, patches: this._patches } : undefined,
          settings: this._warmSettings(), ready: window
        })
        if (this._recentTabs.size > 2) {
          const oldest = this._recentTabs.keys().next().value
          if (oldest !== undefined) this._recentTabs.delete(oldest)
        }
      }
      for (const key of this._cache.keys()) {
        if (key < first || key > last) this._cache.delete(key)
      }
      for (const page of diskPages) this._cache.set(page.index, page)
      const centerLength = this._pages.find(page => page.disk.index === center.index)?.normalized.length ?? 0
      const destination = anchor && anchor.page >= first && anchor.page <= last
        ? anchor : { page: center.index, offset: Math.floor(centerLength * fraction), inset: center.index > 0 ? 20 : 0 }
      container.setAttribute('data-large-file', '')
      this.port.remember(file, center.index)
      if (!fromScrollbar && !this._scrollbarDriven) {
        if (placement === 'bottom') this.port.progress(file, 1)
        else this._progress(destination)
      }
      if (keepView) {
        this._retainSavedView(file, container, previousPages, previousRange, markdown, diskPages[0].sizeBytes)
        return true
      }
      const edge = scrollEdge && scrollEdge.position.page >= first && scrollEdge.position.page <= last
        ? { offset: this._sourceOffset(scrollEdge.position), direction: scrollEdge.direction, distance: scrollEdge.distance } : undefined
      // Muya only needs offscreen paragraphs for reference definitions. Most windows have none.
      const referenceBlocks = parsed.hasDefinitions ? prepared?.state : undefined
      const outside = (range: MarkdownViewportRange, definitions = external): OutsideViewport => ({
        before: [
          ...(definitions?.definitionsBefore.map(text => ({ name: 'paragraph' as const, text })) ?? []),
          ...(referenceBlocks?.slice(0, range.first) ?? [])
        ],
        after: [
          ...(referenceBlocks?.slice(range.end) ?? []),
          ...(definitions?.definitionsAfter.map(text => ({ name: 'paragraph' as const, text })) ?? [])
        ]
      })
      const paragraphSpans: ParagraphSpans = parsed.paragraphSpans ??= new Map()
      const limitRows = (range: MarkdownViewportRange, document: Parsed, offset: number, rows: number, columns: number, measuredChars = 0) =>
        limitListViewportItems(
          limitParagraphViewport(
            limitTableViewportRows(
              limitFencedViewportRows(range, document.state, document.offsets, markdown, offset, fencePrefix, rows),
              document.state, document.offsets, markdown, offset, tablePrefix, rows
            ),
            document.state, document.offsets, markdown, offset, rows, columns, () => {
              const context = outside({ first: 0, end: document.state.length, startOffset: 0, endOffset: markdown.length })
              return {
                options: editor.options,
                labels: new ReferenceDefinitionIndex().collect([...context.before, ...document.state, ...context.after])
              }
            }, paragraphSpans, measuredChars
          ),
          document.state, document.offsets, markdown, offset,
          Math.max(8, Math.ceil(rows * (scrollEdge ? 1.25 : 0.65))), context?.openingList
        )
      if (this._source) {
        this._positionsReusable = false
        this._sourceRevision = epoch
        this._sourceAnchor = placement === 'bottom' ? { page: last, offset: this._pages.at(-1)?.normalized.length ?? 0, inset: 0 } : destination
        const offset = this._sourceOffset(this._sourceAnchor)
        const height = container.closest('.document-body')?.clientHeight ?? 680
        const font = Math.max(12, Number(editor.options.fontSize) || 16)
        const saved = this._tabPositions.get(file.id)
        const scope = saved?.source && previous === saved.anchor && saved.source.first === first && saved.source.last === last &&
          this._matchesSourceScope(file, saved.source) ? saved.source : undefined
        // Preview input reaches the source through the next scroll event. The opening slice must cover both steps.
        const sourceHeight = Math.max(240, height * (edge ? 1.4 : 2.25))
        const range = scope ? scope.range : prepared ? limitRows(
          selectMarkdownViewport(prepared.state, prepared.offsets, markdown.length, offset, sourceHeight, font * 1.6, 60,
            { mode: 'source', scrollEdge: edge }),
          prepared, offset, Math.max(12, Math.ceil(height / (font * 1.4) * 2)), 60
        ) : undefined
        this._renderedRange = range
        const continuation = parsed.orderedList
        const continuedIndex = range && continuation && continuation.index >= range.first && continuation.index < range.end
          ? continuation.index : undefined
        const numberedIndex = range?.list?.index ?? continuedIndex ?? range?.first
        const quoteDepth = numberedIndex === continuedIndex ? continuation?.quoteDepth : undefined
        const orderedStart = numberedIndex === undefined ? undefined : getOrderedListStart(prepared?.state[numberedIndex], quoteDepth)
        const shared = range && previousRange && previousPages === pages && trackScroll
          ? Math.max(previousRange.first, range.first) : undefined
        this._sourceSyntax = scope ? scope.syntax : range ? {
          overlap: shared !== undefined && previousRange && shared < Math.min(previousRange.end, range.end)
            ? { previous: shared - previousRange.first, next: shared - range.first } : undefined,
          prefix: range.code?.clippedStart ? range.code.opening :
            range.table?.clippedStart ? range.table.prefix : range.list?.nested?.prefix || (range.first === 0 ? prefix : ''),
          ...outside(range),
          orderedList: numberedIndex !== undefined && orderedStart !== undefined
            ? { index: numberedIndex - range.first, start: orderedStart + (range.list?.nested ? 0 : range.list?.firstItem ?? 0), quoteDepth }
            : undefined
        } : undefined
        const startOffset = range?.startOffset ?? 0
        const endOffset = range?.endOffset ?? markdown.length
        let visibleSelection: LargeFileSourceWindow['selection'] = this._visibleRange()
        let focusSource = focus
        const sourceSelection = selection ?? scope?.selection
        if (sourceSelection && !visibleSelection) {
          const localOffset = (point: Anchor) => {
            if (point.page < first || point.page > last) return
            const offset = this._sourceOffset(point)
            if (offset >= startOffset && offset <= endOffset) return offset - startOffset
          }
          const start = localOffset(sourceSelection.anchor)
          const end = localOffset(sourceSelection.focus)
          if (start !== undefined && end !== undefined) {
            const { anchorSticky, focusSticky } = sourceSelection
            visibleSelection = { start, end, anchorSticky, focusSticky }
            focusSource = true
            // The source view does not report caret changes while installing the window.
            this.rememberSourceSelection(epoch, start, end, anchorSticky, focusSticky)
          }
        }
        container.toggleAttribute('data-virtual-document', !this.viewportComplete)
        this.port.publish(file, this.complete ? markdown : undefined, !this.viewportComplete, diskPages[0].sizeBytes)
        this.port.showSource({
          documentId: file.id, revision: epoch, startsDocument: first === 0 && !range?.startOffset,
          endsDocument: last === diskPages[0].count - 1 && endOffset === markdown.length,
          markdown: markdown.slice(startOffset, endOffset), offset: offset - startOffset,
          inset: destination.inset, end: placement === 'bottom', focus: focusSource, syntax: this._sourceSyntax, selection: visibleSelection,
          scrolling: trackScroll
        })
        const syntax = this._sourceSyntax
        if (pendingLabels && range && syntax) {
          this._pendingViewportReferences = { file, parsed, first, last, labels: pendingLabels, apply: definitions => {
            this._sourceSyntax = { ...syntax, ...outside(range, definitions) }
            this.port.updateSourceSyntax(file.id, epoch, this._sourceSyntax)
          } }
        }
        if (seek === this._seekTarget && seek) this._cancelSeek()
        return true
      }
      if (!prepared) return false
      const target = placement === 'bottom' ? markdown.length : this._sourceOffset(destination)
      const fontSize = Math.max(12, Number(editor.options.fontSize) || 16)
      const viewportHeight = Math.max(200, container.clientHeight)
      const columns = Math.max(30, Math.floor(container.clientWidth * 0.65 / (fontSize * 0.55)))
      const saved = this._tabPositions.get(file.id)
      const layout = container.closest('.document-body')?.parentElement ?? container
      const savedVisual = saved && previous === saved.anchor && saved.visual?.first === first && saved.visual.last === last &&
        saved.visual.content === (file.bufferedMemory ? file.markdown : file.largeFileEdits) ? saved.visual : undefined
      const visual = savedVisual?.width === layout.clientWidth && savedVisual.height === container.clientHeight ? savedVisual : undefined
      // Hidden link destinations can leave a character-based slice shorter than the viewport.
      const paragraph = scrollEdge && previousRange?.paragraph
      const element = paragraph && previousRange && this._positions[paragraph.index - previousRange.first]?.element
      const body = element && previousRange && this._clippedBody(element, previousRange)
      const measuredChars = paragraph && body && body.height > 0
        ? Math.ceil(paragraph.text.length * viewportHeight * 2.5 / body.height) : 0
      const range = visual?.range ?? limitRows(
        selectMarkdownViewport(prepared.state, prepared.offsets, markdown.length, target, viewportHeight, fontSize * 1.6, columns, { scrollEdge: edge }),
        prepared, target, Math.max(12, Math.ceil(viewportHeight / (fontSize * 1.4) * 2.25)), columns, measuredChars
      )
      this._renderedRange = range
      this._syntheticFence = {
        opening: !!range.code?.clippedStart || !!fencePrefix && range.first === 0 && hasFencedBoundary(prepared.state[0], 'first'),
        closing: !!range.code?.clippedEnd ||
          !!context?.endsInsideFence && range.end === prepared.state.length && hasFencedBoundary(prepared.state.at(-1), 'last')
      }
      this._syntheticTable = !!range.table?.clippedStart || !!tablePrefix &&
        range.first === 0 && prepared.state[0]?.name === 'table'
      const firstState = prepared.state[0]
      const syntheticList = range.list?.nested?.prefix || (range.first === 0 &&
        (firstState?.name === 'order-list' || firstState?.name === 'bullet-list' || firstState?.name === 'task-list') ? listPrefix : '')
      this._syntheticList = syntheticList.split('\n').length - 1
      container.toggleAttribute('data-virtual-document', !this.viewportComplete)
      this.port.publish(file, this.complete ? markdown : undefined, !this.viewportComplete, diskPages[0].sizeBytes)
      const visibleOffsets = prepared.offsets.slice(range.first, range.end)
      const visibleStates = prepared.state.slice(range.first, range.end)
      if (range.code) {
        const index = range.code.index - range.first
        visibleStates[index] = visibleFenceText(visibleStates[index], range.code.text)
        if (range.code.clippedStart) visibleOffsets[index] = range.code.startOffset
      }
      if (range.table) {
        const { firstRow, endRow, clippedStart, startOffset } = range.table
        const index = range.table.index - range.first
        const table = visibleStates[index]
        if (table.name === 'table') {
          visibleStates[index] = { ...table, children: [table.children[0], ...table.children.slice(firstRow + 1, endRow + 1)] }
          if (clippedStart) visibleOffsets[index] = startOffset
        }
      }
      if (range.paragraph) {
        const { index, startOffset, text } = range.paragraph
        const slot = index - range.first
        const block = visibleStates[slot]
        if (block.name === 'paragraph') {
          visibleStates[slot] = { ...block, text }
          visibleOffsets[slot] = startOffset
        }
      }
      if (range.list) {
        const { index, firstItem, endItem, startOffset, nested } = range.list
        const slot = index - range.first
        visibleStates[slot] = listVisibleItems(visibleStates[slot], firstItem, endItem, nested)
        visibleOffsets[slot] = startOffset
      }
      const positions = this._sourceLocations(pages, visibleOffsets)
      if (!this.viewportComplete) {
        for (const position of positions) {
          const index = position.index
          const table = visibleStates[index]
          const start = visibleOffsets[index]
          if (table.name !== 'table' || start == null) continue
          const end = Math.min(range.endOffset, prepared.offsets[range.first + index + 1] ?? markdown.length)
          position.tableOffsets = tableRowOffsets(markdown, start, end, table.children.length, index === 0 && this._syntheticTable)
        }
      }
      const oldCaret = editorFocused ? document.getSelection()?.anchorNode : null
      this.port.show(
        file, markdown.slice(range.startOffset, range.endOffset), visibleStates,
        outside(range),
        sameVersion ? this._overlap(positions, range, previousPages === pages ? previousRange : undefined) : undefined
      )
      this._rendered = editor.getMarkdown()
      this._placeholder = undefined
      // Muya resolves the active highlight from the selection within the new slice, not the global match number.
      const hit = this._search?.selection?.range
      if (hit && !this._documentRange && document.activeElement?.closest('.search-bar') &&
          hit.start.page >= this._pages[0].disk.index && hit.end.page <= this._pages[this._pages.length - 1].disk.index &&
          this._sourceOffset(hit.start) >= range.startOffset && this._sourceOffset(hit.end) <= range.endOffset) {
        this._paintRange(hit, false)
      }
      this.port.refreshHighlights?.(file.id)
      this._positions = this._locate(container, positions)
      this._positionsReusable = true
      this._tableOffsetPages = this._positions.some(position => position.tableOffsets) ? pages : undefined
      if (pendingLabels) {
        this._pendingViewportReferences = { file, parsed, first, last, labels: pendingLabels, apply: definitions => {
          const anchor = this._captureAnchor()
          const revision = editor.editor.inlineEngine.referenceContextRevision
          editor.updateViewportReferenceDefinitions(outside(range, definitions))
          if (anchor && !this._atEnd && revision !== editor.editor.inlineEngine.referenceContextRevision)
            this._reveal(container, 'anchor', anchor)
        } }
      }
      if (savedVisual && savedVisual.range.startOffset === range.startOffset && savedVisual.range.endOffset === range.endOffset)
        editor.editor.compactBlocks.restoreExpandedPaths(savedVisual.expanded)
      if (visual) {
        container.scrollTop = visual.top
        this._lastScrollTop = container.scrollTop
        this._restoredScroll = container.scrollTop
      } else this._reveal(container, placement, destination)
      const retainedCursor = previousRange?.startOffset === range.startOffset ? cursor : null
      const historySelection = historyCaret && editorFocused && !retainedCursor
        ? { anchor: historyCaret, focus: historyCaret } : undefined
      const restoredSelection = selection ?? historySelection
      // A focused contenteditable can synthesize a caret at the first block when its old node is removed.
      if (restoredSelection || focus || retainedCursor) this._caretEvicted = false
      else if ((trackScroll || scrollEdge) && editorFocused && (!oldCaret || !container.contains(oldCaret) ||
          document.getSelection()?.anchorNode !== oldCaret)) this._caretEvicted = true
      if (restoredSelection) {
        const sourceText = markdown.slice(range.startOffset, range.endOffset)
        const trimmed = sourceText.replace(/[ \t\n]+$/, '')
        const finalLineStart = trimmed.lastIndexOf('\n') + 1
        const marker = /^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})$/.exec(trimmed.slice(finalLineStart))?.[1]
        let lastBlock = visibleStates.at(-1)
        while (lastBlock?.name === 'block-quote') lastBlock = lastBlock.children.at(-1)
        const closesCode = !this._syntheticFence.closing && lastBlock?.name === 'code-block' &&
          lastBlock.meta.type === 'fenced' && marker?.[0] === (lastBlock.meta.fenceChar ?? '`') &&
          marker.length >= (lastBlock.meta.fenceLength ?? 3)
        const editableEnd = closesCode ? finalLineStart : sourceText.length
        const locate = (point: BufferedTextPosition) => {
          const offset = Math.max(0, this._sourceOffset(point) - range.startOffset)
          // The closing delimiter and the final Markdown newline have no editable caret position.
          if (offset >= editableEnd) return 'end' as const
          const lines = sourceText.slice(0, offset).split('\n')
          return {
            line: lines.length - 1 + Number(this._syntheticFence.opening) + (this._syntheticTable ? 2 : 0),
            ch: lines.at(-1)?.length ?? 0
          }
        }
        editor.domNode.focus({ preventScroll: true })
        editor.setCursorByOffset({ anchor: locate(restoredSelection.anchor), focus: locate(restoredSelection.focus) },
          { preventScroll: preventSelectionScroll || !!historySelection })
      } else if (focus) {
        const lines = this._rendered.trimEnd().split('\n')
        const line = placement === 'bottom'
          ? Math.max(0, lines.length - 1 - Number(this._syntheticFence.closing))
          : Number(this._syntheticFence.opening)
        const ch = placement === 'bottom' ? lines[line].length : 0
        editor.domNode.focus({ preventScroll: true })
        editor.setCursorByOffset({ anchor: { line, ch }, focus: { line, ch } })
      } else if (retainedCursor) {
        const scrollTop = container.scrollTop
        editor.setCursorByOffset(retainedCursor, { preventScroll: !!historyCaret || preserveSavedView })
        container.scrollTop = scrollTop
      }
      if (placement === 'bottom') {
        this._reveal(container, placement, destination)
        this._followEnd(container, destination, epoch)
      }
      this._paintRange()
      if (seek === this._seekTarget && seek) this._cancelSeek()
      if (wheelHandoff && this._wheelHandoff === wheelHandoff && wheelHandoff.pixels &&
          !this._composition && !file.largeFileSaving) container.scrollTop += wheelHandoff.pixels
      return true
    } catch (error) {
      if (epoch === this._epoch) {
        this._cache.clear()
        if (fromScrollbar) throw error
        this.port.error(error)
      }
      return false
    } finally {
      if (epoch === this._epoch) {
        this._loading = false
        this._scrollLoadEpoch = undefined
        this._wheelHandoff = undefined
        this._scheduleViewportReferences(0)
        this.flushHistoryActions()
        this._startFind()
        this._scheduleOutline()
        this.updateOutlineHighlight()
      }
    }
  }

  private _retainSavedView(
    file: IFileState, container: HTMLElement, previousPages: Page[], range: MarkdownViewportRange,
    markdown: string, sizeBytes: number
  ): void {
    this._positions = this._positions.map(position => {
      const rebased = this._sourcePosition(this._sourceOffset(position, previousPages), 0)
      return rebased ? { ...position, page: rebased.page, offset: rebased.offset } : position
    })
    this._restoredScroll = this._lastScrollTop = container.scrollTop
    container.toggleAttribute('data-virtual-document', !this.viewportComplete)
    this.port.publish(file, this.complete ? markdown : undefined, !this.viewportComplete, sizeBytes)
  }

  private _reveal(container: HTMLElement, placement: Placement, anchor: Anchor): void {
    const target = placement === 'bottom' ? this._positions.at(-1) : this._positionAt(anchor)
    if (!target || (placement === 'top' && anchor.page === 0 && anchor.offset === 0)) container.scrollTop = 0
    else {
      const top = container.getBoundingClientRect().top
      if (placement === 'bottom') {
        container.scrollTop += target.element.getBoundingClientRect().bottom - top - container.clientHeight + 24
      } else {
        container.scrollTop += this._positionBounds(target, this._sourceOffset(anchor)).top - top - anchor.inset
      }
    }
    this._restoredScroll = container.scrollTop
    this._lastScrollTop = container.scrollTop
  }

  private _positionAt(anchor: BufferedTextPosition, offset = this._sourceOffset(anchor)): Position | undefined {
    if (this._tableOffsetPages) {
      this._refreshTableOffsets()
      const table = this._positions.find(position => {
        const offsets = position.tableOffsets
        return offsets && offsets[0] <= offset && offset < offsets[offsets.length - 1]
      })
      if (table) return table
    }
    // The first line of a list or paragraph can be on the page before the anchor.
    let target = this._positions[0]
    for (const position of this._positions) {
      if (position.page > anchor.page || position.page === anchor.page && position.offset > anchor.offset) break
      target = position
    }
    return target
  }

  private _positionBounds(target: Position, offset: number): Pick<DOMRect, 'top' | 'bottom'> {
    const figure = target.element.getBoundingClientRect()
    const positioned = this._positionedRows(target)
    if (positioned) {
      const { rows, offsets } = positioned
      if (offset >= offsets[0] && offset < offsets[rows.length]) {
        const index = findRow(rows.length, row => offsets[row] > offset)
        const bounds = rowBounds(rows, figure, index)
        const top = bounds.top + (offset - offsets[index]) / (offsets[index + 1] - offsets[index]) * bounds.height
        return { top, bottom: top }
      }
    }
    const range = this._renderedRange
    const segment = range?.code ?? range?.table ?? range?.paragraph ?? range?.list
    if (range && segment && target.index === segment.index - range.first &&
        offset >= segment.startOffset && offset < segment.endOffset) {
      const body = this._clippedBody(target.element, range)
      if (body) {
        const top = body.top + (offset - segment.startOffset) / (segment.endOffset - segment.startOffset) * body.height
        return { top, bottom: top }
      }
    }
    return figure
  }

  private _clippedBody(element: HTMLElement, range: MarkdownViewportRange): Pick<DOMRect, 'top' | 'bottom' | 'height'> | undefined {
    if (range.table) {
      const rows = element.querySelector('table')?.rows
      const first = rows?.item(1)
      const last = rows?.item(rows.length - 1)
      if (!first || !last) return

      // The repeated header is outside the sliced source range.
      const top = first.getBoundingClientRect().top
      const bottom = last.getBoundingClientRect().bottom
      return { top, bottom, height: bottom - top }
    }
    if (range.list) return element.getBoundingClientRect()
    const selector = range.code ? '.mu-codeblock-content' : '.mu-paragraph-content'
    return element.querySelector(selector)?.getBoundingClientRect()
  }

  onWheel(event: WheelEvent): void {
    const container = this.port.editor()?.domNode
    const vertical = !!container && event.target instanceof Node && container.contains(event.target) &&
      !event.ctrlKey && !event.shiftKey && !!event.deltaY && Math.abs(event.deltaY) >= Math.abs(event.deltaX)
    this.takeScrollControl(vertical)
    if (!container || !vertical || !this._file || this._source || this._composition ||
        this._file.largeFileSaving || this.viewportComplete) return
    const direction = Math.sign(event.deltaY)
    if (this._warmScroll && this._warmScroll.direction !== direction) this._cancelWarmScroll()
    if (this._wheelHandoff && this._wheelHandoff.direction !== direction) this._wheelHandoff.pixels = 0
    if (!atScrollLimit(container, direction) || !wheelCanReachEditor(event, container, direction)) return
    const height = container.clientHeight
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? height : event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? parseFloat(getComputedStyle(container).lineHeight) || 16 : 1
    // Chromium can apply part of a passive wheel event before dispatching it at a temporary boundary.
    const consumed = Math.max(0, direction * (container.scrollTop - this._lastScrollTop))
    const remaining = Math.max(0, Math.abs(event.deltaY * unit) - consumed)
    const pixels = container.scrollHeight > height + 1 ? direction * Math.min(height, remaining) : 0
    if (!this._loading) {
      this.onScroll(direction, pixels)
      return
    }
    const handoff = this._wheelHandoff
    if (handoff?.direction !== direction) return
    this._lastScrollTop = container.scrollTop
    // Bound the delayed movement so a long IO wait cannot turn one handoff into a multi-screen jump.
    handoff.pixels = direction * Math.min(height, Math.abs(handoff.pixels + pixels))
  }

  onScroll(wheelDirection?: number, pixels = 0): void {
    const container = this.port.editor()?.domNode
    if (!container || !this._file || this._source || this._scrollbarDriven || this._composition || this._file.largeFileSaving) return
    if (this._loading) {
      if (this._scrollLoadEpoch === this._epoch) this._lastScrollTop = container.scrollTop
      return
    }
    if (!wheelDirection && Math.abs(container.scrollTop - this._restoredScroll) <= 1) return
    if (this._endLayout) {
      this._reveal(container, 'bottom', { page: this._center, offset: 0, inset: 0 })
      return
    }
    this._restoredScroll = -1
    const first = this._pages[0]?.disk
    const last = this._pages.at(-1)?.disk
    if (!first || !last || this.viewportComplete) return
    const selection = document.getSelection()
    if (!this._documentRange && selection && !selection.isCollapsed && container.contains(selection.anchorNode)) return
    const view = container.getBoundingClientRect()
    const firstBlock = this._positions[0]?.element.getBoundingClientRect()
    const lastBlock = this._positions.at(-1)?.element.getBoundingClientRect()
    const sourceLength = this._sourceLength()
    const range = this._renderedRange
    const hasFollowingPage = last.index < last.count - 1
    const hasFollowingBlocks = !!range && range.endOffset < sourceLength
    const hasPrecedingBlocks = !!range && range.startOffset > 0
    this._atEnd = last.index === last.count - 1 &&
      !hasFollowingBlocks && (!lastBlock || lastBlock.bottom <= view.bottom)
    const anchor = this._captureAnchor()
    const direction = wheelDirection ?? Math.sign(container.scrollTop - this._lastScrollTop)
    const distance = Math.abs(container.scrollTop - this._lastScrollTop) + Math.abs(pixels)
    this._lastScrollTop = container.scrollTop
    const wheelHandoff = direction ? { direction, pixels } : undefined
    if (anchor && range && firstBlock && lastBlock) {
      // A clipped block has a fixed row budget. Leave space between successive refills on short slices.
      const height = container.clientHeight
      const edge = range.table || range.list || range.paragraph || range.code
        ? Math.max(1, Math.min(height, (container.scrollHeight - height) * (direction > 0 ? 0.4 : 0.2)))
        : height * 1.15
      const bottom = lastBlock.bottom - view.bottom
      const top = view.top - firstBlock.top
      this._prewarmAdjacent(this._file, first, last, direction)
      const forward = direction > 0 && (hasFollowingBlocks || hasFollowingPage) && bottom < edge
      const backward = direction < 0 && (hasPrecedingBlocks || first.index > 0) && top < edge
      if (forward || backward) {
        const code = range.code
        if (code) {
          const slot = code.index - range.first
          const block = this._positions[slot]?.element
          const fence = block?.matches('.mu-code') ? block : block?.querySelector('.mu-code')
          if (fence?.matches('.mu-compact-limited:not(.mu-compact-expanded)')) {
            const clipped = forward ? code.clippedEnd : code.clippedStart
            if (clipped && (!wheelDirection || !atScrollLimit(container, direction))) {
              this._progress(anchor)
              return
            }
            // The first row of the tail slice is inside the fence. Anchoring there on the next
            // refill would clip the closing fence again and discard the following paragraphs.
            const next = this._positions[slot + 1]?.element
            const tail = forward && !clipped && next && this._sourceOffset(anchor) < code.blockEnd
            if (clipped || tail) {
              const inset = tail ? next.getBoundingClientRect().top - view.top : 0
              const boundary = this._sourcePosition(forward ? code.blockEnd : code.blockStart, inset)
              const position = tail ? this._sourcePosition(range.endOffset, 0) : boundary
              if (boundary && position) {
                void this.goTo(boundary.page, 'anchor', false, 0, boundary, false, {
                  scrollEdge: { position, direction }, wheelHandoff
                })
                return
              }
            }
          }
        }
        const position = this._sourcePosition(forward ? range.endOffset : range.startOffset, 0)
        if (position) {
          const adjacent = forward ? last.index : first.index
          const crossesPage = (forward ? !hasFollowingBlocks : !hasPrecedingBlocks) ||
            position.page === adjacent && Math.abs(adjacent - anchor.page) <= 1 && !!this._matchingTab(this._file, adjacent, this._warmScroll)?.ready
          const page = crossesPage ? adjacent : this._center
          // A short rendered fragment can hit the limit before the anchor passes the overlap in the next slice.
          const shortParagraph = range.paragraph && container.scrollHeight < height * 1.5
          const keepsAnchor = (!crossesPage || Math.abs(page - anchor.page) <= 1) && !shortParagraph
          if (!keepsAnchor && !atScrollLimit(container, direction)) return
          void this.goTo(page, 'anchor', false, 0, keepsAnchor ? anchor : position, false, {
            trackScroll: keepsAnchor,
            scrollEdge: { position, direction, distance },
            wheelHandoff
          })
          return
        }
      }
    }
    if (anchor) {
      this._progress(anchor)
      return
    }
    if (!direction) return
    const forward = direction > 0
    if (range && (forward ? hasFollowingBlocks : hasPrecedingBlocks)) {
      const next = this._sourcePosition(forward ? range.endOffset : range.startOffset, 20)
      if (next) void this.goTo(next.page, 'top', false, 0, next, false, { wheelHandoff })
      return
    }
    const nextPage = forward ? last.index + 1 : first.index - 1
    if (nextPage >= 0 && nextPage < last.count)
      void this.goTo(nextPage, 'top', false, forward ? 0 : 1, undefined, false, { wheelHandoff })
    else this.port.progress(this._file, forward ? 1 : 0)
  }

  onSourceScroll(position: LargeFileSourceScroll): void {
    if (!this._source || !this._file || position.revision !== this._sourceRevision ||
        this._loading && this._scrollLoadEpoch !== this._epoch ||
        this._scrollbarDriven || this._composition || this._file.largeFileSaving) return
    const first = this._pages[0]?.disk
    const last = this._pages.at(-1)?.disk
    const range = this._renderedRange
    const anchor = this._sourcePosition((range?.startOffset ?? 0) + position.offset, position.inset)
    if (!anchor || !first || !last) return
    this._sourceAnchor = anchor
    this._renderedBeforeSource = undefined
    this.updateOutlineHighlight()
    if (this._loading || this.viewportComplete) return
    this._prewarmAdjacent(this._file, first, last, position.direction)
    if (range && (position.nearEnd && (range.endOffset < this._sourceLength() || last.index < last.count - 1) ||
      position.nearStart && (range.startOffset > 0 || first.index > 0))) {
      const offset = position.nearEnd ? range.endOffset : range.startOffset
      const boundary = this._sourcePosition(offset, 0)
      const adjacent = position.nearEnd ? last.index : first.index
      const crosses = position.nearEnd ? offset === this._sourceLength() : offset === 0
      const page = crosses || anchor.page === adjacent && this._warmScroll?.ready ? adjacent : this._center
      void this.goTo(page, 'anchor', false, 0, anchor, false, {
        trackScroll: true, scrollEdge: boundary && { position: boundary, direction: position.direction }
      })
      return
    }
    this._atEnd = position.atEnd && last.index === last.count - 1 &&
      (!range || range.endOffset >= this._sourceLength())
    if (this._atEnd) this.port.progress(this._file, 1)
    else {
      this._progress(anchor)
      if (!range && anchor.page !== this._center &&
        (anchor.page === first.index && first.index > 0 || anchor.page === last.index && last.index < last.count - 1))
        void this.goTo(anchor.page, 'anchor', false, 0, anchor, false, { trackScroll: true })
    }
  }

  composition(active: boolean, text?: string): void {
    this._composition = active
    if (active) {
      if (!this._file?.readOnly) this._compositionRange = this._documentRange
      return
    }
    this._scheduleViewportReferences()
    const range = this._compositionRange
    if (!range) return
    const file = this._file
    queueMicrotask(() => {
      void (async() => {
        if (file !== this._file || range !== this._compositionRange) return
        try {
          const changed = text ? await this._replaceRange(range, text) : false
          if (!changed && file === this._file) await this.goTo(this._center, 'anchor')
        } finally {
          if (range === this._compositionRange) this._compositionRange = undefined
        }
      })()
    })
  }

  pointerDown(event?: PointerEvent): void {
    if (event?.button === 0) this._caretEvicted = false
    this.takeScrollControl()
    this.dismissRange()
    this._pointerEditing = true
    this.pointerUp()
    if (event?.button === 0 && this._file && !this.viewportComplete)
      this._pointerSelection = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY }
  }

  pointerMove(event: PointerEvent): void {
    const drag = this._pointerSelection
    if (!drag || event.pointerId !== drag.id || !(event.buttons & 1)) return
    drag.x = event.clientX
    drag.y = event.clientY
    if (drag.frame === undefined && (drag.anchor || Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 4))
      drag.frame = requestAnimationFrame(() => this._dragRange(drag))
  }

  pointerUp(event?: PointerEvent): void {
    const drag = this._pointerSelection
    if (!drag || event && event.pointerId !== drag.id) return
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame)
    this._pointerSelection = undefined
    if (drag.anchor) this._paintRange()
  }

  private _dragRange(drag: PointerSelection): void {
    drag.frame = undefined
    if (this._pointerSelection !== drag || !this._file || this._composition) return
    const scroller = this._source ? this.port.sourceScroller() : this.port.editor()?.domNode
    if (!scroller) return
    const bounds = scroller.getBoundingClientRect()
    const edge = 28
    const delta = drag.y >= bounds.bottom - edge ? Math.min(64, drag.y - bounds.bottom + edge) :
      drag.y <= bounds.top + edge ? Math.max(-64, drag.y - bounds.top - edge) : 0
    if (!drag.anchor && delta && this._hasLocalSelection()) drag.anchor = this._selectionOrigin()
    if (drag.anchor && !this._loading) {
      const x = Math.max(bounds.left + 1, Math.min(drag.x, bounds.right - 1))
      const y = Math.max(bounds.top + 1, Math.min(drag.y, bounds.bottom - 1))
      const endpoint = this._pointerPosition(x, y) ?? this._sourcePosition(
        delta < 0 ? this._renderedRange?.startOffset ?? 0 : this._renderedRange?.endOffset ?? this._sourceLength(), 0
      )
      if (endpoint) {
        const forward = drag.anchor.page < endpoint.page || drag.anchor.page === endpoint.page && drag.anchor.offset <= endpoint.offset
        this._documentRange = forward ? { start: drag.anchor, end: endpoint } : { start: endpoint, end: drag.anchor }
        this._documentRangeAnchor = drag.anchor
        this._paintRange()
      }
      scroller.scrollTop += delta
    }
    if (delta) drag.frame = requestAnimationFrame(() => this._dragRange(drag))
  }

  selectionForFind(documentId: string): string {
    if (this._file?.id !== documentId || this._loading || this.port.sourceMode() !== this._source) return ''
    const range = this._documentRange
    if (range) {
      const visible = this._visibleRange(range)
      return visible ? this._sourceSlice().slice(visible.start, visible.end) : ''
    }
    if (this._source) {
      const selection = this._sourceSelection
      if (!selection) return ''
      const forward = selection.anchor.page < selection.focus.page ||
        selection.anchor.page === selection.focus.page && selection.anchor.offset <= selection.focus.offset
      const normalized = forward
        ? { start: selection.anchor, end: selection.focus }
        : { start: selection.focus, end: selection.anchor }
      const visible = this._visibleRange(normalized)
      return visible ? this._sourceSlice().slice(visible.start, visible.end) : ''
    }
    return this._hasLocalSelection() ? this.port.editor()?.getSelectedText() ?? '' : ''
  }

  private _hasLocalSelection(): boolean {
    if (!this._source) return document.getSelection()?.isCollapsed === false
    const selection = this._sourceSelection
    return !!selection && (selection.anchor.page !== selection.focus.page || selection.anchor.offset !== selection.focus.offset)
  }

  private _pointerPosition(x: number, y: number): BufferedTextPosition | undefined {
    if (this._source) {
      const offset = this.port.sourcePointer(x, y)
      if (offset !== undefined) return this._sourcePosition((this._renderedRange?.startOffset ?? 0) + offset, 0)
      return
    }
    const editor = this.port.editor()
    const caret = document.caretPositionFromPoint?.(x, y)
    const selection = document.getSelection()
    if (!editor || !selection || !caret || !editor.domNode.contains(caret.offsetNode)) return
    selection.collapse(caret.offsetNode, caret.offset)
    const cursor = editor.getCursorOffset()?.focus
    return cursor ? this._renderedPosition(cursor) : undefined
  }

  dismissRange(collapseSelection = false): void {
    const hadRange = this._documentRange !== undefined
    const sourceCaret = collapseSelection && this._source ? this._visibleRange()?.end : undefined
    this._documentRange = undefined
    this._documentRangeAnchor = undefined
    if (!hadRange || !collapseSelection) return
    this._compositionRange = undefined
    this.pointerUp()
    if (sourceCaret !== undefined) {
      this.port.selectSource(sourceCaret, sourceCaret)
    } else if (!this._source) {
      const editor = this.port.editor()
      const caret = editor?.getCursorOffset()?.focus
      if (editor && caret) editor.setCursorByOffset({ anchor: caret, focus: caret }, {
        preventScroll: true, preserveFocus: !editor.hasFocus()
      })
    }
  }

  private get _canSelectDocument(): boolean {
    return !!this._file && !!this._pages[0]?.disk.count && !this.viewportComplete
  }

  selectAll(): void {
    const editor = this.port.editor()
    if (!this._canSelectDocument) {
      this.dismissRange()
      if (document.activeElement === document.body) {
        editor?.setCursorByOffset({ anchor: 'start', focus: 'end' }, { preventScroll: true })
      } else {
        editor?.selectAll()
      }
      return
    }
    if (this._source || this._documentRange || document.activeElement === document.body) {
      this._selectDocument()
      return
    }
    const range = this._renderedRange
    const code = range?.code
    if (editor && !editor.isReadOnly && editor.options.selectAllBehavior === 'progressive' && code?.body && range) {
      const selection = editor.editor.selection.getTextSelection()
      const element = this._positions.find(position => position.index === code.index - range.first)?.element
      if (selection?.isSelectionInSameBlock && selection.anchor.block.blockName === 'codeblock.content' &&
        element?.contains(selection.anchor.block.domNode ?? null)) {
        const start = this._sourcePosition(code.body.start, 0)
        const end = this._sourcePosition(code.body.end, 0)
        if (start && end) {
          editor.selectAll(() => this._selectDocument())
          if (!this._documentRange) {
            this._documentRangeAnchor = start
            this._documentRange = { start, end }
          }
          return
        }
      }
    }
    editor?.selectAll(() => this._selectDocument())
  }

  private _selectDocument(): void {
    const count = this._pages[0]?.disk.count
    if (!count) return
    this._documentRangeAnchor = { page: 0, offset: 0 }
    this._documentRange = { start: this._documentRangeAnchor, end: { page: count - 1, offset: BUFFERED_PAGE_END } }
    this._paintRange()
  }

  private _visibleRange(selection = this._documentRange): { start: number; end: number } | undefined {
    if (!selection) return
    const startOffset = this._renderedRange?.startOffset ?? 0
    const endOffset = this._renderedRange?.endOffset ?? this._sourceLength()
    const limit = (position: BufferedTextPosition) => Math.max(0, Math.min(this._sourceOffset(position), endOffset) - startOffset)
    return { start: limit(selection.start), end: limit(selection.end) }
  }

  private _sourceSlice(): string {
    return this._pages.map(page => page.normalized).join('').slice(this._renderedRange?.startOffset, this._renderedRange?.endOffset)
  }

  private _paintRange(range = this._documentRange, includeEndInsertion = true): void {
    const selection = this._visibleRange(range)
    if (!selection) return
    if (this._source) {
      this.port.selectSource(selection.start, selection.end)
      return
    }
    const editor = this.port.editor()
    if (!editor) return
    const source = this._sourceSlice()
    const endpoint = (offset: number, end = false) => {
      const rendered = projectOffset(source, this._rendered, offset, end)
      if (rendered === 0) return 'start'
      if (rendered === this._rendered.length) return 'end'
      return textCursor(this._rendered, rendered)
    }
    editor.setCursorByOffset({
      anchor: endpoint(selection.start),
      focus: endpoint(selection.end, includeEndInsertion)
    }, { preventScroll: true, preserveFocus: document.activeElement !== document.body && !editor.hasFocus() })
  }

  private _selectionOrigin(): BufferedTextPosition | undefined {
    if (this._source) return this._sourceSelection?.anchor ?? this._sourceAnchor
    const caret = this.port.editor()?.getCursorOffset()?.anchor
    return caret ? this._renderedPosition(caret) : this._captureAnchor()
  }

  private _renderedPosition(caret: { line: number; ch: number }): Anchor | undefined {
    const lines = this._rendered.split('\n')
    let offset = caret.ch
    for (let line = 0; line < caret.line; line++) offset += (lines[line]?.length ?? 0) + 1
    const start = this._renderedRange?.startOffset ?? 0
    return this._sourcePosition(start + projectOffset(this._rendered, this._sourceSlice(), offset), 0)
  }

  private _extendRange(end: boolean, page: number): void {
    const anchor = this._documentRangeAnchor ?? this._selectionOrigin()
    if (!anchor) return
    const boundary = { page, offset: end ? BUFFERED_PAGE_END : 0 }
    const previous = { range: this._documentRange, anchor: this._documentRangeAnchor }
    this._documentRangeAnchor = anchor
    this._documentRange = end ? { start: anchor, end: boundary } : { start: boundary, end: anchor }
    this._goToBoundary(page, end, previous)
  }

  private _goToBoundary(page: number, end: boolean, previousSelection?: Seek['previousSelection']): void {
    this._seekTarget = { page, fraction: end ? 1 : 0, atEnd: end, focus: true, previousSelection }
    this.finishSeek()
  }

  clipboard(event: ClipboardEvent): void {
    if (this.hasPassiveScrolledCaret && event.type !== 'copy') {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    const range = this._documentRange
    const file = this._file
    if (!file) return
    if (event.type === 'paste') {
      if (file.readOnly) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      const htmlUnits = range || text.length > LARGE_FILE_CLIPBOARD_MAX_UNITS ? 0 :
        event.clipboardData?.getData('text/html').length ?? 0
      const tooLarge = text.length + htmlUnits > LARGE_FILE_CLIPBOARD_MAX_UNITS
      if (!range && !tooLarge) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (tooLarge) this.port.showPasteLimit()
      else if (range && text) void this._replaceRange(range, text)
      return
    }
    if (!range) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const memory = this._memory
    const draft = file.largeFileEdits ?? ''
    const patches = this._patches
    const copy = memory
      ? memory.readRange(range, patches, LARGE_FILE_CLIPBOARD_MAX_UNITS).then(async(text) => {
        if (text === null) return false
        const written = await window.electron.clipboard.writeText(text)
        if (!written) throw new Error('Could not write text to the clipboard.')
        return true
      })
      : ipc().invoke('mt::large-file::copy-range', file.id, draft, range)
    void copy.then(async(copied) => {
      if (this._file !== file) return
      if (!copied) {
        this.port.showClipboardLimit()
        return
      }
      if (event.type === 'cut' && this._patches === patches && this._documentRange === range && !file.readOnly) {
        await this._replaceRange(range, '')
      }
    }).catch(error => { if (file === this._file) this.port.error(error) })
  }

  beforeInput(event: InputEvent): void {
    if (this.hasPassiveScrolledCaret) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    const range = this._documentRange
    if (!range || this._compositionRange) return
    const { inputType } = event
    if (!inputType.startsWith('insert') && !inputType.startsWith('delete')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (inputType === 'insertFromPaste' || inputType === 'deleteByCut') return
    const text = inputType === 'insertParagraph' || inputType === 'insertLineBreak' ? '\n' : event.data
    if (text !== null) void this._replaceRange(range, text)
    else if (inputType.startsWith('delete')) void this._replaceRange(range, '')
  }

  private _replacementText(text: string): string {
    return normalizePageText(text).replaceAll('\n', this._file?.lineEnding === 'crlf' ? '\r\n' : '\n')
  }

  private async _replaceRange(range: BufferedTextRange, text: string): Promise<boolean> {
    const replacement = this._replacementText(text)
    const replaced = await this._editDocument({ kind: 'range', range, replacement })
    if (replaced && range === this._documentRange) this.dismissRange()
    return replaced
  }

  replaceAll(query: string, replacement: string, caseSensitive: boolean, wholeWord: boolean, regexp: boolean): Promise<boolean> {
    if (this._source && !regexp && query.length <= LARGE_FILE_SEARCH_CHARS) {
      return this._editDocument({ kind: 'replace', query, replacement: this._replacementText(replacement), caseSensitive, wholeWord }, true)
    }
    return this._editDocument(signal => this._prepareReplacement(query, replacement, caseSensitive, wholeWord, regexp, signal), true)
  }

  private async _prepareReplacement(
    query: string, replacement: string, caseSensitive: boolean, wholeWord: boolean, regexp: boolean, signal: AbortSignal
  ): Promise<BufferedEditRequest> {
    const file = this._file
    const editor = this.port.editor()
    const first = this._pages[0]?.disk
    if (!file || !editor || !first) throw new Error('The selected document is unavailable')
    const memory = this._memory
    const patches = this._patches
    const snapshot = this._snapshot
    performance.mark('mt:buffered-replace:begin')
    const worker = new Worker(new URL('../../services/bufferedReplace.worker.ts', import.meta.url))
    let journal: string | undefined
    let submitted = false
    let units = 0
    let readMs = 0
    let workerMs = 0
    let parseMs = 0
    let journalMs = 0
    const inline: MarkdownEdit[] = []
    const appendJournal = async(edits: MarkdownEdit[]): Promise<void> => {
      if (!journal) throw new Error('Missing replacement journal')
      for (let start = 0; start < edits.length; start += 4096) {
        signal.throwIfAborted()
        const started = performance.now()
        await ipc().invoke('mt::large-file::append-edit-journal', file.id, journal, edits.slice(start, start + 4096))
        journalMs += performance.now() - started
      }
    }
    const accept = async(response: Exclude<BufferedReplaceResponse, { error: string }>): Promise<void> => {
      if (!('edits' in response)) return
      parseMs += response.parseMs
      if (!response.edits.length) return
      if (journal) {
        await appendJournal(response.edits)
        return
      }
      for (const edit of response.edits) units += JSON.stringify(edit).length + 1
      if (units <= LARGE_FILE_RECOVERY_CHARS) {
        for (const edit of response.edits) inline.push(edit)
        return
      }
      if (memory) throw new Error('The replacement exceeds the recovery budget of this unsaved document')
      journal = crypto.randomUUID()
      performance.mark('mt:buffered-replace:journal')
      await appendJournal(inline)
      inline.length = 0
      await appendJournal(response.edits)
    }
    const send = async(request: BufferedReplaceRequest): Promise<Exclude<BufferedReplaceResponse, { error: string }>> => {
      signal.throwIfAborted()
      const started = performance.now()
      let cancel: () => void = () => {}
      try {
        return await new Promise((resolve, reject) => {
          cancel = () => reject(signal.reason)
          signal.addEventListener('abort', cancel, { once: true })
          worker.onmessage = (event: MessageEvent<BufferedReplaceResponse>) => {
            if ('error' in event.data) {
              const message = event.data.error === 'block-too-large' ? this.port.replaceBlockLimit() : event.data.error
              reject(new Error(message))
            }
            else resolve(event.data)
          }
          worker.onerror = event => reject(new Error(event.message || 'The replacement worker stopped'))
          worker.postMessage(request)
        })
      } finally {
        signal.removeEventListener('abort', cancel)
        workerMs += performance.now() - started
      }
    }
    try {
      await send({
        type: 'begin', query, replacement, caseSensitive, wholeWord, regexp, sourceMode: this._source, crlf: file.lineEnding === 'crlf',
        options: getMarkdownToStateOptions(editor.options)
      })
      let percent = 0
      let batch = ''
      let batchPages = 0
      let pagesPerParse = 1
      for (let index = 0; index < first.count;) {
        signal.throwIfAborted()
        const started = performance.now()
        const pages = memory ? memory.pages(index, LARGE_FILE_SCAN_PAGES) :
          await ipc().invoke('mt::large-file::pages', file.id, index, LARGE_FILE_SCAN_PAGES, snapshot)
        readMs += performance.now() - started
        signal.throwIfAborted()
        if (!pages.length) throw new Error('The source changed during replacement')
        for (const page of pages) {
          if (page.index !== index || page.version !== first.version) throw new Error('The source changed during replacement')
          const patch = patches.get(index++)
          batch += normalizePageText(patch ? applyMarkdownEdits(page.text, [patch]) : page.text)
          batchPages++
          if (batchPages === pagesPerParse) {
            const response = await send({ type: 'page', text: batch })
            await accept(response)
            // A block can span many pages. Accumulate more input before parsing its unfinished tail again.
            pagesPerParse = 'completed' in response && !response.completed ? Math.min(pagesPerParse * 2, LARGE_FILE_SCAN_PAGES) : 1
            batch = ''
            batchPages = 0
          }
        }
        signal.throwIfAborted()
        const progress = Math.min(99, Math.floor(100 * index / first.count))
        if (progress !== percent) {
          percent = progress
          this.port.replacing(file, { phase: 'scan', percent })
        }
      }
      if (batchPages) await accept(await send({ type: 'page', text: batch }))
      await accept(await send({ type: 'prepare' }))
      for (const [stage, duration] of [['read', readMs], ['worker', workerMs], ['parse', parseMs], ['journal-write', journalMs]] as const)
        performance.measure(`mt:buffered-replace:${stage}`, { end: performance.now(), duration })
      performance.mark('mt:buffered-replace:matches-ready')
      if (journal) {
        submitted = true
        return { kind: 'journal', token: journal }
      }
      return { kind: 'source-edits', edits: inline }
    } finally {
      worker.terminate()
      if (journal && !submitted) void ipc().invoke('mt::large-file::discard-edit-journal', file.id, journal).catch(() => {})
    }
  }

  cancelDocumentEdit(): void {
    const operation = this._documentEdit
    if (!operation || operation.committing) return
    this._documentEdit = undefined
    operation.controller.abort()
    if (operation.replacement) this.port.replacing(operation.file)
    if (!operation.memory) void ipc().invoke('mt::large-file::cancel-edit', operation.file.id).catch(() => {})
  }

  private async _editDocument(
    input: BufferedEditRequest | ((signal: AbortSignal) => Promise<BufferedEditRequest>), replacement = false,
    onApplied?: (result: Extract<BufferedEditResult, { status: 'ready' | 'snapshot' }>) => void
  ): Promise<boolean> {
    const file = this._file
    if (!file || file.readOnly || file.largeFileSaving || file.bufferedHistoryRebasing || !this._pages.length) return false
    if (this._documentEdit?.committing) return false
    this.port.editor()?.flush()
    this.cancelDocumentEdit()
    const memory = this._memory
    const patches = this._patches
    const version = file.largeFileVersion
    const operation = { file, controller: new AbortController(), memory: !!memory, replacement, committing: false }
    this._documentEdit = operation
    if (replacement) this.port.replacing(file, typeof input === 'function' ? { phase: 'scan', percent: 0 } : { phase: 'prepare' })
    let journal: string | undefined
    try {
      const command = typeof input === 'function' ? await input(operation.controller.signal) : input
      if (command.kind === 'journal') journal = command.token
      if (this._documentEdit !== operation || file !== this._file) return false
      if (patches !== this._patches) throw new Error('The document changed while the edit was being prepared')
      if (command.kind === 'source-edits' && !command.edits.length) return false
      if (replacement) this.port.replacing(file, { phase: 'prepare' })
      const extents = [...(this._history.get(file.id)?.pages.values() ?? [])].map(page => {
        const start = historyBasisOffset(page)
        return { index: page.index, start, end: start + page.text.length }
      })
      if (memory && command.kind === 'journal') throw new Error('A disk journal cannot edit an unsaved memory buffer')
      const prepareStarted = performance.now()
      const result = memory && command.kind !== 'journal'
        ? await memory.prepareEdit(command, patches, extents, operation.controller.signal)
        : await ipc().invoke('mt::large-file::prepare-edit', file.id, file.largeFileEdits ?? '', command, extents)
      if (typeof input === 'function') {
        performance.mark('mt:buffered-replace:edit-ready')
        performance.measure('mt:buffered-replace:prepare-edit', { start: prepareStarted })
      }
      if (this._documentEdit !== operation || file !== this._file) return false
      this.port.editor()?.flush()
      if (patches !== this._patches || version !== file.largeFileVersion || file.largeFileSaving || file.readOnly || file.diskConflict)
        throw new Error('The document changed while the edit was being prepared')
      if (result.status === 'limit') throw new Error(this.port.editLimit())
      if (result.status !== 'snapshot' && (result.status !== 'ready' || !result.changes.length)) return false
      if (replacement) {
        operation.committing = true
        this.port.replacing(file, { phase: 'commit' })
      }
      if (result.status === 'snapshot') {
        if (onApplied && command.kind === 'range' && (!result.position || !result.endPosition)) throw new Error('Document changed')
        const version = file.largeFileVersion
        if (!version) throw new Error('The source version is no longer available')
        const history = this._archivedHistory.get(file.id) ?? { version, undo: [], redo: [] }
        const before = {
          snapshot: result.before, patches, history: this._history.get(file.id),
          position: command.kind === 'range' ? command.range.start : this._captureAnchor()
        }
        const after = { snapshot: result.after, patches: new Map<number, MarkdownEdit>(), position: result.position }
        return await this._applyArchivedState(file, after, () => {
          history.undo.push({ before, after })
          if (history.undo.length > 40) history.undo.shift()
          history.redo.length = 0
          this._archivedHistory.set(file.id, history)
          onApplied?.(result)
        })
      }
      const changes: PatchChange[] = []
      const next = new Map(patches)
      for (const { basis, edit } of result.changes) {
        changes.push({ index: basis.index, before: patches.get(basis.index), after: edit })
        if (edit) next.set(basis.index, edit)
        else next.delete(basis.index)
      }
      if (!this._savePatches(file, next)) throw new Error(this.port.editLimit())
      this._recordEdit(changes, '', '', result.changes.map(change => change.basis), changes[0].index)
      onApplied?.(result)
      this.takeScrollControl()
      this.dismissRange(true)
      const target = command.kind === 'range' ? { ...command.range.start, inset: 35 } : this._captureAnchor()
      await this.goTo(target?.page ?? this._center, target?.page === 0 && target.offset === 0 ? 'top' : 'anchor',
        false, 0, target)
      return true
    } catch (error) {
      if (this._documentEdit === operation && file === this._file) {
        console.error('Buffered document edit failed', error)
        this.port.error(error)
      }
      return false
    } finally {
      if (this._documentEdit === operation) {
        this._documentEdit = undefined
        if (replacement) this.port.replacing(file)
      }
      if (journal) void ipc().invoke('mt::large-file::discard-edit-journal', file.id, journal).catch(() => {})
    }
  }

  private async _applyArchivedState(file: IFileState, state: ArchivedState, commitHistory: () => void): Promise<boolean> {
    const latest = this._savedArchive.get(file.id)
    const saved = latest?.version === file.largeFileVersion && latest?.draft.snapshot === state.snapshot &&
      JSON.stringify(latest.draft.pages) === JSON.stringify([...state.patches])
    const snapshot = saved ? undefined : state.snapshot
    const patches = saved ? new Map<number, MarkdownEdit>() : state.patches
    const draft = this._serializePatches(file, patches, snapshot)
    if (draft === undefined) throw new Error(this.port.editLimit())
    this.takeScrollControl()
    const anchor = state.position
    return this.goTo(anchor?.page ?? 0, anchor ? 'anchor' : 'top', false, 0, anchor && { ...anchor, inset: 35 }, false, {
      archive: {
        snapshot, patches, draft,
        commit: () => {
          commitHistory()
          if (state.history) this._history.set(file.id, { ...state.history, version: file.largeFileVersion })
          else this._history.delete(file.id)
          this.dismissRange(true)
          this._cache.clear()
          this._snapshot = snapshot
          this._patches = patches
          this.port.update(file, draft)
          this._refreshFind()
          this.refreshOutline()
        }
      }
    })
  }

  private _undoArchivedEdit(file: IFileState, redo: boolean): void {
    const history = this._archivedHistory.get(file.id)
    const from = redo ? history?.redo : history?.undo
    const to = redo ? history?.undo : history?.redo
    const entry = from?.at(-1)
    if (!entry) return
    const outgoing = redo ? entry.before : entry.after
    void this._applyArchivedState(file, redo ? entry.after : entry.before, () => {
      outgoing.history = this._history.get(file.id)
      from?.pop()
      to?.push(entry)
    }).catch(error => this.port.error(error))
  }

  keydown(event: KeyboardEvent): void {
    if (!this._file || event.isComposing) return
    if (this.hasPassiveScrolledCaret) {
      const key = event.key
      if (key.startsWith('Arrow') && !this._loading) {
        const rect = this.port.editor()?.domNode.getBoundingClientRect()
        if (rect) {
          const position = this._pointerPosition(rect.left + rect.width / 2, rect.top + rect.height / 2)
          if (position) this._caretEvicted = false
        }
      }
      if (key === 'Backspace' || key === 'Delete' || key === 'Enter' || key === 'Tab' ||
          (key.length === 1 && !event.ctrlKey && !event.metaKey)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
    }
    this._pointerEditing = false
    this.takeScrollControl()
    const command = (event.ctrlKey || event.metaKey) && !event.altKey
    if (this._documentRange && (event.key === 'Backspace' || event.key === 'Delete') && !this._file.readOnly) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void this._replaceRange(this._documentRange, '')
      return
    }
    if (event.key === 'Escape') {
      this.cancelDocumentEdit()
      this.dismissRange(true)
    }
    if (!command) {
      if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') this.dismissRange()
      return
    }
    if (event.key.toLowerCase() === 'a' && !event.shiftKey && (this._canSelectDocument || this._documentRange)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.selectAll()
    } else if (event.key === 'Home' || event.key === 'End') {
      if (event.shiftKey && this.viewportComplete) return
      event.preventDefault()
      event.stopPropagation()
      const end = event.key === 'End'
      const count = this._pages[0]?.disk.count
      if (!count) return
      if (event.shiftKey) this._extendRange(end, end ? count - 1 : 0)
      else {
        this.dismissRange()
        this._goToBoundary(end ? count - 1 : 0, end)
      }
    } else if (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y') {
      event.preventDefault()
      event.stopPropagation()
      this.undo(event.shiftKey || event.key.toLowerCase() === 'y')
    }
  }

  private _savePatches(file: IFileState, patches: Map<number, MarkdownEdit>): boolean {
    if (this._memory) {
      this._invalidateOutline(patches)
      this._patches = patches
      this._scheduleViewportReferences()
      this._refreshFind()
      if (!this._memoryNeedsSnapshot) {
        this._memoryNeedsSnapshot = true
        this.port.touchMemory(file)
      }
      if (this.viewportComplete) this.flushMemory()
      return true
    }
    const serialized = this._serializePatches(file, patches, this._snapshot)
    if (serialized === undefined) return false
    this._invalidateOutline(patches)
    this._patches = patches
    this.port.update(file, serialized)
    this._scheduleViewportReferences()
    this._refreshFind()
    return true
  }

  private _serializePatches(file: IFileState, patches: Map<number, MarkdownEdit>, snapshot?: string): string | undefined {
    const version = file.largeFileVersion ?? this._pages[0]?.disk.version
    if (!version) return
    const draft: LargeFileDraft = { version, pages: [...patches], snapshot }
    const serialized = patches.size || snapshot ? JSON.stringify(draft) : ''
    if (serialized.length <= bufferedDraftLengthLimit(snapshot !== undefined)) return serialized
  }

  flushMemory(): void {
    if (!this._file || !this._memory || !this._memoryNeedsSnapshot) return
    this._memoryNeedsSnapshot = false
    this.port.updateMemory(this._file, this._memory.snapshot(this._patches))
  }

  edit(rendered: string): void {
    if (this._source) return
    const edit = this._pointerEditing ? pageTextEdit(this._rendered, rendered) : undefined
    if (edit && edit.start === edit.end && edit.start === this._rendered.length && /^\n+$/.test(edit.text)) {
      // Muya creates an empty paragraph when a click lands below the document. Persist it once it gets content.
      this._placeholder = rendered
      return
    }
    this._edit(this._rendered, rendered)
  }

  editSource(revision: number, markdown: string): void {
    if (!this._source || revision !== this._sourceRevision) return
    const range = this._renderedRange
    this._edit(this._pages.map(page => page.normalized).join('').slice(range?.startOffset, range?.endOffset), markdown)
  }

  private _edit(before: string, rendered: string): void {
    const file = this._file
    if (rendered === '\n' && this.complete && this._sourceLength() === 0) return
    if (!file || file.readOnly || file.largeFileSaving || file.bufferedHistoryRebasing || this._compositionRange ||
      rendered === before || !this._pages.length ||
      (!file.bufferedMemory && this._pages[0].disk.version !== file.largeFileVersion)) return
    try {
      const texts = this._pages.map(page => page.text)
      const range = this._renderedRange
      // A cleared visual draft still serializes its editable placeholder paragraph with a newline.
      const clearedDraft = !this._source && file.bufferedMemory && !file.pathname && this.viewportComplete && rendered === '\n'
      const sourceText = clearedDraft ? '' : rendered
      let [original, edited] = [before, sourceText]
      if (!this._source) {
        if (this._syntheticTable) {
          [original, edited] = excludeSyntheticTableHeader(original, edited)
        } else if (this._syntheticList) {
          [original, edited] = excludeSyntheticListParent(original, edited, this._syntheticList)
        }
        [original, edited] = excludeSyntheticFenceLines(original, edited, this._syntheticFence.opening, this._syntheticFence.closing)
      }
      const rangeEdit = range ? applyRenderedRangeEdits(texts, original, edited, file.lineEnding === 'crlf', range) : undefined
      const updated = rangeEdit?.pages ?? applyRenderedWindowEdits(texts, before, sourceText, file.lineEnding === 'crlf')
      if (updated.some(text => !text.isWellFormed())) throw new Error(this.port.editLimit())
      const next = new Map(this._patches)
      const changes: PatchChange[] = []
      this._pages.forEach((page, index) => {
        if (page.text === updated[index]) return
        const before = next.get(page.disk.index)
        const after = pageTextEdit(page.disk.text, updated[index])
        if (after) next.set(page.disk.index, after)
        else next.delete(page.disk.index)
        changes.push({ index: page.disk.index, before, after })
      })
      if (!this._savePatches(file, next)) throw new Error(this.port.editLimit(!file.isSaved))
      const typingBase = this._placeholder ?? before
      this._placeholder = undefined
      this._recordEdit(changes, typingBase, rendered)
      this._pages = this._pages.map((page, index) =>
        updated[index] === page.text ? page : visiblePage(page.disk, updated[index])
      )
      if (range && rangeEdit) range.endOffset = rangeEdit.endOffset
      this.port.publish(
        file, this.complete ? this._pages.map(page => page.normalized).join('') : undefined,
        !this.viewportComplete, this._pages[0].disk.sizeBytes
      )
      if (this._source) this.port.updateSource(rendered)
      else this._rendered = rendered
      if (changes.length) this._positionsReusable = false
    } catch (error) {
      this.port.error(error)
      // The rejected edit can move the DOM before the viewport is restored.
      const change = this._source ? undefined : pageTextEdit(before, rendered)
      const position = change && this._renderedPosition(textCursor(before, change.start))
      queueMicrotask(() => {
        if (file !== this._file) return
        const anchor = position && { ...position, inset: 35 }
        void this.goTo(anchor?.page ?? this._center, 'anchor', false, 0, anchor)
      })
    }
  }

  private _recordEdit(
    changes: PatchChange[], before: string, after: string,
    bases: PageHistoryBasis[] = this._pages.map(page => page.disk), center = this._center
  ): void {
    if (!this._file || !changes.length) return
    const history = this._history.get(this._file.id) ?? {
      version: this._file.largeFileVersion, undo: [], redo: [], pages: new Map<number, PageHistoryBasis>()
    }
    this._history.set(this._file.id, history)
    const change = changes[0]
    const edit = changes.length === 1 ? pageTextEdit(before, after) : undefined
    const isTyping = edit && (edit.start === edit.end && edit.text.length === 1 && edit.text !== '\n' ||
      !edit.text && edit.end - edit.start === 1 && before[edit.start] !== '\n')
    const typing = isTyping && edit ? { time: performance.now(), index: change.index, edit } : undefined
    const previous = history.undo.at(-1)
    const last = previous?.typing
    const adjacent = typing && last && typing.index === last.index && typing.time - last.time < 500 &&
      (typing.edit.text ? !!last.edit.text && typing.edit.start === last.edit.start + last.edit.text.length :
        !last.edit.text && (typing.edit.end === last.edit.start || typing.edit.start === last.edit.start))
    if (previous && adjacent && !history.redo.length) {
      previous.changes[0].after = change.after
      previous.typing = typing
    } else {
      history.undo.push({ page: center, changes, typing })
      if (history.undo.length > 40) history.undo.shift()
    }
    history.redo.length = 0
    const changed = new Set(changes.map(change => change.index))
    for (const basis of bases) if (changed.has(basis.index)) history.pages.set(basis.index, basis)
    const affected = new Set([...history.undo, ...history.redo].flatMap(entry => entry.changes.map(change => change.index)))
    for (const index of history.pages.keys()) {
      if (!affected.has(index)) history.pages.delete(index)
    }
    const archived = this._archivedHistory.get(this._file.id)
    if (archived) archived.redo.length = 0
  }

  private _historyViewportAnchor(target: BufferedTextPosition, patches: ReadonlyMap<number, MarkdownEdit>): Anchor | undefined {
    if (!this._pages.some(page => page.disk.index === target.page)) return
    const offset = this._sourceOffset(target)
    const range = this._renderedRange
    const start = range?.startOffset ?? 0
    if (range && (offset < start || offset > range.endOffset)) return

    let anchor: Anchor | undefined
    if (this._source) {
      const visible = this.port.sourceAnchorForVisibleOffset(offset - start)
      if (visible) anchor = this._sourcePosition(start + visible.offset, visible.inset)
    } else {
      const container = this.port.editor()?.domNode
      const position = this._positionAt(target, offset)
      if (!container || !position) return
      const live = this._livePosition(container, position)
      if (!live) return
      const top = container.getBoundingClientRect().top
      const bounds = this._positionBounds(live, offset)
      if (bounds.bottom >= top && bounds.top < top + container.clientHeight) anchor = this._captureAnchor()
    }
    if (!anchor) return

    const page = this._pages.find(page => page.disk.index === anchor.page)
    if (!page) return
    const patch = patches.get(anchor.page)
    const next = normalizePageText(patch ? applyMarkdownEdits(page.disk.text, [patch]) : page.disk.text)
    return { ...anchor, offset: projectOffset(page.normalized, next, anchor.offset) }
  }

  undo(redo = false): void {
    const file = this._file
    if (!file || file.readOnly) return
    if (!this._historyReady(file)) {
      this._pendingHistoryActions.push(redo)
      return
    }
    this.port.editor()?.flush()
    const history = this._history.get(file.id)
    const from = redo ? history?.redo : history?.undo
    const to = redo ? history?.undo : history?.redo
    const entry = from?.at(-1)
    if (!entry) {
      this._undoArchivedEdit(file, redo)
      return
    }
    this.dismissRange()
    const patches = new Map(this._patches)
    for (const { index, before, after } of entry.changes) {
      const edit = redo ? after : before
      if (edit) patches.set(index, edit)
      else patches.delete(index)
    }
    if (!this._savePatches(file, patches)) return
    from?.pop()
    entry.typing = undefined
    to?.push(entry)
    this.takeScrollControl()
    const change = entry.changes.find(change => change.index === entry.page) ?? entry.changes[0]
    const base = history?.pages.get(change.index)
    if (!base) {
      void this.goTo(entry.page, 'anchor')
      return
    }
    const before = applyHistoryBasis(base, change.before)
    const after = applyHistoryBasis(base, change.after)
    const offset = pageTextEdit(before, after)?.start ?? 0
    const origin = 'normalizedOffset' in base ? base.normalizedOffset : 0
    const target = { page: change.index, offset: origin + normalizePageText((redo ? after : before).slice(0, offset)).length, inset: 35 }
    const viewportAnchor = this._historyViewportAnchor(target, patches)
    const anchor = viewportAnchor ?? target
    const historyCaret = viewportAnchor && !this._source ? target : undefined
    void this.goTo(anchor.page, 'anchor', false, 0, anchor, false, { historyCaret })
  }

  private _historyReady(file: IFileState): boolean {
    return !file.readOnly && !file.largeFileSaving && !this._loading && !file.bufferedHistoryRebasing &&
      (file.bufferedMemory || this._pages[0]?.disk.version === file.largeFileVersion)
  }

  flushHistoryActions(): void {
    const file = this._file
    while (file && this._pendingHistoryActions.length && this._historyReady(file)) {
      const redo = this._pendingHistoryActions.shift()
      if (redo !== undefined) this.undo(redo)
    }
  }
}
