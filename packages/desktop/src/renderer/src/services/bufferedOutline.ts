import type { ILexOption } from '@muyajs/core/utils/marked/types'
import type { BufferedOutlinePage, BufferedOutlineRequest, BufferedOutlineResponse, BufferedOutlineUpdate } from './bufferedOutline.worker'
import BufferedOutlineWorker from './bufferedOutline.worker?worker'

export class BufferedOutlineReader {
  private readonly _worker = new BufferedOutlineWorker()
  private _nextId = 0

  async scan(
    count: number, page: number, changedThrough: number | undefined, projection: number | undefined,
    options: ILexOption, signal: AbortSignal,
    read: (page: number) => Promise<BufferedOutlinePage[]>,
    publish: (update: BufferedOutlineUpdate) => void
  ): Promise<void> {
    const resume = await this._request({ type: 'rewind', page, pageCount: count, changedThrough, projection, options }, signal)
    if (resume.type !== 'rewind') throw new Error('Could not resume the outline scan')
    signal.throwIfAborted()
    publish({ start: resume.start, items: [], scannedPages: resume.page })
    for (let index = resume.page; index < count;) {
      const pages = await read(index)
      signal.throwIfAborted()
      const result = await this._request({ type: 'scan', pages, final: index + pages.length === count }, signal)
      if (result.type !== 'scan') throw new Error('Could not scan Markdown headings')
      signal.throwIfAborted()
      index = result.scannedPages
      publish(result)
    }
  }

  private async _request(request: BufferedOutlineRequest, signal: AbortSignal): Promise<BufferedOutlineResponse> {
    signal.throwIfAborted()
    const id = ++this._nextId
    let cancel: () => void = () => {}
    try {
      return await new Promise<BufferedOutlineResponse>((resolve, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
        this._worker.onerror = event => reject(new Error(event.message))
        this._worker.onmessage = ({ data }: MessageEvent<BufferedOutlineResponse & { id: number }>) => {
          if (data.id === id) resolve(data)
        }
        this._worker.postMessage({ ...request, id })
      })
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  close(): void {
    this._worker.terminate()
  }
}
