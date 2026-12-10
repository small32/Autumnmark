import type {
  DocumentSearchCheckpoint, DocumentSearchHit, DocumentSearchOptions, DocumentSearchRequest, DocumentSearchResponse
} from '@shared/documentSearch'
import type { BufferedTextPosition, BufferedTextRange } from '@shared/largeFile'
import DocumentSearchWorker from './documentSearch.worker?worker'

export interface DocumentSearchStatus {
  index: number
  count: number
  scanning: boolean
  error?: 'lineTooLong' | 'failed'
  jump?: { index: number; phase: 'waiting' | 'locating' | 'outOfRange' }
}

type Direction = 'next' | 'previous'

class SearchFailure extends Error {
  constructor(readonly code: NonNullable<DocumentSearchStatus['error']>) {
    super(code)
  }
}

function createScanner(signal: AbortSignal) {
  const worker = new DocumentSearchWorker()
  const close = () => {
    signal.removeEventListener('abort', close)
    worker.terminate()
  }
  signal.addEventListener('abort', close, { once: true })
  const scan = async(request: DocumentSearchRequest) => {
    signal.throwIfAborted()
    let cancel: () => void = () => {}
    try {
      return await new Promise<Exclude<DocumentSearchResponse, { error: string }>>((resolve, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
        worker.onmessage = ({ data }: MessageEvent<DocumentSearchResponse>) => {
          if ('error' in data) reject(new SearchFailure(data.error))
          else resolve(data)
        }
        worker.onerror = event => reject(new Error(event.message))
        worker.postMessage(request)
      })
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  return { scan, close }
}

function lastAtOrBefore<T>(items: T[], target: number, key: (item: T) => number): number {
  let left = 0
  let right = items.length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (key(items[middle]) <= target) left = middle + 1
    else right = middle
  }
  return left - 1
}

/** Keep sparse checkpoints so common queries do not allocate one position per hit in a large document. */
export class BufferedDocumentSearch {
  private readonly _controller = new AbortController()
  private readonly _pageStarts = [0]
  private readonly _checkpoints: DocumentSearchCheckpoint[] = []
  private _first: DocumentSearchHit | undefined
  private _initial: DocumentSearchHit | undefined
  private _active: DocumentSearchHit | undefined
  private _steps = 0
  private _locating = false
  private _scanning = true
  private _count = 0
  private _error: DocumentSearchStatus['error']
  private _jump: DocumentSearchStatus['jump']
  private _jumpController: AbortController | undefined
  private _lastStatus: DocumentSearchStatus | undefined

  constructor(
    readonly options: DocumentSearchOptions,
    private readonly _pageCount: number,
    private readonly _read: (first: number) => Promise<string[]>,
    private readonly _publish: (status: DocumentSearchStatus) => void,
    private readonly _reveal: (range: BufferedTextRange, match: string | undefined, signal: AbortSignal) => Promise<boolean>
  ) {}

  close(): void {
    this._controller.abort()
  }

  get selection(): { range: BufferedTextRange; groups?: Array<string | undefined> } | undefined {
    const hit = this._active
    if (hit) return { range: this._range(hit), groups: hit.groups }
  }

  navigate(direction: Direction): void {
    this.cancelJump()
    this._steps += direction === 'next' ? 1 : -1
    void this._navigate()
  }

  jumpTo(index: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || this._error || this._controller.signal.aborted) return
    this._jumpController?.abort()
    this._jumpController = undefined
    this._steps = 0
    this._jump = { index, phase: 'waiting' }
    void this._navigate()
    this._showStatus()
  }

  cancelJump(): void {
    if (!this._jump) return
    this._jumpController?.abort()
    this._jumpController = undefined
    this._jump = undefined
    this._showStatus()
  }

  async scan(origin: BufferedTextPosition, select: boolean, selection?: BufferedTextRange): Promise<void> {
    this._showStatus()
    const signal = this._controller.signal
    const checkpoint = { index: 0, start: 0, context: 0 }
    let setup: DocumentSearchRequest['setup'] = { options: this.options, checkpoint }
    let scanner: ReturnType<typeof createScanner> | undefined
    try {
      scanner = createScanner(signal)
      for (let page = 0; page < this._pageCount;) {
        signal.throwIfAborted()
        const pages = await this._read(page)
        // An empty page would leave `page` unchanged and spin forever when the
        // file was truncated or the page cache is stale.
        if (pages.length === 0)
          throw new SearchFailure('failed')
        let offset = this._pageStarts[page]
        for (const text of pages) {
          offset += text.length
          this._pageStarts.push(offset)
        }
        page += pages.length
        const final = page === this._pageCount
        const batch = await scanner.scan({
          setup, text: pages.join(''), final,
          origin: origin.page < page ? this._pageStarts[origin.page] + origin.offset : undefined
        })
        signal.throwIfAborted()
        setup = undefined
        this._count = batch.count
        this._checkpoints.push(...batch.checkpoints)
        this._first ??= batch.first
        if (!this._initial && batch.selected) {
          this._initial = batch.selected
          if (!select && selection && this._isSelection(batch.selected, selection)) this._active = batch.selected
        }
        this._scanning = !final
        this._showStatus()
        if (this._steps || this._jump?.phase === 'waiting') void this._navigate()
        else if (select && !this._active && !this._locating) {
          const hit = this._initial ?? (final ? this._first : undefined)
          if (hit) void this._select(hit.index, hit)
        }
      }
    } catch (error) {
      this._fail(error)
    } finally {
      scanner?.close()
    }
  }

  private _showStatus(): void {
    if (this._controller.signal.aborted) return
    const status = { index: this._active?.index ?? -1, count: this._count, scanning: this._scanning, error: this._error, jump: this._jump }
    const last = this._lastStatus
    if (last?.index === status.index && last.count === status.count && last.scanning === status.scanning &&
      last.error === status.error && last.jump === status.jump) return
    this._lastStatus = status
    this._publish(status)
  }

  private _fail(error: unknown): void {
    if (this._controller.signal.aborted) return
    this._error = error instanceof SearchFailure ? error.code : 'failed'
    this._scanning = false
    this.cancelJump()
    this._showStatus()
  }

  private _position(offset: number): BufferedTextPosition {
    const page = Math.min(this._pageCount - 1, lastAtOrBefore(this._pageStarts, offset, value => value))
    return { page, offset: offset - this._pageStarts[page] }
  }

  private _range(hit: DocumentSearchHit): BufferedTextRange {
    return { start: this._position(hit.start), end: this._position(hit.end) }
  }

  private _isSelection(hit: DocumentSearchHit, { start, end }: BufferedTextRange): boolean {
    return this._pageStarts[start.page] + start.offset === hit.start &&
      this._pageStarts[end.page] + end.offset === hit.end
  }

  private async _navigate(): Promise<void> {
    if (this._locating || this._error || this._controller.signal.aborted) return
    const jump = this._jump
    if (jump?.phase === 'waiting') {
      if (jump.index >= this._count) {
        if (!this._scanning) {
          this._jump = { index: jump.index, phase: 'outOfRange' }
          this._showStatus()
        }
        return
      }
      const controller = new AbortController()
      this._jumpController = controller
      this._jump = { index: jump.index, phase: 'locating' }
      this._showStatus()
      await this._select(jump.index, this._knownHit(jump.index), controller)
      return
    }

    const steps = this._steps
    if (!steps || !this._count) return
    let index: number
    if (this._active) {
      index = this._active.index + steps
    } else {
      if (this._scanning && !this._initial) return
      index = (this._initial?.index ?? 0) + (steps > 0 ? steps - 1 : steps)
    }
    if (index < 0 || index >= this._count) {
      if (this._scanning) return
      index = ((index % this._count) + this._count) % this._count
    }
    this._steps = 0
    await this._select(index, this._knownHit(index))
  }

  private _knownHit(index: number): DocumentSearchHit | undefined {
    if (this._active?.index === index) return this._active
    if (this._first?.index === index) return this._first
    if (this._initial?.index === index) return this._initial
    return undefined
  }

  private async _select(index: number, known?: DocumentSearchHit, jumpController?: AbortController): Promise<void> {
    this._locating = true
    const session = this._controller.signal
    const signal = jumpController ? AbortSignal.any([session, jumpController.signal]) : session
    try {
      const hit = known ?? await this._locate(index, signal)
      signal.throwIfAborted()
      const revealed = await this._reveal(this._range(hit), hit.groups?.[0], signal)
      if (revealed && !signal.aborted) {
        this._active = hit
      }
    } catch (error) {
      if (!signal.aborted) this._fail(error)
    } finally {
      if (jumpController && this._jumpController === jumpController) {
        this._jumpController = undefined
        this._jump = undefined
      }
      this._locating = false
      this._showStatus()
      if (this._steps || this._jump?.phase === 'waiting') void this._navigate()
    }
  }

  private async _locate(index: number, signal: AbortSignal): Promise<DocumentSearchHit> {
    const checkpoint = this._checkpoints[lastAtOrBefore(this._checkpoints, index, item => item.index)]
    const context = this._position(checkpoint.context)
    const scanner = createScanner(signal)
    let setup: DocumentSearchRequest['setup'] = { options: this.options, checkpoint, target: index }
    try {
      for (let page = context.page; page < this._pageCount;) {
        signal.throwIfAborted()
        const pages = await this._read(page)
        if (pages.length === 0)
          throw new SearchFailure('failed')
        const text = pages.join('').slice(page === context.page ? context.offset : 0)
        page += pages.length
        const batch = await scanner.scan({ setup, text, final: page === this._pageCount })
        if (batch.selected) return batch.selected
        setup = undefined
      }
      throw new SearchFailure('failed')
    } finally {
      scanner.close()
    }
  }
}
