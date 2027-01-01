/// <reference lib="es2024.string" />

import type { MarkdownEdit } from './markdownEdits'

export const LARGE_FILE_PAGE_BYTES = 64 * 1024
export const LARGE_FILE_SCAN_PAGES = 8
export const LARGE_FILE_MEDIA_LOOKAHEAD_PAGES = 1024
export const LARGE_FILE_RECOVERY_CHARS = 4 * 1024 ** 2
export const LARGE_FILE_SEARCH_CHARS = 256
export const LARGE_FILE_CLIPBOARD_LIMIT_MIB = 32
export const LARGE_FILE_CLIPBOARD_MAX_UNITS = LARGE_FILE_CLIPBOARD_LIMIT_MIB * 1024 ** 2 / 2
export const LARGE_FILE_PDF_LIMIT_GIB = 1
export const LARGE_FILE_PDF_MAX_BYTES = LARGE_FILE_PDF_LIMIT_GIB * 1024 ** 3
export const LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES = 64 * 1024 ** 2
export const LARGE_FILE_REPLACE_BLOCK_MAX_UNITS = 4 * 1024 ** 2
export const BUFFERED_PAGE_END = Number.MAX_SAFE_INTEGER

const bufferedEncodings = [
  'utf8', 'utf16le', 'utf16be', 'cp1252', 'cp1251', 'cp1250', 'koi8r', 'iso88591', 'iso88592',
  'gbk', 'gb18030', 'big5', 'shiftjis', 'euckr'
] as const
export type BufferedMarkdownEncoding = typeof bufferedEncodings[number]

export function bufferedMarkdownEncoding(encoding: string): BufferedMarkdownEncoding | undefined {
  const name = encoding.replace(/^windows(125[012])$/, 'cp$1')
  return bufferedEncodings.find(candidate => candidate === name)
}

export function isBufferedSnapshotId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
}

/** Attaching an archive UUID must leave room for the same page patches. */
export function bufferedDraftLengthLimit(hasSnapshot: boolean): number {
  const snapshotFieldLength = ',"snapshot":"00000000-0000-0000-0000-000000000000"'.length
  return LARGE_FILE_RECOVERY_CHARS + (hasSnapshot ? snapshotFieldLength : 0)
}

export interface LargeFilePage {
  index: number
  count: number
  sizeBytes: number
  startByte: number
  endByte: number
  text: string
  version: string
}

export interface LargeFileMatch {
  page: number
  start: number
  end: number
}

/** Offsets address the edited page with normalized line endings. */
export interface BufferedTextPosition {
  page: number
  offset: number
}

export interface BufferedTextRange {
  start: BufferedTextPosition
  end: BufferedTextPosition
}

export interface BufferedFootnote {
  position: BufferedTextPosition
  preview: string
}

export type BufferedEditCommand =
  | { kind: 'replace'; query: string; replacement: string; caseSensitive: boolean; wholeWord: boolean }
  | { kind: 'range'; range: BufferedTextRange; replacement: string }
  | { kind: 'source-edits'; edits: MarkdownEdit[] }
export type BufferedEditRequest = BufferedEditCommand | { kind: 'journal'; token: string }

export interface BufferedEditBasis {
  index: number
  startByte: number
  offset: number
  normalizedOffset: number
  text: string
  lineEndingShifts: { lf: number; crlf: number }
}

export type BufferedEditResult =
  | { status: 'ready'; changes: Array<{ basis: BufferedEditBasis; edit?: MarkdownEdit }>; count: number }
  | { status: 'snapshot'; before: string; after: string; position?: BufferedTextPosition; endPosition?: BufferedTextPosition }
  | { status: 'limit' | 'canceled' }

export interface BufferedMarkdownContext {
  openingFence: string | null
  openingFenceStart?: BufferedTextPosition
  openingFenceBodyStart?: BufferedTextPosition
  openingTable: string | null
  endsInsideFence: boolean
  orderedListStart?: number
  orderedListQuoteDepth?: number
  orderedListOffset?: number
  openingList?: string
  mediaPages?: { first: number; last: number }
  definitionsBefore: string[]
  definitionsAfter: string[]
  /** At least one requested label has yet to be found or ruled out. */
  referencesPending?: true
}

export type BufferedReferenceLookup = 'available' | 'complete'

/** Edit offsets are UTF-16 positions in decoded pages of the original disk version. */
export interface LargeFileDraft {
  version: string
  pages: Array<[index: number, edit: MarkdownEdit]>
  snapshot?: string
}

/** Byte-length changes in the old pages, in file order. Recovery drafts remain keyed to the disk version. */
export interface BufferedSaveProjection {
  previousVersion: string
  savedDraft: string
  pageShifts: Array<[page: number, deltaBytes: number]>
  /** First page whose saved text may differ from the corresponding edited page. Applies when line endings are preserved. */
  firstReflowedPage?: number
  lineEnding?: 'lf' | 'crlf'
}
