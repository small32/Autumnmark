import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import printer from '@/services/printService'

// PDF / print render into an `<article class="print-container">` appended to
// `document.body` (a sibling of `.editor-wrapper`), and `innerHTML = html`
// discards the outer `<html dir="rtl">` shell produced by the exporter. Without
// propagating the direction onto the container itself, RTL documents print LTR
// (#4833). These specs pin that the container carries the direction.
describe('MarkdownPrint — text direction on the print container', () => {
  beforeEach(() => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { load: vi.fn().mockResolvedValue([]), ready: Promise.resolve() }
    })
  })
  afterEach(() => {
    document.body.querySelectorAll('article.print-container').forEach((n) => n.remove())
  })

  const article = '<article class="markdown-body"><p>سلام</p></article>'

  it('sets dir="rtl" on the print container for an RTL export', async() => {
    await printer.renderAndPrint(article, 'rtl', async() => {
      const container = document.body.querySelector('article.print-container')
      expect(container?.getAttribute('dir')).toBe('rtl')
    })
  })

  it('sets dir="auto" on the print container for an auto export', async() => {
    await printer.renderAndPrint(article, 'auto', async() => {
      const container = document.body.querySelector('article.print-container')
      expect(container?.getAttribute('dir')).toBe('auto')
    })
  })

  it('leaves the container without a dir attribute for LTR (unchanged default)', async() => {
    await printer.renderAndPrint(article, 'ltr', async() => {
      const container = document.body.querySelector('article.print-container')
      expect(container?.hasAttribute('dir')).toBe(false)
    })
  })

  it('leaves the container without a dir attribute when no direction is passed', async() => {
    await printer.renderAndPrint(article, undefined, async() => {
      const container = document.body.querySelector('article.print-container')
      expect(container?.hasAttribute('dir')).toBe(false)
    })
  })

  it('waits for notation fonts before allowing PDF export', async() => {
    let finishLoading!: () => void
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve
    })
    vi.mocked(document.fonts.load).mockImplementation(() => loading.then(() => []))
    const print = vi.fn().mockResolvedValue(undefined)
    const rendering = printer.renderAndPrint(article, undefined, print)
    await Promise.resolve()
    expect(print).not.toHaveBeenCalled()
    expect(document.fonts.load).toHaveBeenCalledWith('16px "Noto Music"', '𝅗𝅥𝅘𝅥𝅯')
    expect(document.fonts.load).toHaveBeenCalledWith('16px "Noto Sans Math"', '⏜⏝')
    finishLoading()
    await rendering
    expect(print).toHaveBeenCalledOnce()
  })

  it('keeps both document contents isolated while a print is pending', async() => {
    let signalFirstStarted!: () => void
    const firstStarted = new Promise<void>(resolve => { signalFirstStarted = resolve })
    let signalFinishFirst!: () => void
    const finishFirst = new Promise<void>(resolve => { signalFinishFirst = resolve })
    const first = printer.renderAndPrint('<p>First document</p>', 'ltr', async() => {
      signalFirstStarted()
      await finishFirst
      expect(document.querySelector('.print-container')?.textContent).toBe('First document')
    })
    await firstStarted

    const printSecond = vi.fn(async() => {
      expect(document.querySelectorAll('.print-container')).toHaveLength(1)
      expect(document.querySelector('.print-container')?.textContent).toBe('Second document')
    })
    const second = printer.renderAndPrint('<p>Second document</p>', 'rtl', printSecond)

    try {
      await Promise.resolve()
      expect(printSecond).not.toHaveBeenCalled()
      expect(document.querySelector('.print-container')?.textContent).toBe('First document')
    } finally {
      signalFinishFirst()
    }
    await Promise.all([first, second])
    expect(printSecond).toHaveBeenCalledOnce()
    expect(document.querySelector('.print-container')).toBeNull()
  })

  it('cleans up after a print rejection and allows the next job to run', async() => {
    const printFailure = new Error('Print failed')
    const first = printer.renderAndPrint(article, undefined, vi.fn().mockRejectedValue(printFailure))
    const secondPrint = vi.fn().mockResolvedValue(undefined)
    const second = printer.renderAndPrint(article, undefined, secondPrint)

    await expect(first).rejects.toBe(printFailure)
    await second
    expect(secondPrint).toHaveBeenCalledOnce()
    expect(document.querySelector('.print-container')).toBeNull()
  })
})
