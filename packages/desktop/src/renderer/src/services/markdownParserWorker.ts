import type { IMarkdownToStateOptions, IParsedMarkdown } from '@muyajs/core/state/markdownToState'
import type { MarkdownParseReply, MarkdownParseRequest } from './markdownParser.worker'
import { projectMarkdownMedia } from '@muyajs/core/state/mediaProjection'
import { measureMarkdownWorkerParse } from './tabSwitchPerf'

type ParsedMarkdown = IParsedMarkdown & Pick<MarkdownParseReply, 'offsets' | 'outline'>

interface ParseJob {
  request: MarkdownParseRequest
  optionsKey: string
  promise: Promise<ParsedMarkdown | null>
  resolve: (result: ParsedMarkdown | null) => void
}

// Only idle workers are shared so a slow speculative parse cannot block a foreground request.
const idleParsers = new Set<MarkdownParserWorker>()
const MAX_IDLE_PARSERS = 2
const IDLE_MS = 60_000
const HANDOFF_MS = 2_000
let nextRequestId = 0

const warmClients = new Set<() => boolean>()

/** Check demand only at expiry, without observing the document text on every edit. */
export function keepMarkdownParserWarmWhile(needed: () => boolean): () => void {
  warmClients.add(needed)
  return () => { warmClients.delete(needed) }
}

export class MarkdownParserWorker {
  private _worker: Worker | null = null
  private _unavailable = false
  private _idleTimer?: ReturnType<typeof setTimeout>
  private _handoffTimer?: ReturnType<typeof setTimeout>
  private _startedAt = 0
  private _running: ParseJob | null = null
  private _queued: ParseJob | null = null
  private _completed: ParseJob | null = null

  start(): boolean {
    if (this._worker) return true
    if (this._unavailable || typeof Worker === 'undefined') return false
    try {
      const idle = idleParsers.values().next().value
      const reused = idle?._release()
      const worker = reused ?? new Worker(new URL('./markdownParser.worker.ts', import.meta.url))
      this._worker = worker
      worker.onmessage = ({ data }: MessageEvent<MarkdownParseReply>) => this._complete(data)
      worker.onerror = event => {
        event.preventDefault()
        if (this._worker === worker) this.dispose()
      }
      worker.onmessageerror = () => {
        if (this._worker === worker) this.dispose()
      }
      this._park()
      return true
    } catch {
      this.dispose()
      return false
    }
  }

  parse(markdown: string, options: IMarkdownToStateOptions, projection?: MarkdownParseRequest['projection']): Promise<ParsedMarkdown | null> {
    const media = projection === 'preview' ? projectMarkdownMedia(markdown.replace(/\r\n?/g, '\n')) : undefined
    if (!media) return this._parse(markdown, options, projection)
    return this._parse(media.markdown, options, projection).then(result =>
      result?.offsets ? { ...result, markdown, ...media.restore(result.state, result.offsets) } : null)
  }

  private _parse(markdown: string, options: IMarkdownToStateOptions, projection?: MarkdownParseRequest['projection']): Promise<ParsedMarkdown | null> {
    const optionsKey = JSON.stringify(options)
    const existing = [this._running, this._queued, this._completed]
      .find(job => job?.request.markdown === markdown && job.optionsKey === optionsKey && job.request.projection === projection)
    if (existing) return existing.promise
    const ready = this.start()
    if (!ready) return Promise.resolve(null)

    let resolve!: ParseJob['resolve']
    const promise = new Promise<ParsedMarkdown | null>(settle => { resolve = settle })
    const job = { request: { id: ++nextRequestId, markdown, options, ...(projection ? { projection } : {}) }, optionsKey, promise, resolve }
    if (this._running) {
      // Parsing a document runs to completion on the worker. Keep only the latest request waiting behind it.
      this._queued?.resolve(null)
      this._queued = job
    } else {
      this._send(job)
    }
    return promise
  }

  private _send(job: ParseJob): void {
    const worker = this._worker
    if (!worker) {
      job.resolve(null)
      return
    }
    idleParsers.delete(this)
    clearTimeout(this._idleTimer)
    this._running = job
    this._startedAt = performance.now()
    try {
      worker.postMessage(job.request)
    } catch {
      this.dispose()
    }
  }

  private _complete(reply: MarkdownParseReply): void {
    const job = this._running
    if (!job || reply.id !== job.request.id) return
    this._running = null
    if (reply.state || reply.outline) {
      const { markdown, options } = job.request
      this._completed = job
      clearTimeout(this._handoffTimer)
      this._handoffTimer = setTimeout(() => { this._completed = null }, HANDOFF_MS)
      measureMarkdownWorkerParse(this._startedAt)
      job.resolve({ markdown, options, state: reply.state ?? [], offsets: reply.offsets, outline: reply.outline })
    } else {
      job.resolve(null)
    }
    const next = this._queued
    this._queued = null
    if (next) this._send(next)
    else this._park()
  }

  private _release(): Worker | null {
    clearTimeout(this._idleTimer)
    idleParsers.delete(this)
    const worker = this._worker
    this._worker = null
    return worker
  }

  private _park(): void {
    clearTimeout(this._idleTimer)
    idleParsers.delete(this)
    if (idleParsers.size >= MAX_IDLE_PARSERS) {
      const oldest = idleParsers.values().next().value
      oldest?._release()?.terminate()
    }
    idleParsers.add(this)
    this._idleTimer = setTimeout(() => {
      // The first switch after a reading pause would otherwise wait for the worker to load its grammar.
      if (idleParsers.size === 1 && [...warmClients].some(needed => needed())) this._park()
      else this._release()?.terminate()
    }, IDLE_MS)
  }

  dispose(): void {
    this._unavailable = true
    clearTimeout(this._handoffTimer)
    this._release()?.terminate()
    this._running?.resolve(null)
    this._queued?.resolve(null)
    this._running = this._queued = this._completed = null
  }
}
