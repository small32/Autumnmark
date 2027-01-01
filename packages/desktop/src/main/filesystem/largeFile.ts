import { createHash, randomUUID, type Hash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { open, realpath, rm, stat, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import iconv from 'iconv-lite'
import type { DiskBaseline, LineEnding, SaveFormatState } from '@shared/types/files'
import {
  LARGE_FILE_CLIPBOARD_MAX_UNITS,
  LARGE_FILE_PAGE_BYTES, LARGE_FILE_SCAN_PAGES,
  LARGE_FILE_RECOVERY_CHARS,
  LARGE_FILE_SEARCH_CHARS,
  LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES,
  bufferedDraftLengthLimit,
  bufferedMarkdownEncoding,
  isBufferedSnapshotId,
  type BufferedEditCommand,
  type BufferedEditResult,
  type BufferedFootnote,
  type BufferedMarkdownContext, type BufferedReferenceLookup,
  type BufferedSaveProjection,
  type BufferedTextPosition,
  type BufferedTextRange,
  type LargeFileDraft,
  type LargeFileMatch,
  type LargeFilePage
} from '@shared/largeFile'
import { applyMarkdownEdits, changedPageEdits, type MarkdownEdit } from '@shared/markdownEdits'
import { findBufferedText } from '@shared/bufferedSearch'
import {
  prepareBufferedEdit, readBufferedTextRange, selectionOffset, sourceEditsByPage, streamBufferedTextRange, validateRange
} from '@shared/bufferedEdit'
import { writeFileChunks } from './index'
import { writePreservingHardlinks } from './hardlinkWrite'
import { MarkdownContextIndex } from '@shared/markdownContextIndex'
import { guessEncoding } from './encoding'

type LargeFileBaseline = Extract<DiskBaseline, { fileVersion: string }>
type UnicodeEncoding = 'utf8' | 'utf16le' | 'utf16be'
type MultibyteLegacyEncoding = 'gbk' | 'gb18030' | 'big5' | 'shiftjis' | 'euckr'
type SingleByteLegacyEncoding = 'cp1252' | 'cp1251' | 'cp1250' | 'koi8r' | 'iso88591' | 'iso88592'
type LegacyEncoding = SingleByteLegacyEncoding | MultibyteLegacyEncoding
type BufferedEncoding = UnicodeEncoding | LegacyEncoding
type LargeFileSource = { pathname: string; baseline: LargeFileBaseline; bom: boolean; encoding?: BufferedEncoding }

const lookahead = 2048
const ioChunkBytes = 1024 ** 2
const boms: Record<UnicodeEncoding, Buffer> = {
  utf8: Buffer.from([0xef, 0xbb, 0xbf]),
  utf16le: Buffer.from([0xff, 0xfe]),
  utf16be: Buffer.from([0xfe, 0xff])
}
const decoderNames = { utf8: 'utf-8', utf16le: 'utf-16le', utf16be: 'utf-16be' }
const multibyteLegacy: ReadonlySet<string> = new Set<MultibyteLegacyEncoding>(['gbk', 'gb18030', 'big5', 'shiftjis', 'euckr'])
const singleByteLegacy: ReadonlySet<string> = new Set<SingleByteLegacyEncoding>(['cp1252', 'cp1251', 'cp1250', 'koi8r', 'iso88591', 'iso88592'])
const isMultibyteLegacy = (encoding: string | undefined): encoding is MultibyteLegacyEncoding =>
  encoding !== undefined && multibyteLegacy.has(encoding)
const isLegacyEncoding = (encoding: string | undefined): encoding is LegacyEncoding =>
  encoding !== undefined && (singleByteLegacy.has(encoding) || isMultibyteLegacy(encoding))
const displayEncoding = (encoding: LegacyEncoding): string =>
  ({
    cp1252: 'Windows-1252', cp1251: 'Windows-1251', cp1250: 'Windows-1250',
    koi8r: 'KOI8-R', iso88591: 'ISO-8859-1', iso88592: 'ISO-8859-2',
    gbk: 'GBK', gb18030: 'GB18030', big5: 'Big5', shiftjis: 'Shift_JIS', euckr: 'EUC-KR'
  })[encoding]

function decodePage(bytes: Buffer, encoding: BufferedEncoding = 'utf8'): string {
  if (!isLegacyEncoding(encoding)) return new TextDecoder(decoderNames[encoding], { fatal: true, ignoreBOM: true }).decode(bytes)
  const text = iconv.decode(bytes, encoding)
  if (!iconv.encode(text, encoding).equals(bytes))
    throw new Error('The document contains undecodable ' + displayEncoding(encoding) + ' bytes.')
  return text
}
const sourceBOM = (source: LargeFileSource) => isLegacyEncoding(source.encoding) ? Buffer.alloc(0) : boms[source.encoding ?? 'utf8']

function encodePage(text: string, source: LargeFileSource): Buffer {
  if (isLegacyEncoding(source.encoding)) {
    const bytes = iconv.encode(text, source.encoding)
    if (iconv.decode(bytes, source.encoding) !== text)
      throw new Error('The edits contain characters that cannot be represented in ' +
        displayEncoding(source.encoding) + '.')
    return bytes
  }
  if (source.encoding === 'utf16be') return Buffer.from(text, 'utf16le').swap16()
  return Buffer.from(text, source.encoding ?? 'utf8')
}

export function bufferedOffset(source: LargeFileSource, text: string, byteOffset?: number): number {
  const bytes = encodePage(text, source)
  if (byteOffset === undefined) return bytes.length
  if (!Number.isSafeInteger(byteOffset) || byteOffset < 0 || byteOffset > bytes.length) throw new Error('Invalid byte offset.')
  return decodePage(bytes.subarray(0, byteOffset), source.encoding).length
}
const writing = new Set<string>()
const savedContentChecks = new Map<string, Promise<boolean>>()

function fileIdentity(info: BigIntStats): string {
  return [info.dev, info.ino, info.size, info.mtimeNs].join('/')
}

function version(info: BigIntStats, hasSavedContent = false): LargeFileBaseline {
  // NTFS reads can change ctime. Open files keep the identity used by older recovery records.
  const openTime = process.platform === 'win32' ? info.birthtimeNs : info.ctimeNs
  const stamp = hasSavedContent && process.platform === 'win32' ? 'saved/' + info.ctimeNs : openTime
  return {
    exists: true,
    sizeBytes: Number(info.size),
    mtimeMs: Number(info.mtimeNs) / 1_000_000,
    fileVersion: createHash('sha256').update(fileIdentity(info) + '/' + stamp).digest('hex')
  }
}

export async function largeFileBaseline(pathname: string): Promise<LargeFileBaseline> {
  return version(await stat(pathname, { bigint: true }))
}

export async function bufferedFileIdentity(pathname: string, hasSavedContent = false): Promise<{ moveKey: string; diskVersion: string }> {
  const info = await stat(pathname, { bigint: true })
  return { moveKey: fileIdentity(info), diskVersion: version(info, hasSavedContent).fileVersion }
}

async function read(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) throw new Error('The file changed on disk while it was being read.')
    offset += bytesRead
  }
  return buffer
}

export async function probeLargeMarkdown(pathname: string, force = false, autoGuessEncoding = true, minimumBytes = 0) {
  const info = await stat(pathname, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' && !force) return null
    throw error
  })
  if (!info?.isFile() || (!force && info.size < minimumBytes)) return null
  if (info.size > Number.MAX_SAFE_INTEGER) throw new Error('The file is too large to address.')
  const file = await open(pathname, 'r')
  try {
    const opened = await file.stat({ bigint: true })
    const baseline = version(opened)
    const sample = await read(file, 0, Math.min(baseline.sizeBytes, 16 * 1024))
    const heuristic = (autoGuessEncoding || force) && sample.includes(0) ? detectUtf16WithoutBom(sample) : undefined
    const unicode: UnicodeEncoding = sample.subarray(0, 2).equals(boms.utf16le) ? 'utf16le' :
      sample.subarray(0, 2).equals(boms.utf16be) ? 'utf16be' : heuristic ?? 'utf8'
    let encoding: BufferedEncoding = unicode
    let text: string
    try {
      if (unicode === 'utf8' && sample.includes(0)) throw new Error('Invalid UTF-8')
      text = new TextDecoder(decoderNames[unicode], { fatal: true }).decode(sample, { stream: sample.length < baseline.sizeBytes })
    } catch {
      const guess = unicode === 'utf8' && (autoGuessEncoding || force) && !sample.includes(0)
        ? guessEncoding(sample, true).encoding : undefined
      const legacy = probeLegacySample(sample, legacyCandidates(guess), sample.length < baseline.sizeBytes)
      if (!legacy) {
        if (!force) return null
        throw new Error('The document encoding changed on disk.')
      }
      encoding = legacy.encoding
      text = legacy.text
    }
    if (encoding === 'utf8' && (autoGuessEncoding || force) && !sample.some(byte => byte >= 0x80) &&
      sample.length < baseline.sizeBytes) {
      const detected = await probeAfterAsciiPrefix(file, baseline.sizeBytes, sample.length)
      if (detected === null) {
        if (!force) return null
        throw new Error('The document encoding changed on disk.')
      }
      if (detected) encoding = detected
    }
    const newline = text.indexOf('\n')
    const lineEnding: LineEnding | undefined = newline < 0 ? undefined : text[newline - 1] === '\r' ? 'crlf' : 'lf'
    const bom = !isLegacyEncoding(encoding) && sample.subarray(0, boms[encoding].length).equals(boms[encoding])
    const physical = version(opened, true)
    const sha256 = await contentHash(file, physical)
    if (!sha256) throw new Error('The file changed on disk while it was being read.')
    // Old drafts identify pages by creation time on Windows; disk checks also need change time.
    if (physical.fileVersion !== baseline.fileVersion) baseline.diskVersion = physical.fileVersion
    baseline.savedContent = { identity: createHash('sha256').update(fileIdentity(opened)).digest('hex'), sha256 }
    return { baseline, bom, encoding, lineEnding }
  } finally {
    await file.close()
  }
}

function detectUtf16WithoutBom(sample: Buffer): 'utf16le' | 'utf16be' | undefined {
  const units = Math.floor(sample.length / 2)
  if (units < 8) return
  let evenZero = 0
  let oddZero = 0
  let littleAscii = 0
  let bigAscii = 0
  let littleNewlines = 0
  let bigNewlines = 0
  let littleHan = 0
  let bigHan = 0
  for (let index = 0; index < units * 2; index += 2) {
    const even = sample[index]
    const odd = sample[index + 1]
    if (!even) evenZero++
    if (!odd) oddZero++
    if (!odd && (even === 10 || even === 13 || even === 9 || even >= 32 && even < 127)) littleAscii++
    if (!even && (odd === 10 || odd === 13 || odd === 9 || odd >= 32 && odd < 127)) bigAscii++
    if (even === 10 && !odd) littleNewlines++
    if (odd === 10 && !even) bigNewlines++
    const little = even + odd * 256
    const big = odd + even * 256
    if (little >= 0x3400 && little <= 0x9fff) littleHan++
    if (big >= 0x3400 && big <= 0x9fff) bigHan++
  }
  if (littleAscii > units / 3 && evenZero < units / 20) return 'utf16le'
  if (bigAscii > units / 3 && oddZero < units / 20) return 'utf16be'
  // Han-heavy text supplies few ASCII units, but repeated LF still identifies the byte order.
  if (littleNewlines >= 2 && !bigNewlines && littleHan > units / 3) return 'utf16le'
  if (bigNewlines >= 2 && !littleNewlines && bigHan > units / 3) return 'utf16be'
}

function legacyCandidates(guess?: string): LegacyEncoding[] {
  if (guess === 'windows1252') return ['cp1252']
  if (guess === 'windows1251') return ['cp1251']
  if (guess === 'windows1250') return ['cp1250']
  if (guess === 'gb2312' || guess === 'gb18030') return ['gbk', 'gb18030']
  return isLegacyEncoding(guess) ? [guess] : []
}

function probeLegacySample(sample: Buffer, candidates: LegacyEncoding[], partial: boolean, midstream = false) {
  for (const encoding of candidates) {
    const width = isMultibyteLegacy(encoding) ? encoding === 'gb18030' ? 4 : 2 : 1
    for (let first = 0; first <= (midstream ? width - 1 : 0); first++) {
      for (let trim = 0; trim <= (partial ? width - 1 : 0) && first + trim < sample.length; trim++) {
        try {
          return { encoding, text: decodePage(sample.subarray(first, sample.length - trim), encoding) }
        } catch {
          continue
        }
      }
    }
  }
}

async function probeAfterAsciiPrefix(file: FileHandle, size: number, prefixLength: number): Promise<LegacyEncoding | null | undefined> {
  // Check the initial viewport and nearby pages before sampling distant offsets.
  // Files eligible for the ordinary loader can be validated end to end.
  const limit = size <= LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES ? size : Math.min(size, 4 * ioChunkBytes)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let previous: Buffer = Buffer.alloc(0)
  for (let offset = prefixLength; offset < limit;) {
    const length = Math.min(limit - offset, ioChunkBytes)
    const sample = await read(file, offset, length)
    const partial = offset + length < size
    try {
      decoder.decode(sample, { stream: partial })
    } catch {
      const input = Buffer.concat([previous, sample])
      return probeLegacySample(input, legacyCandidates(guessEncoding(input, true).encoding), partial, offset > prefixLength)?.encoding ?? null
    }
    previous = sample.subarray(-3)
    offset += length
  }
  if (limit === size) return

  const bytes = Math.min(size - prefixLength, 16 * 1024)
  const starts = new Set([Math.floor((size - bytes) / 2), size - bytes])
  for (const start of starts) {
    const sample = await read(file, start, bytes)
    let first = 0
    while (first < 3 && (sample[first] & 0xc0) === 0x80) first++
    const partial = start + bytes < size
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(first), { stream: partial })
    } catch {
      const guess = guessEncoding(sample, true).encoding
      const legacy = probeLegacySample(sample, legacyCandidates(guess), partial, true)
      return legacy?.encoding ?? null
    }
  }
}

function pageCount(source: LargeFileSource): number {
  const textBytes = source.baseline.sizeBytes - (source.bom ? sourceBOM(source).length : 0)
  return Math.max(1, Math.ceil((textBytes - lookahead) / LARGE_FILE_PAGE_BYTES))
}

function boundary(bytes: Buffer, index: number, encoding: BufferedEncoding | undefined): number {
  if (encoding === 'utf16le' || encoding === 'utf16be') {
    const unitAt = (offset: number) => encoding === 'utf16le' ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset)
    if (index + 1 >= bytes.length || (index >= 2 && unitAt(index - 2) === 10)) return index
    for (let offset = index; offset + 1 < Math.min(bytes.length, index + lookahead); offset += 2) {
      if (unitAt(offset) === 10) return offset + 2
    }
    const unit = unitAt(index)
    return unit >= 0xdc00 && unit <= 0xdfff ? index + 2 : index
  }
  if (index >= bytes.length || bytes[index - 1] === 10) return index
  const nextLine = bytes.subarray(index, index + lookahead).indexOf(10)
  if (nextLine >= 0) return index + nextLine + 1
  if (!isLegacyEncoding(encoding)) {
    while ((bytes[index] & 0xc0) === 0x80) index++
  }
  return index
}

async function readPageBytes(file: FileHandle, source: LargeFileSource, index: number) {
  const head = source.bom ? sourceBOM(source).length : 0
  const size = source.baseline.sizeBytes
  const nominalStart = head + index * LARGE_FILE_PAGE_BYTES
  const nominalEnd = index === pageCount(source) - 1 ? size : nominalStart + LARGE_FILE_PAGE_BYTES
  if (isMultibyteLegacy(source.encoding)) {
    const startByte = index === 0 ? 0 : await legacyBoundaryAt(file, source, source.encoding, index, nominalStart)
    const endByte = nominalEnd === size ? size : await legacyBoundaryAt(file, source, source.encoding, index + 1, nominalEnd)
    return { startByte, endByte, bytes: await read(file, startByte, endByte - startByte) }
  }
  const width = source.encoding === 'utf16le' || source.encoding === 'utf16be' ? 2 : 1
  const position = Math.max(head, nominalStart - width)
  const bytes = await read(file, position, Math.min(size, nominalEnd + lookahead) - position)
  const start = index === 0 ? 0 : boundary(bytes, nominalStart - position, source.encoding)
  const end = nominalEnd >= size ? bytes.length : boundary(bytes, nominalEnd - position, source.encoding)
  return { startByte: position + start, endByte: position + end, bytes: bytes.subarray(start, end) }
}

const legacyBoundaries = new Map<string, Map<number, number>>()

function legacyWidth(bytes: Buffer, offset: number, encoding: MultibyteLegacyEncoding): number {
  const first = bytes[offset]
  if (encoding === 'shiftjis') return first >= 0x81 && first <= 0x9f || first >= 0xe0 && first <= 0xfc ? 2 : 1
  if (first < 0x81 || first > 0xfe) return 1
  const second = bytes[offset + 1]
  return encoding === 'gb18030' && second >= 0x30 && second <= 0x39 ? 4 : 2
}

async function legacyBoundaryAt(
  file: FileHandle, source: LargeFileSource, encoding: MultibyteLegacyEncoding, index: number, nominal: number
): Promise<number> {
  const key = encoding + ':' + (source.baseline.diskVersion ?? source.baseline.fileVersion)
  const boundaries = legacyBoundaries.get(key) ?? new Map([[0, 0]])
  legacyBoundaries.delete(key)
  legacyBoundaries.set(key, boundaries)
  if (legacyBoundaries.size > 8) {
    const oldest = legacyBoundaries.keys().next().value
    if (oldest !== undefined) legacyBoundaries.delete(oldest)
  }
  const cached = boundaries.get(index)
  if (cached !== undefined) return cached
  const around = await read(file, nominal - 1, Math.min(lookahead + 1, source.baseline.sizeBytes - nominal + 1))
  const line = around.indexOf(10)
  let offset = nominal + line
  if (line < 0) {
    // A trail byte can also look like a lead. Start from a confirmed character boundary.
    let earlier = index - 1
    while (!boundaries.has(earlier)) earlier--
    offset = boundaries.get(earlier) ?? 0
    while (offset < nominal) {
      const length = Math.min(ioChunkBytes, nominal - offset)
      const data = await read(file, offset, Math.min(length + 3, source.baseline.sizeBytes - offset))
      let local = 0
      while (local < length) local += legacyWidth(data, local, encoding)
      offset += local
    }
  }
  boundaries.set(index, offset)
  return offset
}

async function contentHash(file: FileHandle, before: LargeFileBaseline): Promise<string | undefined> {
  const digest = createHash('sha256')
  const chunk = Buffer.allocUnsafe(Math.min(ioChunkBytes, before.sizeBytes))
  for (let offset = 0; offset < before.sizeBytes;) {
    const length = Math.min(chunk.length, before.sizeBytes - offset)
    const { bytesRead } = await file.read(chunk, 0, length, offset)
    if (bytesRead === 0) return undefined
    digest.update(chunk.subarray(0, bytesRead))
    offset += bytesRead
  }
  const after = version(await file.stat({ bigint: true }), true)
  return after.fileVersion === before.fileVersion ? digest.digest('hex') : undefined
}

async function matchesOpenFile(file: FileHandle, baseline: LargeFileBaseline): Promise<boolean> {
  const info = await file.stat({ bigint: true })
  const current = version(info, !!baseline.savedContent)
  const { fileVersion } = current
  if (fileVersion === (baseline.diskVersion ?? baseline.fileVersion)) return true

  // Writes by a sync client can change timestamps even when the saved bytes match.
  const saved = baseline.savedContent
  if (!saved || current.sizeBytes !== baseline.sizeBytes) return false
  const key = fileVersion + ':' + saved.sha256
  const pending = savedContentChecks.get(key)
  if (pending) return pending
  const check = contentHash(file, current).then(hash => hash === saved.sha256).catch(error => {
    if (savedContentChecks.get(key) === check) savedContentChecks.delete(key)
    throw error
  })
  savedContentChecks.set(key, check)
  const oldest = savedContentChecks.keys().next().value
  if (savedContentChecks.size > 32 && oldest !== undefined) savedContentChecks.delete(oldest)
  return check
}

export async function matchesLargeFileBaseline(pathname: string, baseline: LargeFileBaseline): Promise<boolean> {
  const file = await open(pathname, 'r')
  try {
    return await matchesOpenFile(file, baseline)
  } finally {
    await file.close()
  }
}

async function verify(file: FileHandle, source: LargeFileSource): Promise<void> {
  const matches = await matchesOpenFile(file, source.baseline)
  if (!matches)
    throw new Error('The file changed on disk. Reopen it before continuing.')
}

async function openSource(source: LargeFileSource): Promise<FileHandle> {
  const file = await open(source.pathname, 'r')
  try {
    await verify(file, source)
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

export async function readLargeFilePage(source: LargeFileSource, index: number): Promise<LargeFilePage> {
  const [page] = await readLargeFileWindow(source, index, 0)
  return page
}

export async function readLargeFileWindow(source: LargeFileSource, index: number, radius = 1): Promise<LargeFilePage[]> {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid page number.')
  const count = pageCount(source)
  index = Math.min(index, count - 1)
  const first = Math.max(0, index - radius)
  return readLargeFilePages(source, first, index + radius - first + 1)
}

export async function readLargeFilePages(source: LargeFileSource, first: number, length: number): Promise<LargeFilePage[]> {
  const count = pageCount(source)
  if (!Number.isSafeInteger(first) || first < 0 || first >= count || !Number.isSafeInteger(length) || length < 1 || length > LARGE_FILE_SCAN_PAGES)
    throw new Error('Invalid page range.')
  const last = Math.min(count - 1, first + length - 1)
  const file = await openSource(source)
  try {
    const pages = await readPageBatch(file, source, first, last)
    await verify(file, source)
    return pages
  } finally {
    await file.close()
  }
}

async function readPageBatch(file: FileHandle, source: LargeFileSource, first: number, last: number): Promise<LargeFilePage[]> {
  const count = pageCount(source)
  const { baseline: { sizeBytes, fileVersion }, encoding } = source
  const pages: LargeFilePage[] = []
  const append = (index: number, bytes: Buffer, startByte: number, endByte: number): void => {
    pages.push({ index, count, sizeBytes, startByte, endByte, text: decodePage(bytes, encoding), version: fileVersion })
  }
  if (first === last || isMultibyteLegacy(encoding)) {
    for (let page = first; page <= last; page++) {
      const { bytes, startByte, endByte } = await readPageBytes(file, source, page)
      append(page, bytes, startByte, endByte)
    }
    return pages
  }
  const head = source.bom ? sourceBOM(source).length : 0
  const width = encoding === 'utf16le' || encoding === 'utf16be' ? 2 : 1
  const nominalStart = head + first * LARGE_FILE_PAGE_BYTES
  const position = Math.max(head, nominalStart - width)
  const endByte = last === count - 1 ? sizeBytes : Math.min(sizeBytes, head + (last + 1) * LARGE_FILE_PAGE_BYTES + lookahead)
  const bytes = await read(file, position, endByte - position)
  let start = first === 0 ? 0 : boundary(bytes, nominalStart - position, encoding)
  for (let page = first; page <= last; page++) {
    const end = page === count - 1 ? bytes.length : boundary(bytes, head + (page + 1) * LARGE_FILE_PAGE_BYTES - position, encoding)
    append(page, bytes.subarray(start, end), position + start, position + end)
    start = end
  }
  return pages
}

function readBufferedDraft(serialized: string): LargeFileDraft {
  const editLimitError = 'The pending large-file edits exceed the recovery limit.'
  if (typeof serialized !== 'string' || serialized.length > bufferedDraftLengthLimit(true))
    throw new Error(editLimitError)
  const draft = JSON.parse(serialized) as LargeFileDraft | null
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Invalid buffered draft')
  if (draft.snapshot !== undefined && !isBufferedSnapshotId(draft.snapshot)) throw new Error('Invalid buffered snapshot')
  if (serialized.length > bufferedDraftLengthLimit(draft.snapshot !== undefined)) throw new Error(editLimitError)
  return draft
}

function parseDraft(source: LargeFileSource, serialized: string): LargeFileDraft['pages'] {
  if (!serialized) return []
  const draft = readBufferedDraft(serialized)
  if (draft.version !== source.baseline.fileVersion || !Array.isArray(draft.pages))
    throw new Error('These edits belong to a different version of the file.')
  const pages = new Set<number>()
  for (const entry of draft.pages) {
    if (!Array.isArray(entry)) throw new Error('Invalid page edit.')
    const [index, edit] = entry
    if (!Number.isSafeInteger(index) || index < 0 || index >= pageCount(source) || pages.has(index) ||
      !edit || !Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.end) ||
      edit.start < 0 || edit.end < edit.start || typeof edit.text !== 'string' ||
      edit.text.length > LARGE_FILE_RECOVERY_CHARS || !edit.text.isWellFormed())
      throw new Error('Invalid page edit.')
    pages.add(index)
  }
  return draft.pages
}

function applyPageEdit(source: LargeFileSource, bytes: Buffer, edit?: MarkdownEdit): string {
  const original = decodePage(bytes, source.encoding)
  if (!edit) return original
  const updated = applyMarkdownEdits(original, [edit])
  if (!updated.isWellFormed()) throw new Error('Invalid page edit.')
  return updated
}

export class BufferedMarkdownSyntax {
  private readonly _index = new MarkdownContextIndex()
  private _draft = new Map<number, MarkdownEdit>()
  private _edits = ''
  private readonly _lifetime = new AbortController()
  private _scan: Promise<void> = Promise.resolve()

  constructor(private readonly _source: LargeFileSource) {}

  matches(source: LargeFileSource): boolean {
    return this._source.pathname === source.pathname && this._source.baseline.fileVersion === source.baseline.fileVersion &&
      this._source.baseline.diskVersion === source.baseline.diskVersion &&
      this._source.encoding === source.encoding
  }

  dispose(): void {
    this._lifetime.abort()
  }

  async context(
    first: number, last: number, labels: readonly string[], edits = '', signal?: AbortSignal, references: BufferedReferenceLookup = 'complete'
  ): Promise<BufferedMarkdownContext> {
    const count = pageCount(this._source)
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first || last >= count ||
      !Array.isArray(labels) || labels.some(label => typeof label !== 'string' || label.length > 999))
      throw new Error('Invalid Markdown context request.')
    return this._request(async() => {
      this._lifetime.signal.throwIfAborted()
      signal?.throwIfAborted()
      this._rebase(edits)
      await this._scanTo(Math.min(count, last + 2), references === 'available' ? [] : labels, signal, undefined, last)
      signal?.throwIfAborted()
      return this._index.context(first, last, labels, count)
    })
  }

  footnote(identifier: string, edits: string): Promise<BufferedFootnote | null> {
    if (typeof identifier !== 'string' || !identifier || identifier.length > 999) return Promise.resolve(null)
    return this._request(async() => {
      this._lifetime.signal.throwIfAborted()
      this._rebase(edits)
      await this._scanTo(0, [], undefined, identifier)
      return this._index.footnote(identifier) ?? null
    })
  }

  private _request<T>(task: () => Promise<T>): Promise<T> {
    const operation = this._scan.then(task)
    this._scan = operation.then(() => {}, () => {})
    return operation
  }

  private _rebase(edits: string): void {
    if (edits === this._edits) return
    const next = new Map(parseDraft(this._source, edits))
    let firstChanged = Number.POSITIVE_INFINITY
    let lastChanged = -1
    for (const page of changedPageEdits(this._draft, next)) {
      firstChanged = Math.min(firstChanged, page)
      lastChanged = Math.max(lastChanged, page)
    }
    if (lastChanged >= 0) this._index.invalidateFrom(firstChanged, lastChanged)
    this._draft = next
    this._edits = edits
  }

  private async _scanTo(required: number, labels: readonly string[], request?: AbortSignal, footnote?: string, mediaLast?: number): Promise<void> {
    const count = pageCount(this._source)
    const found = () => this._index.hasDefinitions(labels) && (footnote === undefined || this._index.footnote(footnote) !== undefined) &&
      (mediaLast === undefined || !this._index.needsMediaLookahead(mediaLast))
    if (this._index.pagesIndexed >= required && (this._index.pagesIndexed === count || found())) return
    const signal = this._lifetime.signal
    const file = await openSource(this._source)
    try {
      while (this._index.pagesIndexed < count) {
        signal.throwIfAborted()
        if (request?.aborted) break
        const index = this._index.pagesIndexed
        const { bytes } = await readPageBytes(file, this._source, index)
        const text = applyPageEdit(this._source, bytes, this._draft.get(index)).replace(/\r\n?/g, '\n')
        this._index.addPage(text, index === count - 1)
        if (this._index.canReuseSuffix()) this._index.reuseSuffix()
        const scanned = this._index.pagesIndexed
        if (scanned >= required && (scanned === required || scanned % 16 === 0 || scanned === count) && found()) break
      }
      await verify(file, this._source)
    } catch (error) {
      this.dispose()
      throw error
    } finally {
      await file.close()
    }
  }
}

export async function readBufferedExportSnapshot(source: LargeFileSource, serialized: string): Promise<string | null> {
  // The current styled export pipeline still holds the whole HTML and pagination tree in memory.
  const maxBytes = 16 * 1024 ** 2
  if (source.baseline.sizeBytes > maxBytes) return null
  const edits = new Map(parseDraft(source, serialized))
  const file = await openSource(source)
  try {
    let bytes = 0
    const parts: string[] = []
    const count = pageCount(source)
    for (let index = 0; index < count; index++) {
      const page = await readPageBytes(file, source, index)
      const text = applyPageEdit(source, page.bytes, edits.get(index))
      bytes += Buffer.byteLength(text)
      if (bytes > maxBytes) return null
      parts.push(text)
    }
    await verify(file, source)
    return parts.join('').replace(/\r\n?/g, '\n')
  } finally {
    await file.close()
  }
}

export async function* streamBufferedMarkdown(source: LargeFileSource, serialized: string): AsyncGenerator<string> {
  const edits = new Map(parseDraft(source, serialized))
  const file = await openSource(source)
  try {
    for (let index = 0; index < pageCount(source); index++) {
      const { bytes } = await readPageBytes(file, source, index)
      yield applyPageEdit(source, bytes, edits.get(index))
    }
    await verify(file, source)
  } finally {
    await file.close()
  }
}

export function bufferedDraftSnapshot(serialized: string): string | undefined {
  if (!serialized) return
  return readBufferedDraft(serialized).snapshot
}

export async function readArchivedBuffer(source: LargeFileSource, archive: string, identifier?: string): Promise<LargeFileSource> {
  if (identifier === undefined) return source
  if (!isBufferedSnapshotId(identifier))
    throw new Error('Invalid buffered snapshot')
  const pathname = path.join(archive, identifier + '.md')
  const baseline = await largeFileBaseline(pathname)
  return { ...source, pathname, baseline: { ...baseline, fileVersion: source.baseline.fileVersion, diskVersion: baseline.fileVersion } }
}

export async function archiveBufferedRangeEdit(
  source: LargeFileSource, archive: string, serialized: string, range: BufferedTextRange, replacement: string, signal: AbortSignal
): Promise<{ status: 'snapshot'; before: string; after: string; position?: BufferedTextPosition; endPosition?: BufferedTextPosition }> {
  const draft = new Map(parseDraft(source, serialized))
  const count = pageCount(source)
  let outputBytes = source.bom ? sourceBOM(source).length : 0
  let origin = outputBytes
  validateRange(range, count)
  async function* edited(): AsyncGenerator<Uint8Array> {
    const file = await openSource(source)
    try {
      if (source.bom) yield sourceBOM(source)
      for (let index = 0; index < count; index++) {
        signal.throwIfAborted()
        if (index > range.start.page && index < range.end.page) continue
        const { bytes } = await readPageBytes(file, source, index)
        if ((index < range.start.page || index > range.end.page) && !draft.has(index)) {
          yield bytes
          outputBytes += bytes.length
          continue
        }
        const text = applyPageEdit(source, bytes, draft.get(index))
        const start = index === range.start.page ? selectionOffset(text, range.start.offset) : 0
        const end = index === range.end.page ? selectionOffset(text, range.end.offset) : text.length
        if (start > end || end > text.length) throw new Error('Invalid document selection')
        if (index === range.start.page || index === range.end.page) {
          if (index === range.start.page) origin = outputBytes + encodePage(text.slice(0, start), source).length
          const output = encodePage(text.slice(0, start) + (index === range.start.page ? replacement : '') + text.slice(end), source)
          yield output
          outputBytes += output.length
        } else {
          const output = encodePage(text, source)
          yield output
          outputBytes += output.length
        }
      }
      await verify(file, source)
    } finally {
      await file.close()
    }
  }
  const result = await writeArchivedPair(source, archive, serialized, signal, edited())
  const editedSource = await readArchivedBuffer(source, archive, result.after)
  return { ...result, position: await positionAtByte(editedSource, origin),
    endPosition: await positionAtByte(editedSource, origin + encodePage(replacement, source).length) }
}

async function positionAtByte(source: LargeFileSource, byte: number): Promise<BufferedTextPosition | undefined> {
  const head = source.bom ? sourceBOM(source).length : 0
  const pages = await readLargeFileWindow(source, Math.max(0, Math.floor((byte - head) / LARGE_FILE_PAGE_BYTES)))
  const page = pages.find(page => page.startByte <= byte && (page.endByte > byte || page.index === page.count - 1 && page.endByte === byte))
  if (!page) return
  const units = bufferedOffset(source, page.text, byte - page.startByte)
  return { page: page.index, offset: page.text.slice(0, units).replace(/\r\n/g, '\n').length }
}

export async function archiveBufferedSourceEdits(
  source: LargeFileSource, archive: string, serialized: string, edits: AsyncIterable<MarkdownEdit>, signal: AbortSignal
): Promise<{ status: 'snapshot'; before: string; after: string }> {
  const draft = new Map(parseDraft(source, serialized))
  async function* edited(): AsyncGenerator<Uint8Array> {
    const file = await openSource(source)
    try {
      if (source.bom) yield sourceBOM(source)
      for await (const { page, changes } of sourceEditsByPage(pageCount(source), async index => {
        signal.throwIfAborted()
        const { bytes } = await readPageBytes(file, source, index)
        const edit = draft.get(index)
        return { text: applyPageEdit(source, bytes, edit), original: edit ? undefined : bytes }
      }, edits)) {
        const text = changes.length ? applyMarkdownEdits(page.text, changes) : page.text
        if (!text.isWellFormed()) throw new Error('A document edit splits a Unicode character')
        yield !changes.length && page.original ? page.original : encodePage(text, source)
      }
      await verify(file, source)
    } finally {
      await file.close()
    }
  }
  return writeArchivedPair(source, archive, serialized, signal, edited())
}

async function writeArchivedPair(
  source: LargeFileSource, archive: string, serialized: string, signal: AbortSignal, edited: AsyncIterable<Uint8Array>
): Promise<{ status: 'snapshot'; before: string; after: string }> {
  const existing = bufferedDraftSnapshot(serialized)
  const before = existing ?? randomUUID()
  const after = randomUUID()
  const beforePath = path.join(archive, before + '.md')
  const afterPath = path.join(archive, after + '.md')
  async function* original(): AsyncGenerator<Uint8Array> {
    const file = await openSource(source)
    try {
      for (let offset = 0; offset < source.baseline.sizeBytes; offset += ioChunkBytes) {
        signal.throwIfAborted()
        yield await read(file, offset, Math.min(ioChunkBytes, source.baseline.sizeBytes - offset))
      }
      await verify(file, source)
    } finally {
      await file.close()
    }
  }
  const commit = async(): Promise<void> => signal.throwIfAborted()
  try {
    if (!existing) await writeFileChunks(beforePath, original(), commit, 0o600, { minimumBytes: source.baseline.sizeBytes })
    await writeFileChunks(afterPath, edited, commit, 0o600, { minimumBytes: 0 })
    return { status: 'snapshot', before, after }
  } catch (error) {
    if (!existing) await rm(beforePath, { force: true })
    await rm(afterPath, { force: true })
    throw error
  }
}

export async function findInLargeFile(
  source: LargeFileSource, serialized: string, query: string, index: number, offset: number, signal: AbortSignal, caseSensitive = true
): Promise<LargeFileMatch | null> {
  if (typeof query !== 'string' || !query.length || query.length > LARGE_FILE_SEARCH_CHARS ||
    !Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(offset) || offset < 0)
    return null
  const pages = new Map(parseDraft(source, serialized))
  const file = await openSource(source)
  try {
    const found = await findBufferedText(query, caseSensitive, index, offset, pageCount(source), async page => {
      const { bytes } = await readPageBytes(file, source, page)
      return applyPageEdit(source, bytes, pages.get(page)).replace(/\r\n?/g, '\n')
    }, signal)
    await verify(file, source)
    return found
  } finally {
    await file.close()
  }
}

export async function prepareLargeFileEdit(
  source: LargeFileSource, serialized: string, command: BufferedEditCommand,
  extents: Array<{ index: number; start: number; end: number }>, signal: AbortSignal
): Promise<BufferedEditResult> {
  const draft = new Map(parseDraft(source, serialized))
  if (command.kind === 'source-edits') {
    if (JSON.stringify(command.edits).length > LARGE_FILE_RECOVERY_CHARS) return { status: 'limit' }
    for (const edit of command.edits) encodePage(edit.text, source)
  } else encodePage(command.replacement, source)
  const file = await openSource(source)
  try {
    const count = pageCount(source)
    const batchSize = command.kind === 'replace' && !isMultibyteLegacy(source.encoding) ? LARGE_FILE_SCAN_PAGES : 1
    let batch: LargeFilePage[] = []
    const result = await prepareBufferedEdit(command, count, async index => {
      const cached = batch.length ? batch[index - batch[0].index] : undefined
      if (cached) return cached
      batch = await readPageBatch(file, source, index, Math.min(index + batchSize, count) - 1)
      return batch[0]
    }, draft, extents, text => encodePage(text, source).length, signal)
    await verify(file, source)
    return result
  } finally {
    await file.close()
  }
}

export async function copyLargeFileRange(
  source: LargeFileSource, serialized: string, range: BufferedTextRange, maximum = LARGE_FILE_CLIPBOARD_MAX_UNITS
): Promise<string | null> {
  const draft = new Map(parseDraft(source, serialized))
  const file = await openSource(source)
  try {
    const readPage = async(index: number): Promise<string> => {
      const { bytes } = await readPageBytes(file, source, index)
      return applyPageEdit(source, bytes, draft.get(index))
    }
    if ((range.end.page - range.start.page + 1) * (LARGE_FILE_PAGE_BYTES + lookahead) + serialized.length > maximum) {
      let units = 0
      for await (const text of streamBufferedTextRange(range, pageCount(source), readPage)) {
        units += text.length
        if (units > maximum) return null
      }
    }
    const result = await readBufferedTextRange(range, pageCount(source), readPage, maximum)
    await verify(file, source)
    return result
  } finally {
    await file.close()
  }
}

async function finalNewlineEdit(
  file: FileHandle, source: LargeFileSource, edits: Map<number, MarkdownEdit>, policy: 0 | 1, lineEnding: LineEnding
): Promise<{ page: number; end: number; suffix: string } | undefined> {
  let tail: string | undefined = ''
  for (let page = pageCount(source) - 1; page >= 0; page--) {
    const { bytes } = await readPageBytes(file, source, page)
    const text = applyPageEdit(source, bytes, edits.get(page))
    let end = text.length
    while (end && (text[end - 1] === '\r' || text[end - 1] === '\n')) end--
    // Two units suffice to distinguish LF and CRLF from a longer suffix.
    tail = tail !== undefined && tail.length + text.length - end <= 2 ? text.slice(end) + tail : undefined
    if (end) {
      const suffix = policy === 0 ? '' : tail === '\r\n' || tail === '\n' ? tail : lineEnding === 'crlf' ? '\r\n' : '\n'
      return tail === suffix ? undefined : { page, end, suffix }
    }
  }
  if (tail !== '') return { page: 0, end: 0, suffix: '' }
}

export async function captureOriginalBytes(source: LargeFileSource, limit: number): Promise<Buffer | undefined> {
  if (source.baseline.sizeBytes > limit) return
  const file = await openSource(source)
  try {
    const data = await read(file, 0, source.baseline.sizeBytes)
    await verify(file, source)
    return data
  } finally {
    await file.close()
  }
}

export async function writeLargeFile(
  source: LargeFileSource, destination: string, serialized: string, lineEnding?: LineEnding, verifyTarget?: () => Promise<void>,
  format?: Pick<SaveFormatState, 'encoding' | 'lineEnding' | 'trimTrailingNewline'>,
  observeOutput?: (chunk: Buffer) => void
): Promise<{ baseline: LargeFileBaseline; projection?: BufferedSaveProjection }> {
  const encoding = format ? bufferedMarkdownEncoding(format.encoding.encoding) : source.encoding ?? 'utf8'
  if (!encoding) throw new Error('The requested encoding is unavailable for large documents.')
  const outputSource = { ...source, encoding, bom: format?.encoding.isBom ?? source.bom }
  const reencoded = encoding !== (source.encoding ?? 'utf8') || outputSource.bom !== source.bom
  const newlinePolicy = format?.trimTrailingNewline
  const newlineEdit = newlinePolicy === 0 || newlinePolicy === 1
  const edits = parseDraft(source, serialized).sort(([a], [b]) => a - b)
  const pageShifts: BufferedSaveProjection['pageShifts'] = []
  const count = pageCount(source)
  const head = source.bom ? sourceBOM(source).length : 0
  let firstReflowedPage: number | undefined
  let canProject = !reencoded

  async function* chunks(): AsyncGenerator<Buffer> {
    const file = await openSource(source)
    let position = 0
    try {
      const byPage = new Map(edits)
      const tail = format && newlineEdit ? await finalNewlineEdit(file, source, byPage, newlinePolicy, format.lineEnding) : undefined
      if (lineEnding || reencoded || tail) {
        if (outputSource.bom) yield sourceBOM(outputSource)
        if (tail) canProject = false
        let pendingCR = ''
        for (let index = 0; index <= (tail?.page ?? count - 1); index++) {
          const { bytes } = await readPageBytes(file, source, index)
          const edited = applyPageEdit(source, bytes, byPage.get(index))
          let text = tail?.page === index ? edited.slice(0, tail.end) + tail.suffix : edited
          if (lineEnding) {
            text = pendingCR + text
            pendingCR = text.endsWith('\r') ? '\r' : ''
            if (pendingCR) {
              text = text.slice(0, -1)
              canProject = false
            }
            text = text.replace(/\r\n?|\n/g, lineEnding === 'crlf' ? '\r\n' : '\n')
          }
          const encoded = encodePage(text, outputSource)
          if (encoded.length !== bytes.length) pageShifts.push([index, encoded.length - bytes.length])
          yield encoded
        }
        if (pendingCR) yield encodePage(lineEnding === 'crlf' ? '\r\n' : '\n', outputSource)
        await verify(file, source)
        return
      }
      for (const [index, edit] of edits) {
        const { startByte, endByte, bytes } = await readPageBytes(file, source, index)
        const text = applyPageEdit(source, bytes, edit)
        while (position < startByte) {
          const size = Math.min(ioChunkBytes, startByte - position)
          yield await read(file, position, size)
          position += size
        }
        const encoded = encodePage(text, source)
        const shift = encoded.length - bytes.length
        if (shift) pageShifts.push([index, shift])
        if (firstReflowedPage === undefined) {
          for (const cut of [index, index + 1]) {
            if (cut === 0 || cut === count) continue
            const nominal = head + cut * LARGE_FILE_PAGE_BYTES - startByte
            // A cut inspects the preceding newline and up to one character beyond its lookahead.
            const start = Math.max(0, nominal - 2)
            const end = Math.max(0, nominal + lookahead + 4)
            const moved = cut > index && shift !== 0
            if (moved || isMultibyteLegacy(source.encoding) || !bytes.subarray(start, end).equals(encoded.subarray(start, end))) {
              firstReflowedPage = cut - 1
              break
            }
          }
        }
        if (encoded.length) yield encoded
        position = endByte
      }
      while (position < source.baseline.sizeBytes) {
        const size = Math.min(ioChunkBytes, source.baseline.sizeBytes - position)
        yield await read(file, position, size)
        position += size
      }
      await verify(file, source)
    } finally {
      await file.close()
    }
  }

  async function* hashedChunks(digest: Hash): AsyncGenerator<Buffer> {
    for await (const bytes of chunks()) {
      digest.update(bytes)
      observeOutput?.(bytes)
      yield bytes
    }
  }

  const canonical = await realpath(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return path.resolve(destination)
  })
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical
  if (writing.has(key)) throw new Error('Another save is updating this file.')
  writing.add(key)
  try {
    const digest = createHash('sha256')
    const minimumBytes = lineEnding || reencoded || newlineEdit ? 0 :
      Math.max(0, source.baseline.sizeBytes - edits.length * (LARGE_FILE_PAGE_BYTES + 2 * lookahead))
    const beforeReplace = async() => {
      await verifyTarget?.()
      const matches = await matchesLargeFileBaseline(source.pathname, source.baseline)
      if (!matches)
        throw new Error('The file changed on disk. The edited copy was not written.')
    }
    await writePreservingHardlinks(destination, async target => {
      const reserveBytes = target === destination ? 0 : (await stat(destination)).size
      const output = hashedChunks(digest)
      await writeFileChunks(target, output, target === destination ? beforeReplace : undefined,
        undefined, { minimumBytes, reserveBytes })
    }, beforeReplace)
    const info = await stat(destination, { bigint: true })
    const baseline = version(info, true)
    baseline.savedContent = {
      identity: createHash('sha256').update(fileIdentity(info)).digest('hex'),
      sha256: digest.digest('hex')
    }
    const savedCount = pageCount({ ...outputSource, baseline })
    if (!lineEnding && savedCount !== count)
      firstReflowedPage = Math.min(firstReflowedPage ?? Infinity, Math.min(count, savedCount) - 1)
    const projection = canProject
      ? { previousVersion: source.baseline.fileVersion, savedDraft: serialized, pageShifts, firstReflowedPage, lineEnding }
      : undefined
    return { baseline, projection }
  } finally {
    writing.delete(key)
  }
}
