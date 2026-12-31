export interface DocumentSearchOptions {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  regexp: boolean
}

/** UTF-16 offsets in the normalized document. Context keeps any preceding text required by the matcher. */
export interface DocumentSearchCheckpoint {
  index: number
  start: number
  context: number
}

export interface DocumentSearchHit extends DocumentSearchCheckpoint {
  end: number
  groups?: Array<string | undefined>
}

export interface DocumentSearchBatch {
  count: number
  checkpoints: DocumentSearchCheckpoint[]
  first?: DocumentSearchHit
  selected?: DocumentSearchHit
}

export interface DocumentSearchRequest {
  text: string
  final: boolean
  origin?: number
  setup?: {
    options: DocumentSearchOptions
    checkpoint: DocumentSearchCheckpoint
    target?: number
  }
}

export type DocumentSearchResponse = DocumentSearchBatch | { error: 'lineTooLong' | 'failed' }

const CHECKPOINT_INTERVAL = 4096
const MAX_REGEX_LINE = 32 * 1024 ** 2

function patternFor({ query, caseSensitive, wholeWord, regexp }: DocumentSearchOptions): RegExp | undefined {
  if (!regexp && caseSensitive && !wholeWord) return
  const source = regexp ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = wholeWord ? `\\b(?:${source})\\b` : source
  const flags = caseSensitive ? 'g' : 'gi'
  try {
    return new RegExp(pattern, flags + 'u')
  } catch {
    return new RegExp(pattern, flags)
  }
}

export class SearchLineTooLong extends Error {}

export class DocumentSearchScanner {
  private readonly _pattern: RegExp | undefined
  private _count: number
  private _offset: number
  private _minimum: number
  private _tail = ''
  private _lineParts: string[] = []
  private _lineLength = 0

  constructor(
    private readonly _options: DocumentSearchOptions,
    checkpoint: DocumentSearchCheckpoint,
    private readonly _target?: number
  ) {
    this._pattern = patternFor(_options)
    this._count = checkpoint.index
    this._offset = checkpoint.context
    this._minimum = checkpoint.start
  }

  scan(
    text: string, final: boolean, origin?: number,
    receive?: (start: number, end: number, match?: RegExpExecArray) => void
  ): DocumentSearchBatch {
    const batch: DocumentSearchBatch = { count: this._count, checkpoints: [] }
    const accept = (start: number, end: number, context: number, result?: RegExpExecArray): void => {
      receive?.(start, end, result)
      const index = this._count++
      const first = !batch.first
      const selected = !batch.selected && (this._target === undefined ? origin !== undefined && start >= origin : index === this._target)
      if (first || selected || index % CHECKPOINT_INTERVAL === 0) {
        const checkpoint = { index, start, context }
        if (first || index % CHECKPOINT_INTERVAL === 0) batch.checkpoints.push(checkpoint)
        if (first || selected) {
          const hit = { ...checkpoint, end, groups: this._options.regexp ? result?.slice() : undefined }
          if (first) batch.first = hit
          if (selected) batch.selected = hit
        }
      }
    }
    if (this._options.regexp) this._scanLines(text, final, accept)
    else this._scanLiteral(text, final, accept)
    batch.count = this._count
    return batch
  }

  private _scanLiteral(text: string, final: boolean, accept: AcceptMatch): void {
    const input = this._tail + text
    const { query, wholeWord } = this._options
    // A Unicode word boundary needs the complete code point after the match.
    let limit = final ? input.length : Math.max(0, input.length - query.length + 1 - (wholeWord ? 2 : 0))
    if (splitsSurrogate(input, limit)) limit--
    const next = this._match(input, limit, false, accept)
    let context = Math.max(0, Math.min(next, input.length) - 2)
    if (splitsSurrogate(input, context)) context--
    this._minimum = this._offset + next
    this._offset += context
    this._tail = input.slice(context)
  }

  private _scanLines(text: string, final: boolean, accept: AcceptMatch): void {
    let start = 0
    let end = text.indexOf('\n')
    while (end !== -1 || final) {
      const last = end === -1
      const length = (last ? text.length : end) - start
      if (this._lineLength + length > MAX_REGEX_LINE) throw new SearchLineTooLong()
      const part = text.slice(start, start + length)
      const line = this._lineParts.length ? this._lineParts.join('') + part : part
      this._match(line, line.length + 1, true, accept)
      if (this._target !== undefined && this._count > this._target) return
      this._offset += line.length + 1
      this._lineParts = []
      this._lineLength = 0
      if (last) return
      start = end + 1
      end = text.indexOf('\n', start)
    }
    if (start < text.length) {
      this._lineLength += text.length - start
      if (this._lineLength > MAX_REGEX_LINE) throw new SearchLineTooLong()
      this._lineParts.push(text.slice(start))
    }
  }

  private _match(input: string, limit: number, line: boolean, accept: AcceptMatch): number {
    const pattern = this._pattern
    let next = Math.max(0, this._minimum - this._offset)
    while (next < limit) {
      if (pattern) pattern.lastIndex = next
      const result = pattern?.exec(input)
      const start = pattern ? result?.index ?? -1 : input.indexOf(this._options.query, next)
      if (start < 0 || start >= limit) break
      const end = start + (result?.[0].length ?? this._options.query.length)
      const context = line ? this._offset : this._offset + Math.max(0, start - 2)
      accept(this._offset + start, this._offset + end, context, result ?? undefined)
      if (this._target !== undefined && this._count > this._target) return end
      next = end > start ? end : end + (pattern?.unicode && splitsSurrogate(input, end + 1) ? 2 : 1)
    }
    return Math.max(next, limit)
  }
}

type AcceptMatch = (start: number, end: number, context: number, result?: RegExpExecArray) => void

function splitsSurrogate(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}
