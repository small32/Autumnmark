import type { ILexOption } from '@muyajs/core/utils/marked/types'
import type { BufferedOutlinePage, BufferedOutlineRequest, BufferedOutlineResponse, BufferedOutlineUpdate } from './bufferedOutline.worker'
import BufferedOutlineWorker from './bufferedOutline.worker?worker'

class OutlineWorkerLost extends Error {}

interface Job {
  session: number
  request: BufferedOutlineRequest
  active: () => boolean
  resolve: (result: BufferedOutlineResponse) => void
  reject: (reason: unknown) => void
}

// The reader owns the index across pane moves.
let worker: Worker | undefined
let nextId = 0
let running: number | undefined
const jobs = new Map<number, Job>()
const sessions = new Set<number>()

function resetWorker(error: OutlineWorkerLost): void {
  worker?.terminate()
  worker = undefined
  running = undefined
  sessions.clear()
  for (const job of jobs.values()) job.reject(error)
  jobs.clear()
}

function startWorker(): Worker {
  const created = new BufferedOutlineWorker()
  created.onmessage = ({ data }: MessageEvent<BufferedOutlineResponse & { id: number }>) => {
    if (worker !== created || running !== data.id) return
    running = undefined
    jobs.get(data.id)?.resolve(data)
    jobs.delete(data.id)
    dispatch()
  }
  created.onerror = event => {
    event.preventDefault()
    if (worker === created) resetWorker(new OutlineWorkerLost(event.message))
  }
  created.onmessageerror = () => {
    if (worker === created) resetWorker(new OutlineWorkerLost('Invalid outline response'))
  }
  return created
}

function dispatch(): void {
  if (!worker || running !== undefined || !jobs.size) return
  // Only post one batch ahead. A pane must yield to queued readers before requesting its next batch.
  const pending = [...jobs]
  const [id, job] = pending.find(([, entry]) => entry.active()) ?? pending[0]
  running = id
  try {
    worker.postMessage({ ...job.request, session: job.session, id })
  } catch (error) {
    running = undefined
    jobs.delete(id)
    job.reject(error)
    dispatch()
  }
}

export class BufferedOutlineReader {
  private readonly _session = ++nextId
  private _closed = false

  async scan(
    count: number, page: number, changedThrough: number | undefined, projection: number | undefined,
    options: ILexOption, signal: AbortSignal,
    read: (page: number) => Promise<BufferedOutlinePage[]>,
    publish: (update: BufferedOutlineUpdate) => void,
    active: () => boolean = () => true
  ): Promise<void> {
    const request = (data: BufferedOutlineRequest) => this._request(data, signal, active)
    for (let attempt = 0; ; attempt++) {
      try {
        const resume = await request({ type: 'rewind', page, pageCount: count, changedThrough, projection, options })
        if (resume.type !== 'rewind') throw new Error('Could not resume the outline scan')
        signal.throwIfAborted()
        publish({ start: resume.start, items: [], scannedPages: resume.page })
        for (let index = resume.page; index < count;) {
          const pages = await read(index)
          const result = await request({ type: 'scan', pages, final: index + pages.length === count })
          if (result.type !== 'scan') throw new Error('Could not scan Markdown headings')
          signal.throwIfAborted()
          index = result.scannedPages
          publish(result)
        }
        return
      } catch (error) {
        if (!(error instanceof OutlineWorkerLost) || attempt || signal.aborted || this._closed) throw error
        // A fresh scanner has no matching checkpoints or previous projection.
        page = 0
        projection = undefined
      }
    }
  }

  private async _request(request: BufferedOutlineRequest, signal: AbortSignal, active: () => boolean): Promise<BufferedOutlineResponse> {
    signal.throwIfAborted()
    if (this._closed) throw new Error('Outline reader closed')
    if (request.type === 'rewind') {
      worker ??= startWorker()
      sessions.add(this._session)
    } else if (!sessions.has(this._session)) {
      throw new OutlineWorkerLost('Outline index lost during page read')
    }
    const id = ++nextId
    const abort = () => {
      jobs.get(id)?.reject(signal.reason)
      jobs.delete(id)
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await new Promise<BufferedOutlineResponse>((resolve, reject) => {
        jobs.set(id, { session: this._session, request, active, resolve, reject })
        dispatch()
      })
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  close(): void {
    this._closed = true
    if (!sessions.has(this._session)) return
    sessions.delete(this._session)
    for (const [id, job] of jobs) {
      if (job.session === this._session) {
        job.reject(new Error('Outline reader closed'))
        jobs.delete(id)
      }
    }
    if (sessions.size) worker?.postMessage({ type: 'close', session: this._session })
    else resetWorker(new OutlineWorkerLost('Last outline reader closed'))
  }
}
