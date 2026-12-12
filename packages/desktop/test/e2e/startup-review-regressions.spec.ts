import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import type * as CodeMirror from '@/codeMirror'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApplicationState } from '../../src/shared/types/applicationState'
import { enterSourceMode, exitSourceMode, launchElectron, sendIpcToRenderer, showOutline } from './helpers'

let directory: string
let profile: string
const running = new Set<ElectronApplication>()

test.beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mt-review-regression-'))
  profile = join(directory, 'profile')
})
test.afterEach(async() => {
  for (const app of running) await app.close()
  running.clear()
  rmSync(directory, { recursive: true, force: true })
})

const readState = (): ApplicationState =>
  JSON.parse(readFileSync(join(profile, 'state', 'application-state.json'), 'utf8'))

const launch = async(markdown: string, preferences: Record<string, unknown> = {}) => {
  const pathname = join(directory, 'original.md')
  writeFileSync(pathname, markdown)
  const result = await launchElectron([pathname], {
    userDataDir: profile,
    preferences: { language: 'en', autoSave: false, ...preferences },
    suppressErrorDialog: true
  })
  running.add(result.app)
  return { ...result, pathname }
}

const restart = async(app: ElectronApplication) => {
  await app.close()
  running.delete(app)
  const result = await launchElectron([], { userDataDir: profile, suppressErrorDialog: true })
  running.add(result.app)
  return result
}

const quitAndReopen = async(app: ElectronApplication, paths: string[] = []) => {
  const closed = app.waitForEvent('close')
  await app.evaluate(({ app }) => app.quit())
  await closed
  running.delete(app)
  const result = await launchElectron(paths, { userDataDir: profile, suppressErrorDialog: true })
  running.add(result.app)
  return result
}

const firstVisibleBlock = (page: Page) => page.locator('.editor-component').evaluate(container => {
  const top = container.getBoundingClientRect().top
  const block = Array.from(container.querySelectorAll(':scope > .mu-container > *'))
    .find(block => block.getBoundingClientRect().bottom > top)
  if (!block) return { text: '', inset: 0 }
  return { text: block.textContent, inset: Math.round(block.getBoundingClientRect().top - top) }
})

const sourceScroll = (page: Page) => page.locator('.source-code .CodeMirror')

const sourceScrollTop = (page: Page) => sourceScroll(page).evaluate(el =>
  (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror.getScrollInfo().top
)

const sourceReadingPosition = (page: Page) => sourceScroll(page).evaluate(el => {
  const cm = (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
  const scroller = cm.getScrollerElement()
  const top = scroller.getBoundingClientRect().top + scroller.clientTop
  const line = cm.lineAtHeight(top, 'window')
  return { line: cm.getLine(line), inset: cm.heightAtLine(line, 'window') - top }
})

const setSourceScrollTop = async(page: Page, top: number) => {
  await expect.poll(() => sourceScroll(page).evaluate(el => {
    const { height, clientHeight } = (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror.getScrollInfo()
    return height - clientHeight
  })).toBeGreaterThan(top)
  await sourceScroll(page).evaluate((el, top) => {
    (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror.scrollTo(null, top)
  }, top)
  await expect.poll(() => sourceScrollTop(page)).toBe(top)
}

test('reopening a closed document after restart restores its scroll position across pages', async() => {
  const markdown = Array.from({ length: 8000 }, (_, i) => `Paragraph ${i} in the reading position test.`).join('\n\n')
  const { app, page, pathname } = await launch(markdown, { startUpAction: 'blank', openFilesInNewWindow: false })
  await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, '')
  await expect(page.locator('.tabs-container > li')).toHaveCount(2)
  const rail = page.locator('.large-file-scrollbar')
  await rail.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) * 0.65 })
  await expect.poll(async() => (await firstVisibleBlock(page)).text).toMatch(/Paragraph [4-6]\d{3} /)
  const expected = await firstVisibleBlock(page)
  await sendIpcToRenderer(app, 'mt::editor-close-tab')
  await expect.poll(() => readState().session.windows[0].documents.map(file => file.title)).not.toContain('original.md')

  const restored = await quitAndReopen(app)
  await restored.app.evaluate(({ app }, file) => {
    const argv = ['marktext', file]
    app.emit('second-instance', {}, argv, '/', { argv })
  }, pathname)
  await expect.poll(async() => (await firstVisibleBlock(restored.page)).text).toBe(expected.text)
  const actual = await firstVisibleBlock(restored.page)
  expect(Math.abs(actual.inset - expected.inset)).toBeLessThanOrEqual(2)
})

test('turning off scroll memory stops recording and reopens the document at the top', async() => {
  const markdown = Array.from({ length: 4000 }, (_, i) => `Paragraph ${i} for the scroll setting.`).join('\n\n')
  const { app, page } = await launch(markdown)
  const rail = page.locator('.large-file-scrollbar')
  await rail.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2 })
  await expect.poll(() => Object.keys(readState().documentScrollPositions)).toHaveLength(1)
  const saved = readState().documentScrollPositions
  await page.evaluate(() => window.electron.ipcRenderer.invoke('mt::preferences::update', { rememberDocumentScrollPosition: false }))
  await rail.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) * 0.85 })
  await expect.poll(async() => (await firstVisibleBlock(page)).text).toMatch(/Paragraph 3\d{3} /)
  await expect.poll(() => readState().session.windows[0].documents[0].scrollPosition).toBeUndefined()
  expect(readState().documentScrollPositions).toEqual(saved)
  const restored = await restart(app)
  await expect.poll(async() => (await firstVisibleBlock(restored.page)).text).toMatch(/Paragraph 0 /)
  await expect.poll(() => restored.page.locator('.large-file-scrollbar').evaluate(element => element.scrollTop)).toBe(0)
})

test('session restore retains the pixel offset of a read-only document', async() => {
  const markdown = Array.from({ length: 14 }, (_, i) => `# Heading ${i}`).join('\n\n')
  const { app, page } = await launch(markdown, { defaultOpenMode: 'read' })
  const document = page.locator('.editor-component')
  await expect.poll(() => readState().session.windows[0].documents[0].readOnly).toBe(true)
  await expect(document.locator('h1').last()).toContainText('Heading 13')
  const top = await document.evaluate(el => {
    el.scrollTop = 173
    return el.scrollTop
  })
  expect(top).toBeGreaterThan(0)
  const restored = await quitAndReopen(app)
  await expect.poll(() => restored.page.locator('.editor-component').evaluate(el => el.scrollTop)).toBe(top)
})

test('same-named files keep independent source scroll positions after restart', async() => {
  const files = ['First', 'Second'].map(name => {
    mkdirSync(join(directory, name))
    const pathname = join(directory, name, 'notes.md')
    writeFileSync(pathname, Array.from({ length: 4000 }, (_, i) => `${name} paragraph ${i}.`).join('\n\n'))
    return pathname
  })
  const sourceLine = (page: Page) => page.locator('.source-code .CodeMirror').evaluate(el => {
    const cm = (el as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror
    if (!cm) return ''
    const scroller = cm.getScrollerElement()
    const line = cm.lineAtHeight(scroller.getBoundingClientRect().top + scroller.clientTop, 'window')
    return cm.getLine(line) || cm.getLine(line + 1)
  })
  const first = await launchElectron(files, { userDataDir: profile,
    preferences: { startUpAction: 'blank', editorLayout: 'split', openFilesInNewWindow: false }
  })
  running.add(first.app)
  const seek = async(fraction: number, match: RegExp) => {
    await first.page.locator('.large-file-scrollbar').evaluate((el, fraction) => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) * fraction
    }, fraction)
    await expect.poll(() => sourceLine(first.page)).toMatch(match)
    return sourceLine(first.page)
  }
  const firstLine = await seek(0.4, /First paragraph \d{4}/)
  await sendIpcToRenderer(first.app, 'mt::switch-tab-by-index', 1)
  await expect.poll(() => sourceLine(first.page)).toBe('Second paragraph 0.')
  const secondLine = await seek(0.85, /Second paragraph 3\d{3}/)
  const restored = await quitAndReopen(first.app, [...files].reverse())
  await expect.poll(() => sourceLine(restored.page)).toBe(secondLine)
  await sendIpcToRenderer(restored.app, 'mt::switch-tab-by-index', 1)
  await expect.poll(() => sourceLine(restored.page)).toBe(firstLine)
})

test('Save As releases the original path so a second-instance request can reopen it', async() => {
  const { app, pathname } = await launch('Original disk text', { openFilesInNewWindow: false })
  const destination = join(directory, 'renamed.md')
  await app.evaluate(({ dialog }, destination) => {
    dialog.showSaveDialog = async() => ({ canceled: false, filePath: destination })
  }, destination)
  await sendIpcToRenderer(app, 'mt::editor-ask-file-save-as')
  await expect
    .poll(() => readState().session.windows[0].documents[0].resource)
    .toMatchObject({
      kind: 'file',
      location: { path: destination }
    })

  const other = join(directory, 'other.md')
  writeFileSync(other, 'Another editor window')
  const opened = app.waitForEvent('window')
  await app.evaluate(({ app }, pathname) => {
    const argv = ['marktext', '--new-window', pathname]
    app.emit('second-instance', {}, argv, '/', { argv })
  }, other)
  const second = await opened
  await expect(second.getByRole('textbox', { name: 'Document', exact: true })).toContainText(
    'Another editor window'
  )
  await app.evaluate(({ app }, pathname) => {
    const argv = ['marktext', pathname]
    app.emit('second-instance', {}, argv, '/', { argv })
  }, pathname)
  await expect
    .poll(() =>
      readState().session.windows.flatMap((window) =>
        window.documents.flatMap((document) =>
          document.resource.kind === 'file' ? [document.resource.location.path] : []
        )
      )
    )
    .toContain(pathname)
})

test('editing without a final newline still captures the current rendered view', async() => {
  const { page } = await launch('Original text', { trimTrailingNewline: 0 })
  const changed = 'Changed without a final newline'
  await page.getByRole('textbox', { name: 'Document', exact: true }).fill(changed)
  await expect.poll(() => readState().session.windows[0].documents[0].content.kind).toBe('recovery')
  const digest = createHash('sha256').update(changed).digest('hex')
  await expect
    .poll(() => readState().session.windows[0].documents[0].view?.contentSha256)
    .toBe(digest)
  expect(readState().session.windows[0].documents[0].view?.muyaSelection).not.toBeNull()
})

test('source scrolling is checkpointed and restored from the CodeMirror viewport', async() => {
  const markdown = Array.from(
    { length: 200 },
    (_, index) => `Line ${index} for source scrolling`
  ).join('\n')
  const { app, page } = await launch(markdown)
  await enterSourceMode(page, app)
  await setSourceScrollTop(page, 480)
  await expect
    .poll(() => readState().session.windows[0].documents[0].view?.sourceScrollTopPx)
    .toBe(480)
  const before = await sourceReadingPosition(page)
  const restored = await restart(app)
  await expect(restored.page.locator('.source-code')).toBeVisible()
  await expect.poll(async() => {
    const after = await sourceReadingPosition(restored.page)
    return after.line === before.line && Math.abs(after.inset - before.inset) <= 1
  }).toBe(true)
})

test('the selected sidebar tab and its visible outline survive restart', async() => {
  const { app, page } = await launch('# Restored outline\n')
  await showOutline(app, page)
  await expect.poll(() => readState().session.windows[0].layout.sidebar.activeView).toBe('outline')
  const restored = await restart(app)
  await expect(restored.page.getByRole('tab', { name: 'Outline', selected: true })).toBeVisible()
  await expect(restored.page.locator('#sidebar-panel-outline')).toContainText('Restored outline')
})

test('switching editing modes carries the current reading position across restart', async() => {
  const markdown = Array.from({ length: 150 }, (_, index) => `Paragraph ${index} for reading state.\n`).join('\n')
  const { app, page } = await launch(markdown)
  await enterSourceMode(page, app)
  await setSourceScrollTop(page, 480)
  await sourceScroll(page).evaluate(el => {
    const cm = (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
    cm.setCursor(40, 2, { scroll: false })
  })
  await expect.poll(() => readState().session.windows[0].documents[0].view?.sourceScrollTopPx).toBe(480)
  const before = await sourceReadingPosition(page)
  const restored = await restart(app)
  await expect.poll(async() => {
    const after = await sourceReadingPosition(restored.page)
    return after.line === before.line && Math.abs(after.inset - before.inset) <= 1
  }).toBe(true)
  await sourceScroll(restored.page).evaluate(el => {
    const cm = (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
    cm.setCursor(42, 2, { scroll: false })
  })
  await exitSourceMode(restored.page, restored.app)
  await expect(restored.page.getByText('Paragraph 21 for reading state.', { exact: true })).toBeInViewport()
})


test('a fast resize before maximizing retains normal bounds across restart', async() => {
  const { app } = await launch('Geometry state')
  await app.evaluate(({ BrowserWindow }) => {
    const native = BrowserWindow.getAllWindows()[0]
    const normalBounds = native.getNormalBounds.bind(native)
    native.getNormalBounds = () => native.isMaximized()
      ? { x: 0, y: 0, width: 1200, height: 800 }
      : normalBounds()
    native.setSize(875, 700)
    native.emit('resized')
    native.maximize()
    native.emit('maximize')
  })
  await expect.poll(() => readState().session.windows[0].geometry).toMatchObject({
    normalBounds: { width: 875, height: 700 }, maximized: true
  })
  const restored = await restart(app)
  await restored.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].unmaximize()
  })
  await expect.poll(() => readState().session.windows[0].geometry).toMatchObject({
    normalBounds: { width: 875, height: 700 }, maximized: false
  })
})
