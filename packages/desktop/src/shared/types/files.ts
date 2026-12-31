import type { IRenderedScrollAnchor } from '@muyajs/core'
import type { BufferedSaveProjection, BufferedTextPosition } from '../largeFile'

// Core file/tab/document shapes shared between main and renderer.

export type LineEnding = 'lf' | 'crlf'

export interface SerializedStat {
  size: number
  birthtimeMs: number
  mtimeMs: number
  ctimeMs: number
  isFile: boolean
  isDirectory: boolean
  isSymbolicLink?: boolean
}

export interface FileHistory {
  stack: HistoryStackEntry[]
  index: number
  // Tracked by Muya to know which history frame represents the last edit
  // and the initial document. -1 when undefined.
  lastEditIndex?: number
  lastInitIndex?: number
}

export interface HistoryStackEntry {
  id: number | string
  [key: string]: unknown
}

export interface FileEncoding {
  encoding: string
  isBom: boolean
}

export interface FileWordCount {
  paragraph: number
  word: number
  character: number
  all: number
}

export interface FileSearchMatches {
  index: number
  matches: unknown[]
  value: string
  selectedText?: string
}

/** Live renderer tab state; recovery data is captured through window checkpoints. */
export interface IFileState {
  readOnly: boolean
  // Preview navigation is transient and excluded from persisted sessions.
  isPreview: boolean
  // Built-in release notice tabs are read-only and excluded from persisted sessions.
  isReleaseNotice?: boolean
  modeChanging?: boolean
  // Explicitly accepted raw disk version; advances conflict checks on the next checkpoint.
  acceptedDiskSha256?: string
  // A conflict can survive deletion, so missing and conflicting are independent states.
  diskMissing?: boolean
  diskConflict?: boolean
  // A named CLI buffer can be unmodified while its target does not exist yet.
  isPendingCreation?: boolean
  id: string
  filename: string
  // Empty for untitled buffers; always a string at runtime.
  pathname: string
  markdown: string
  largeFileEdits?: string
  bufferedMemory?: boolean
  bufferedContentRevision?: number
  bufferedDocumentComplete?: boolean
  bufferedViewportPartial?: boolean
  largeFileSaving?: boolean
  bufferedViewportStatus?: 'failed' | 'loading'
  largeFileVersion?: string
  largeFileSizeBytes?: number
  bufferedSaveProjection?: BufferedSaveProjection
  bufferedHistoryRebasing?: boolean
  largeFilePage?: number
  scrollPosition?: DocumentScrollPosition
  isSaved: boolean
  encoding: FileEncoding
  lineEnding: LineEnding | string
  adjustLineEndingOnSave: boolean
  trimTrailingNewline: number
  history: FileHistory
  cursor: unknown
  wordCount: FileWordCount
  searchMatches: FileSearchMatches
  scrollTop: number
  // Renderer-owned view state captured independently of document text.
  tocCollapsedKeys?: string[]
  viewState?: DocumentViewState | null
  muyaIndexCursor: unknown
  notifications: FileNotification[]
  // Muya block tree; only populated for the actively edited tab.
  blocks?: unknown
  isMixedLineEndings?: boolean
}

export function usesMarkdownViewport(file: IFileState | null | undefined): boolean {
  return !!file && (file.largeFileEdits !== undefined || !!file.bufferedMemory)
}

export function viewportEditingLocked(file: IFileState): boolean {
  return !!(file.largeFileSaving || file.bufferedHistoryRebasing || file.bufferedViewportStatus)
}

export interface FileNotification {
  msg: string
  showConfirm: boolean
  style: string
  exclusiveType: string
  action: (status?: unknown) => void
}

export interface FileChangeDetail {
  pathname: string
  type?: string
  [key: string]: unknown
}

export interface FileChangePayload {
  pathname: string
  data: {
    isMixedLineEndings?: boolean
    lineEnding?: LineEnding | string
    adjustLineEndingOnSave?: boolean
    trimTrailingNewline?: number
    encoding?: IFileState['encoding']
    markdown: string
    filename: string
    rawBaseline?: { exists: boolean; rawSha256?: string }
  }
}

export interface TabOptions {
  readOnly?: boolean
  selected?: boolean
  cursor?: SourceSelection
  /** Link fragment to reveal once the tab is active, e.g. `setup` from `other.md#setup`. */
  anchor?: string
  [key: string]: unknown
}

export interface SidebarOpenOptions extends TabOptions {
  preview?: boolean
  requestId?: number
}

export interface PageOptions {
  pageSize?: string
  pageSizeWidth?: number
  pageSizeHeight?: number
  isLandscape?: boolean
  printBackground?: boolean
  [key: string]: unknown
}

export type ExportType = 'pdf' | 'html' | 'styledHtml' | 'png' | 'jpeg'

export interface PandocExportPayload {
  githubAlerts?: boolean
  /** One of `PANDOC_EXPORT_FORMATS[].id`. */
  target: string
  markdown: string
  /** Names the output when the tab has no path yet. */
  title: string
  /** Folder pandoc resolves the document's relative links against. */
  pathname: string
  /** Reader preferences only the renderer knows; see `getPandocReader`. */
  superSubScript: boolean
  footnote: boolean
  texMathDollars: boolean
  texMathGfm: boolean
  texMathSingleBackslash: boolean
  texMathDoubleBackslash: boolean
  fancyLists: boolean
}

/** Position in normalized editor text, independent of its disk line endings. */
export interface SourcePosition {
  // Both are zero-based; ch counts UTF-16 code units.
  line: number
  ch: number
}

/** Preserves selection direction; anchor and focus may appear in either text order. */
export interface SourceSelection {
  anchor: SourcePosition
  focus: SourcePosition
}

/** Path through a reconstructed Muya block tree and the offset within that block. */
export interface MuyaEndpoint {
  path: Array<string | number>
  offset: number
}

/** JSON-safe Muya selection; valid only while the captured content hash still matches. */
export type MuyaSelection =
  | { kind: 'text'; anchor: MuyaEndpoint; focus: MuyaEndpoint }
  | { kind: 'table-end'; tablePath: Array<string | number> }
  | {
    kind: 'image'
    path: Array<string | number>
    range: { start: number; end: number }
    raw: string
  }
  | {
    kind: 'table'
    tablePath: Array<string | number>
    anchor: { row: number; column: number }
    focus: { row: number; column: number }
  }

/** Page and normalized text offset at the viewport edge, with its signed CSS-pixel inset. */
export interface DocumentScrollPosition extends BufferedTextPosition {
  inset: number
  atEnd: boolean
}

export const isDocumentScrollStart = (position: DocumentScrollPosition): boolean =>
  position.page === 0 && position.offset === 0 && position.inset === 0 && !position.atEnd

/** Independent rendered/source positions plus folding state for one document. */
export interface DocumentViewState {
  // SHA-256 of the UTF-8 editor text, with stable payload digests in place of session-local video references.
  contentSha256: string
  sourceSelection: SourceSelection | null
  muyaSelection: MuyaSelection | null
  // CSS-pixel offsets in the corresponding editor scroll container.
  sourceScrollTopPx: number
  renderedScrollTopPx: number
  // The block offset survives reopening after the estimated layout has changed.
  renderedScrollAnchor?: IRenderedScrollAnchor
  // Heading identities, not Muya DOM or block references.
  collapsedOutlineKeys: string[]
}

/** Save-affecting options participate in dirty detection alongside Markdown text. */
export interface SaveFormatState {
  encoding: FileEncoding
  lineEnding: LineEnding
  adjustLineEndingOnSave: boolean
  trimTrailingNewline: 0 | 1 | 2 | 3
}

/** Raw on-disk bytes observed before editing; differs from the normalized editor hash. */
export type DiskBaseline =
  | { exists: false }
  | { exists: true; sizeBytes: number; mtimeMs: number; rawSha256: string; rawEncoding?: FileEncoding; fileVersion?: never; diskVersion?: never }
  | {
    exists: true
    sizeBytes: number
    mtimeMs: number
    fileVersion: string
    diskVersion?: string
    savedContent?: { identity: string; sha256: string }
    rawSha256?: never
    rawEncoding?: FileEncoding
  }
