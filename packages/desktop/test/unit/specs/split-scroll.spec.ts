import { expect, it, vi } from 'vitest'
import { synchronizeSplitScroll } from '@/components/editorWithTabs/splitScroll'

it('aligns a source click when the mounted source view has no click subscription', () => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const source = document.createElement('div')
  const line = document.createElement('div')
  line.className = 'CodeMirror-lines'
  source.append(line)
  const preview = document.createElement('div')
  const root = document.createElement('div')
  const block = document.createElement('h2')
  root.append(block)
  preview.append(root)
  Object.defineProperty(source, 'clientHeight', { value: 300 })
  Object.defineProperty(preview, 'clientHeight', { value: 300 })
  vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -preview.scrollTop, 300, 1200))
  vi.spyOn(block, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 600 - preview.scrollTop, 300, 24))

  try {
    const sync = synchronizeSplitScroll({
      container: source,
      virtual: false,
      editor: {
        getWrapperElement: () => source,
        getScrollInfo: vi.fn(),
        heightAtLine: vi.fn(),
        posFromIndex: () => ({ line: 0, ch: 0 }),
        scrollTo: vi.fn(),
        getCursor: () => ({ line: 0, ch: 0 }),
        indexFromPos: () => 0,
        cursorCoords: () => ({ left: 0, right: 1, top: 90, bottom: 110 }),
        hasFocus: () => true,
        on: vi.fn(),
        off: vi.fn()
      }
    }, preview, () => true)
    sync.setBlocks(root, [0])
    vi.advanceTimersToNextFrame()
    expect(preview.scrollTop).toBe(0)
    line.click()
    vi.advanceTimersToNextFrame()
    expect(preview.scrollTop).toBe(510)

    sync.dispose()
    preview.scrollTop = 0
    line.click()
    vi.advanceTimersToNextFrame()
    expect(preview.scrollTop).toBe(0)
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
