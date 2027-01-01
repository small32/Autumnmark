import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OutlineMessage } from '@/services/bufferedOutline.worker'
import { BufferedOutlineReader } from '@/services/bufferedOutline'
import { getMarkdownToStateOptions } from '@muyajs/core/state/markdownToState'

const workers = vi.hoisted(() => {
  class FakeWorker {
    onmessage!: (event: { data: Record<string, unknown> }) => void
    onerror!: (event: { message: string; preventDefault(): void }) => void
    postMessage = vi.fn<(message: OutlineMessage) => void>()
    terminate = vi.fn()
    constructor() {
      instances.push(this)
    }

    get last() {
      const message = this.postMessage.mock.calls.at(-1)?.[0]
      if (!message || message.type === 'close') throw new Error('No batch pending')
      return message
    }

    reply(data: Record<string, unknown>) {
      this.onmessage({ data: { id: this.last.id, ...data } })
    }
  }
  const instances: FakeWorker[] = []
  return { instances, FakeWorker }
})
vi.mock('@/services/bufferedOutline.worker?worker', () => ({ default: workers.FakeWorker }))

const readers: BufferedOutlineReader[] = []
function start(active = true, page = 0) {
  const reader = new BufferedOutlineReader()
  readers.push(reader)
  const controller = new AbortController()
  const read = vi.fn(async(index: number) => [{ text: 'Page ' + index }])
  const publish = vi.fn()
  const done = reader.scan(1, page, undefined, 5, getMarkdownToStateOptions({}), controller.signal,
    read, publish, () => active)
  return { reader, controller, read, publish, done }
}

afterEach(() => {
  for (const reader of readers.splice(0)) reader.close()
  workers.instances.length = 0
})

describe('shared outline worker', () => {
  it('skips cancelled requests, prioritizes the active pane and ignores a late reply', async() => {
    const first = start()
    const worker = workers.instances[0]
    const stale = worker.last.id
    const background = start(false)
    const cancelled = start()
    const foreground = start()
    cancelled.controller.abort()
    first.controller.abort()
    await expect(first.done).rejects.toHaveProperty('name', 'AbortError')
    await expect(cancelled.done).rejects.toHaveProperty('name', 'AbortError')
    worker.reply({ type: 'rewind', page: 1, start: 0 })
    worker.onmessage({ data: { id: stale, type: 'error' } })
    worker.reply({ type: 'rewind', page: 1, start: 2 })
    await foreground.done
    expect(foreground.publish).toHaveBeenCalledWith({ start: 2, items: [], scannedPages: 1 })
    expect(background.publish).not.toHaveBeenCalled()
    expect(worker.postMessage).toHaveBeenCalledTimes(3)
    worker.reply({ type: 'rewind', page: 1, start: 8 })
    await background.done
    expect(workers.instances).toHaveLength(1)
    const session = worker.last.session
    background.reader.close()
    background.reader.close()
    expect(worker.postMessage).toHaveBeenLastCalledWith({ session, type: 'close' })
    expect(worker.terminate).not.toHaveBeenCalled()
    first.reader.close()
    cancelled.reader.close()
    foreground.reader.close()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('restarts from page zero on worker loss and ignores errors from the old worker', async() => {
    const scan = start(true, 1)
    const broken = workers.instances[0]
    broken.onerror({ message: 'worker lost', preventDefault: vi.fn() })
    await vi.waitFor(() => expect(workers.instances).toHaveLength(2))
    expect(broken.terminate).toHaveBeenCalledOnce()
    const retry = workers.instances[1]
    expect(retry.last).toMatchObject({ type: 'rewind', page: 0, projection: undefined })
    broken.onerror({ message: 'late', preventDefault: vi.fn() })
    retry.reply({ type: 'rewind', page: 0, start: 0 })
    await vi.waitFor(() => expect(retry.last.type).toBe('scan'))
    expect(scan.read).toHaveBeenCalledWith(0)
    retry.reply({ type: 'scan', start: 0, items: [], scannedPages: 1 })
    await scan.done
    expect(retry.terminate).not.toHaveBeenCalled()
  })
})
