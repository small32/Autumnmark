import { describe, expect, it, vi } from 'vitest'
import { BufferedDocumentSearch, type DocumentSearchStatus } from '../../../src/renderer/src/services/documentSearch'
import { DocumentSearchScanner, type DocumentSearchBatch, type DocumentSearchOptions, type DocumentSearchRequest } from '../../../src/shared/documentSearch'
import type { BufferedTextRange } from '../../../src/shared/largeFile'

vi.mock('../../../src/renderer/src/services/documentSearch.worker?worker', async() => {
  const { DocumentSearchScanner } = await import('../../../src/shared/documentSearch')
  return {
    default: class {
      private scanner?: InstanceType<typeof DocumentSearchScanner>
      onmessage?: (message: { data: DocumentSearchBatch }) => void

      postMessage({ setup, text, final, origin }: DocumentSearchRequest): void {
        if (setup) this.scanner = new DocumentSearchScanner(setup.options, setup.checkpoint, setup.target)
        const data = this.scanner?.scan(text, final, origin)
        if (data) queueMicrotask(() => this.onmessage?.({ data }))
      }

      terminate(): void {}
    }
  }
})

const origin = { index: 0, start: 0, context: 0 }

describe('buffered document search', () => {
  it('counts non-overlapping literal matches across any number of pages', () => {
    const query = 'ab'.repeat(150)
    const scanner = new DocumentSearchScanner({ query, caseSensitive: true, wholeWord: false, regexp: false }, origin)
    expect(scanner.scan('prefix ' + query.slice(0, 10), false).count).toBe(0)
    expect(scanner.scan(query.slice(10, 280), false).count).toBe(0)
    const batch = scanner.scan(query.slice(280) + query + 'ab', true, 8)
    expect(batch.count).toBe(2)
    expect(batch.first).toMatchObject({ index: 0, start: 7, end: 307 })
    expect(batch.selected).toMatchObject({ index: 1, start: 307, end: 607 })
  })

  it('preserves both word boundaries across pages and while replaying a match', () => {
    const options: DocumentSearchOptions = { query: 'n.e', caseSensitive: false, wholeWord: true, regexp: false }
    const scanner = new DocumentSearchScanner(options, origin)
    expect(scanner.scan('xn.', false).count).toBe(0)
    expect(scanner.scan('e N.', false).count).toBe(0)
    expect(scanner.scan('E1 n.e', false).count).toBe(0)
    const batch = scanner.scan(' n.E!', true, 13)
    expect(batch.count).toBe(2)
    expect(batch.first).toMatchObject({ index: 0, start: 10, end: 13 })
    expect(batch.selected).toMatchObject({ index: 1, start: 14, end: 17 })

    const checkpoint = batch.checkpoints[0]
    const replay = new DocumentSearchScanner(options, checkpoint, 1)
    expect(replay.scan('xn.e N.E1 n.e n.E!'.slice(checkpoint.context), true).selected).toEqual(batch.selected)
  })

  it('keeps regex line context and captures when a line crosses pages', () => {
    const options: DocumentSearchOptions = {
      query: '(?<=^ref: )id-(\\d+)$', caseSensitive: true, wholeWord: false, regexp: true
    }
    const scanner = new DocumentSearchScanner(options, origin)
    expect(scanner.scan('ref: id-12', false).count).toBe(0)
    expect(scanner.scan('34\nignore ref: id-3\nref: id-', false).count).toBe(1)
    const batch = scanner.scan('56', true, 20)
    expect(batch.count).toBe(2)
    expect(batch.selected).toMatchObject({ index: 1, groups: ['id-56', '56'] })
    const checkpoint = batch.checkpoints[0]
    const replay = new DocumentSearchScanner(options, checkpoint, 1)
    expect(replay.scan('ref: id-56', true).selected).toEqual(batch.selected)
  })

  it('creates checkpoints within a dense batch and can resume at their ordinals', () => {
    const options: DocumentSearchOptions = { query: 'aa', caseSensitive: true, wholeWord: false, regexp: false }
    const text = 'a'.repeat(20001)
    const scanner = new DocumentSearchScanner(options, origin)
    const batch = scanner.scan(text, true)
    expect(batch.count).toBe(10000)
    const checkpoint = batch.checkpoints.at(-1)
    expect(checkpoint).toEqual({ index: 8192, start: 16384, context: 16382 })
    if (!checkpoint) throw new Error('Missing checkpoint')
    const replay = new DocumentSearchScanner(options, checkpoint, 9999)
    expect(replay.scan(text.slice(checkpoint.context), true).selected).toMatchObject({ index: 9999, start: 19998, end: 20000 })
  })
})

function searchAcrossTwoBatches(
  reveal = vi.fn<(range: BufferedTextRange, match: string | undefined, signal: AbortSignal) => Promise<boolean>>().mockResolvedValue(true)
) {
  let releaseTail!: (pages: string[]) => void
  const tail = new Promise<string[]>(resolve => { releaseTail = resolve })
  const states: DocumentSearchStatus[] = []
  const search = new BufferedDocumentSearch(
    { query: 'needle', caseSensitive: true, wholeWord: false, regexp: false }, 2,
    async page => page === 0 ? ['needle\n'] : tail,
    status => states.push(status), reveal
  )
  const status = () => states.at(-1)
  const scanning = search.scan({ page: 0, offset: 0 }, false)
  return { search, scanning, releaseTail, status, reveal }
}

describe('buffered search jumps', () => {
  it('waits for the requested ordinal and locates it in a later page', async() => {
    const { search, scanning, releaseTail, status, reveal } = searchAcrossTwoBatches()
    await vi.waitFor(() => expect(status()).toMatchObject({ count: 1, scanning: true }))
    search.jumpTo(2)
    expect(status()?.jump).toEqual({ index: 2, phase: 'waiting' })
    releaseTail(['needle\nlast needle\n'])
    await scanning
    await vi.waitFor(() => expect(status()).toMatchObject({ index: 2, count: 3, scanning: false, jump: undefined }))
    expect(reveal).toHaveBeenCalledWith({ start: { page: 1, offset: 12 }, end: { page: 1, offset: 18 } }, undefined, expect.any(AbortSignal))
  })

  it('reports an out-of-range ordinal once the final count is known', async() => {
    const { search, scanning, releaseTail, status, reveal } = searchAcrossTwoBatches()
    search.jumpTo(5)
    expect(status()?.jump?.phase).toBe('waiting')
    releaseTail(['needle\n'])
    await scanning
    expect(status()).toMatchObject({ index: -1, count: 2, jump: { index: 5, phase: 'outOfRange' } })
    expect(reveal).not.toHaveBeenCalled()
  })

  it('cancels an in-flight reveal while the document scan continues', async() => {
    let finishReveal!: (revealed: boolean) => void
    const revealing = new Promise<boolean>(resolve => { finishReveal = resolve })
    const reveal = vi.fn<(range: BufferedTextRange, match: string | undefined, signal: AbortSignal) => Promise<boolean>>()
      .mockReturnValue(revealing)
    const { search, scanning, releaseTail, status } = searchAcrossTwoBatches(reveal)
    await vi.waitFor(() => expect(status()).toMatchObject({ count: 1, scanning: true }))
    search.jumpTo(0)
    const signal = reveal.mock.calls[0]?.[2]
    expect(signal?.aborted).toBe(false)
    search.cancelJump()
    expect(signal?.aborted).toBe(true)
    finishReveal(true)
    releaseTail(['needle\n'])
    await scanning
    expect(status()).toMatchObject({ index: -1, count: 2, scanning: false, jump: undefined })
  })
})
