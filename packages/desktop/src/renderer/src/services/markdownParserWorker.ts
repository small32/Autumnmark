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

export class MarkdownParserWorker {
  private _worker: Worker | null = null
  private _unavailable = false
  private _nextId = 0
  private _startedAt = 0
  private _running: ParseJob | null = null
  private _queued: ParseJob | null = null
  private _completed: ParseJob | null = null

  start(): boolean {
    if (this._worker) return true
    if (this._unavailable || typeof Worker === 'undefined') return false
    try {
      this._worker = new Worker(new URL('./markdownParser.worker.ts', import.meta.url))
      this._worker.onmessage = ({ data }: MessageEvent<MarkdownParseReply>) => this._complete(data)
      this._worker.onerror = (event) => {
        event.preventDefault()
        this.dispose()
      }
      this._worker.onmessageerror = () => this.dispose()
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
    const ready = this.start()
    if (!ready) return Promise.resolve(null)
    const optionsKey = JSON.stringify(options)
    const existing = [this._running, this._queued, this._completed]
      .find(job => job?.request.markdown === markdown && job.optionsKey === optionsKey && job.request.projection === projection)
    if (existing) return existing.promise

    let resolve!: ParseJob['resolve']
    const promise = new Promise<ParsedMarkdown | null>(settle => { resolve = settle })
    const job = { request: { id: ++this._nextId, markdown, options, ...(projection ? { projection } : {}) }, optionsKey, promise, resolve }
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
      measureMarkdownWorkerParse(this._startedAt)
      job.resolve({ markdown, options, state: reply.state ?? [], offsets: reply.offsets, outline: reply.outline })
    } else {
      job.resolve(null)
    }
    const next = this._queued
    this._queued = null
    if (next) this._send(next)
  }

  dispose(): void {
    this._unavailable = true
    this._worker?.terminate()
    this._worker = null
    this._running?.resolve(null)
    this._queued?.resolve(null)
    this._running = this._queued = this._completed = null
  }
}
