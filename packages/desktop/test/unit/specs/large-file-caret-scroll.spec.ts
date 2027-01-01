import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Muya } from '@muyajs/core'
import type { LargeFilePage } from '@shared/largeFile'
import { MarkdownContextIndex } from '@shared/markdownContextIndex'
import type { IFileState } from '@shared/types/files'
import { BlockMeasurements, LargeFileViewport } from '@/components/editorWithTabs/largeFileViewport'

vi.mock('@/services/markdownParserWorker', () => ({
  MarkdownParserWorker: class {
    parse() { return Promise.resolve(null) }
    dispose() {}
  }
}))

function file(id: string, largeFilePage = 0): IFileState {
  return {
    id, pathname: `/tmp/${id}.md`, filename: `${id}.md`, markdown: '', isSaved: true, readOnly: false, isPreview: false,
    lineEnding: 'lf', adjustLineEndingOnSave: false, trimTrailingNewline: 2, encoding: { encoding: 'utf8', isBom: false },
    wordCount: { word: 0, paragraph: 0, character: 0, all: 0 }, cursor: null, muyaIndexCursor: null,
    history: { stack: [], index: -1 }, scrollTop: 0, notifications: [], searchMatches: { index: -1, matches: [], value: '' },
    largeFileVersion: 'v1', largeFileEdits: '', largeFilePage
  }
}

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
  vi.unstubAllGlobals()
})

function harness(chunks: string[], compactMode = false) {
  const context = new MarkdownContextIndex()
  const sizeBytes = chunks.join('').length
  let start = 0
  const pages: LargeFilePage[] = chunks.map((text, index) => {
    context.addPage(text, index === chunks.length - 1, index)
    const startByte = start
    start += text.length
    return { index, count: chunks.length, sizeBytes, startByte, endByte: start, text, version: 'v1' }
  })
  const invoke = vi.fn(async(channel: string, _id: string, arg: number | string, first: number, last: number, labels: string[]) => {
    if (channel === 'mt::large-file::window') return pages.slice(Math.max(0, Number(arg) - 1), Number(arg) + 2)
    if (channel === 'mt::large-file::pages') return pages.slice(Number(arg), Number(arg) + first)
    if (channel === 'mt::large-file::context') return context.context(first, last, labels)
    if (channel === 'mt::large-file::cancel-context') return
    throw new Error(`Unexpected IPC ${channel}`)
  })
  vi.stubGlobal('electron', { ipcRenderer: { invoke } })
  const container = document.createElement('div')
  const root = document.createElement('div')
  root.className = 'mu-container'
  container.append(root)
  document.body.append(container)
  let height = 0
  Object.defineProperties(container, {
    clientHeight: { value: 600 }, clientWidth: { value: 900 }, scrollHeight: { get: () => Math.max(600, height) }
  })
  container.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600)
  let rendered = ''
  const expand = vi.fn()
  const editor = {
    domNode: container, options: { fontSize: 16, compactMode, compactCodeMaxLines: 12 },
    flush: vi.fn(), getMarkdown: () => rendered, getCursorOffset: () => null, hasFocus: () => false,
    editor: {
      compactBlocks: { expandedPaths: () => [], restoreExpandedPaths: vi.fn(), expand },
      inlineEngine: { setViewportReferenceDefinitions: vi.fn(), referenceContextRevision: 0 },
      selection: { getTextSelection: () => null }, clipboard: { captureText: () => null }
    }
  } as unknown as Muya
  const error = vi.fn()
  const viewport = new LargeFileViewport({
    editor: () => editor,
    isActivePane: () => true,
    show(_file, markdown, state) {
      rendered = markdown
      height = 0
      root.replaceChildren(...state.map(block => {
        const el = document.createElement(block.name === 'code-block' ? 'pre' : 'p')
        const top = height
        const rows = block.name === 'code-block' ? 240 : 120
        height += rows
        el.getBoundingClientRect = () => new DOMRect(0, top - container.scrollTop, 800, rows)
        el.getClientRects = () => [el.getBoundingClientRect()] as unknown as DOMRectList
        if (block.name === 'code-block') {
          el.className = 'mu-code-block'
          const code = document.createElement('code')
          code.className = compactMode ? 'mu-code mu-compact-limited' : 'mu-code'
          const content = document.createElement('span')
          content.className = 'mu-codeblock-content'
          content.textContent = block.text
          content.getBoundingClientRect = el.getBoundingClientRect
          Object.defineProperties(code, {
            clientHeight: { value: 220 }, scrollHeight: { value: Math.max(220, block.text.split('\n').length * 20) }
          })
          code.append(content)
          el.append(code)
        }
        return el
      }))
    },
    sourceMode: () => false, splitMode: () => false, rememberScrollPosition: () => false,
    showSource: vi.fn(), updateSourceSyntax: vi.fn(), selectSource: vi.fn(), stopSourceEndFollow: vi.fn(),
    sourceScroller: () => undefined, sourcePointer: () => undefined, sourceAnchorForVisibleOffset: () => undefined,
    updateSource: vi.fn(), progress: vi.fn(), seeking: vi.fn(), replacing: vi.fn(), searching: vi.fn(), outline: vi.fn(),
    activeHeading: vi.fn(), customAnchor: vi.fn(), searchRevealed: vi.fn(), publish: vi.fn(), update: vi.fn(),
    touchMemory: vi.fn(), updateMemory: vi.fn(), remember: vi.fn(), error, showClipboardLimit: vi.fn(),
    showPasteLimit: vi.fn(), replaceBlockLimit: () => 'limit', editLimit: () => 'limit'
  })
  cleanups.push(() => {
    viewport.dispose()
    container.remove()
    expect(error.mock.calls).toEqual([])
  })
  const goTo = vi.spyOn(viewport, 'goTo')
  const open = async(tab: IFileState) => {
    goTo.mockClear()
    viewport.open(tab)
    await expect(goTo.mock.results[0].value).resolves.toBe(true)
  }
  return { container, viewport, open, invoke, expand, goTo, markdown: () => rendered }
}

describe('LargeFileViewport compact fences', () => {
  it('crosses a collapsed multi-page fence in a single step in either direction', async() => {
    const chunk = 'LONG_CONFIG_ENTRY = value_for_multipage_test\n'.repeat(1489)
    const { container, viewport, open, markdown, expand } = harness([
      '# Before\n\n```text\n' + chunk, chunk, chunk, chunk + '```\n\n## After\n\nDone.\n'
    ], true)
    await open(file('multi-page'))
    expect(markdown()).toContain('# Before')
    expect(markdown()).not.toContain('## After')
    container.scrollTop = container.scrollHeight - container.clientHeight
    viewport.onScroll(1)
    await vi.waitFor(() => expect(viewport['_loading']).toBe(false))
    expect(viewport['_center']).toBe(3)
    expect(markdown().slice(-100)).toContain('## After')
    container.scrollTop = 0
    viewport.onScroll(-1)
    await vi.waitFor(() => expect(markdown()).toContain('# Before'))
    expect(expand).not.toHaveBeenCalled()
  })

  it('keeps the following paragraphs while scrolling back before the upper edge', async() => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}.`).join('\n\n')
    const { container, viewport, open, markdown, expand, goTo } = harness([
      `# Before\n\n${paragraphs}\n\n~~~sql\n${'SELECT 1;\n'.repeat(3000)}~~~\n\n# After\n\n${paragraphs}\n`
    ], true)
    await open(file('before-edge'))
    container.scrollTop = container.scrollHeight - container.clientHeight
    viewport.onScroll(1)
    await vi.waitFor(() => expect(markdown()).toContain('# After'))
    goTo.mockClear()
    container.scrollTop = 80
    viewport.onScroll(-1)
    expect(goTo).not.toHaveBeenCalled()
    expect(markdown()).toContain('# After')
    expect(expand).not.toHaveBeenCalled()
  })
})

describe('LargeFileViewport disk window budget', () => {
  it('bounds the recent set and evicts oversized extras before the latest pair', async() => {
    const { viewport, open } = harness(['Paragraph.\n'])
    const tabs = Array.from({ length: 10 }, (_, i) => file('cache-' + i))
    for (const tab of tabs) await open(tab)
    expect(tabs.filter(tab => viewport.isTabReady(tab))).toEqual(tabs.slice(-8))
    await open(tabs[2])
    await open(file('new'))
    expect(viewport.isTabReady(tabs[2])).toBe(true)
    expect(viewport.isTabReady(tabs[3])).toBe(false)
    const largeDraft = JSON.stringify({ pages: [], snapshot: 'a'.repeat(300_000) })
    const large = { ...file('oversized'), largeFileEdits: largeDraft }
    await open(large)
    await open(tabs[2])
    expect(viewport.isTabReady(large)).toBe(true)
    await open(tabs[9])
    expect(viewport.isTabReady(large)).toBe(false)
  })

  it('reuses four three-page windows without rereading disk', async() => {
    const { viewport, invoke, open } = harness(Array<string>(6).fill('a'.repeat(64 * 1024 - 2) + '\n\n'))
    const tabs = Array.from({ length: 4 }, (_, i) => ({ ...file('long-' + i, 3), largeFileSizeBytes: 1024 ** 3 }))
    for (const tab of tabs) await open(tab)
    invoke.mockClear()
    for (const tab of tabs) {
      expect(viewport.isTabReady(tab)).toBe(true)
      await open(tab)
    }
    expect(invoke.mock.calls.filter(([name]) => name === 'mt::large-file::window')).toEqual([])
  })

  it('retains the window center when the first visible block is on the preceding page', async() => {
    const { viewport, invoke, open, container } = harness(Array<string>(6).fill('Paragraph content for the scrolling test.\n\n'.repeat(55)))
    const target = file('page-edge', 3)
    await open(target)
    const slice = viewport['_renderedRange']
    const capture = viewport['_captureAnchor']
    viewport['_captureAnchor'] = () => ({ page: 2, offset: 1800, inset: 12 })
    container.scrollTop = 85
    await open(file('other'))
    viewport['_captureAnchor'] = capture
    invoke.mockClear()
    expect(viewport.isTabReady(target)).toBe(true)
    expect(viewport.isTabReady({ ...target, largeFileVersion: 'changed' })).toBe(false)
    expect(viewport.isTabReady({ ...target, largeFileEdits: 'modified' })).toBe(false)
    await open(target)
    expect(viewport['_renderedRange']).toBe(slice)
    expect(container.scrollTop).toBe(85)
    expect(invoke.mock.calls.filter(([name]) => name === 'mt::large-file::window')).toEqual([])
  })
})

describe('LargeFileViewport activation interface', () => {
  it('bypasses the paint delay only for short, available memory documents on a cache miss', async() => {
    const { viewport, open } = harness(['# Page\n'])
    expect(viewport.canActivateImmediately(file('idle'))).toBe(false)
    const memory = {
      ...file('memory'), bufferedMemory: true, largeFileEdits: undefined, largeFileVersion: undefined, markdown: '# Page'
    }
    expect(viewport.canActivateImmediately(memory)).toBe(true)
    expect(viewport.canActivateImmediately({ ...memory, markdown: 'x'.repeat(40_000) })).toBe(false)
    expect(viewport.canActivateImmediately({ ...memory, bufferedViewportStatus: 'failed' })).toBe(false)
    expect(viewport.canActivateImmediately({ ...memory, bufferedHistoryRebasing: true })).toBe(false)
    expect(viewport.canActivateImmediately({ ...memory, modeChanging: true })).toBe(false)
    const ready = file('ready')
    await open(ready)
    expect(viewport.canActivateImmediately(ready)).toBe(true)
  })

  it('adopts hover preparation and cancels its in-flight context when the press signal aborts', async() => {
    const { viewport, invoke } = harness(Array.from({ length: 4 }, (_, index) =>
      `Page ${index}\n\n` + 'Paragraph.\n\n'.repeat(20)))
    const original = invoke.getMockImplementation()
    if (!original) throw new Error('Expected the IPC mock implementation')
    let finish!: (value: null) => void
    const context = new Promise<null>(resolve => { finish = resolve })
    invoke.mockImplementation((channel, ...args) => {
      if (channel === 'mt::large-file::context') return context as never
      return original(channel, ...args)
    })
    const target = file('hover')
    const hover = viewport.prewarmTab(target)
    const controller = new AbortController()
    const pending = viewport.prewarmTab(target, controller.signal)
    await Promise.resolve()
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['mt::large-file::window', 'mt::large-file::context'])
    controller.abort()
    expect(invoke).toHaveBeenCalledWith('mt::large-file::cancel-context', target.id, expect.any(Number))
    finish(null)
    await Promise.all([hover, pending])
    expect(viewport.isTabReady(target)).toBe(false)
  })

  it('ignores an already aborted prewarm signal', () => {
    const { viewport, invoke } = harness(['# Page\n'])
    const controller = new AbortController()
    controller.abort()
    expect(viewport.prewarmTab(file('aborted'), controller.signal)).toBeUndefined()
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('LargeFileViewport block measurements', () => {
  it('shares block bounds within one read phase and caches multi-rect bounds', () => {
    const single = document.createElement('div')
    const rect = new DOMRect(0, 40, 300, 40)
    const rectReads = vi.spyOn(single, 'getClientRects')
      .mockReturnValue(Object.assign([rect], { item: () => rect }) as unknown as DOMRectList)
    const measurements = new BlockMeasurements()
    expect(measurements.bounds(single)).toBe(rect)
    expect(measurements.rects(single)[0]).toBe(rect)
    expect(rectReads).toHaveBeenCalledTimes(1)
    new BlockMeasurements().bounds(single)
    expect(rectReads).toHaveBeenCalledTimes(2)

    const multi = document.createElement('div')
    const lines = [new DOMRect(0, 10, 300, 20), new DOMRect(0, 40, 300, 20)]
    const union = new DOMRect(0, 10, 300, 50)
    vi.spyOn(multi, 'getClientRects')
      .mockReturnValue(Object.assign(lines, { item: (index: number) => lines[index] }) as unknown as DOMRectList)
    const boundsRead = vi.spyOn(multi, 'getBoundingClientRect').mockReturnValue(union)
    expect(measurements.bounds(multi)).toBe(union)
    expect(measurements.bounds(multi)).toBe(union)
    expect(boundsRead).toHaveBeenCalledTimes(1)
  })

  it('reports shared measurements from a scroll read phase', async() => {
    const chunks = Array.from({ length: 4 }, (_, index) =>
      `Page ${index}\n\n` + 'Paragraph content for scrolling.\n\n'.repeat(40))
    const { viewport, open, container } = harness(chunks)
    await open(file('measured', 2))
    container.scrollTop = 20
    const onMeasured = vi.fn()
    viewport.onScroll(0, 0, onMeasured)
    expect(onMeasured).toHaveBeenCalledTimes(1)
    const [top, measurements] = onMeasured.mock.calls[0]
    expect(top).toBe(container.getBoundingClientRect().top)
    expect(measurements).toBeInstanceOf(BlockMeasurements)
  })
})
