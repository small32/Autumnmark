import { expect, test } from '@playwright/test'
import type * as FileSystem from 'node:fs'
import type * as FileSystemPromises from 'node:fs/promises'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import type { Muya } from '@muyajs/core'
import type * as CodeMirror from '@/codeMirror'
import {
  LARGE_FILE_CLIPBOARD_MAX_UNITS, LARGE_FILE_PAGE_BYTES, LARGE_FILE_RECOVERY_CHARS, LARGE_FILE_SCAN_PAGES, type LargeFileDraft
} from '../../src/shared/largeFile'
import { launchElectron, launchWithMarkdown, sendIpcToRenderer } from './helpers'

function largeMarkdown(): string {
  const section = '## Section\n\nA **bold** example with `code`.\n\n' +
    '| Key | Value |\n| --- | --- |\n| One | Two |\n\n' + 'Paragraph text '.repeat(96) + '\n\n'
  return '# Beginning\n\n' + section.repeat(Math.ceil((15 * 1024 ** 2) / section.length)) + '# Tail marker\n'
}

test('an untitled Markdown document edits through the shared viewport', async() => {
  const { app, page } = await launchElectron([], { preferences: { language: 'en', autoSave: false } })
  try {
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '# Memory draft\n\nFirst paragraph.\n')
    const editor = page.locator('.editor-component[data-large-file]')
    await expect(editor.locator('h1')).toContainText('Memory draft')
    await editor.locator('p').first().click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' Memory edit.')
    await expect(editor.locator('p').first()).toContainText('Memory edit.')
  } finally {
    await app.close()
  }
})

test('a large untitled draft updates the editor before materializing a full checkpoint snapshot', async() => {
  const markdown = '## Untitled start\n\n' + 'A paragraph to fill the untitled draft.\n\n'.repeat(5600) + '## Untitled end\n'
  const { app, page } = await launchElectron([], {
    preferences: { language: 'en', autoSave: false, editorLayout: 'split' },
    windowLayout: { showTabBar: true }
  })
  try {
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, markdown)
    const source = page.locator('.source-code .CodeMirror')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Untitled start' })).toBeVisible()
    const result = await source.evaluate(element => {
      const cm = (element as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      const root = document.querySelector('#app') as HTMLElement & {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, {
          currentFile: { markdown: string; isSaved: boolean }
          flushActiveEditor(): void
        }> } } } }
      }
      const store = root.__vue_app__.config.globalProperties.$pinia._s.get('editor')
      if (!cm || !store) throw new Error('Expected the source editor and active tab')
      const before = store.currentFile.markdown
      cm.replaceRange('## Typed in the viewport\n\n', { line: 0, ch: 0 })
      const stayedDeferred = store.currentFile.markdown === before
      const dirty = !store.currentFile.isSaved
      store.flushActiveEditor()
      return {
        stayedDeferred, dirty,
        snapshotIncludesEdit: store.currentFile.markdown.startsWith('## Typed in the viewport\n\n'),
        snapshotIncludesTail: store.currentFile.markdown.includes('## Untitled end')
      }
    })
    expect(result).toEqual({ stayedDeferred: true, dirty: true, snapshotIncludesEdit: true, snapshotIncludesTail: true })
    const tab = await page.locator('.tabs-container > li[aria-current="true"]').getAttribute('data-id')
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '# Another draft\n')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Another draft' })).toBeVisible()
    await page.locator(`.tabs-container > li[data-id="${tab}"]`).click()
    const edited = source.locator('.CodeMirror-line').filter({ hasText: 'Typed in the viewport' })
    await expect(edited).toBeVisible()
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(edited).toHaveCount(0)
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Untitled start' })).toBeVisible()
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await expect(edited).toBeVisible()
  } finally {
    await app.close()
  }
})

test('a recovered large untitled document opens as a disk buffer and saves to a user path', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-untitled-disk-recovery-'))
  const profile = path.join(directory, 'profile')
  const pathname = path.join(directory, 'saved-untitled.md')
  const markdown = '# Large draft start\n\n' + ('A saved draft with 中文 and an emoji 😀. '.repeat(12) + '\n\n').repeat(11500) +
    '# Large draft tail\n'
  let running: ElectronApplication | undefined
  try {
    const first = await launchElectron([], {
      userDataDir: profile, preferences: { language: 'en', autoSave: false, endOfLine: 'lf' }
    })
    running = first.app
    await sendIpcToRenderer(first.app, 'mt::new-untitled-tab', true, markdown)
    await expect(first.page.locator('.editor-component h1')).toContainText('Large draft start')
    const state = path.join(profile, 'state', 'application-state.json')
    await expect.poll(async() => {
      const metadata = JSON.parse(await readFile(state, 'utf8'))
      const id = metadata.session.windows[0]?.activeDocumentId
      const doc = metadata.session.windows[0]?.documents.find((item: { id: string }) => item.id === id)
      return doc?.content.kind
    }).toBe('recovery')
    await first.app.close()
    running = undefined

    const restored = await launchElectron([], { userDataDir: profile })
    running = restored.app
    const editor = restored.page.locator('.editor-component')
    await expect(editor.locator('h1')).toContainText('Large draft start')
    const [nativePage] = await restored.page.locator('.document-body').evaluate(element => {
      const id = element.getAttribute('data-document-id')
      if (!id) throw new Error('Missing document ID')
      return window.electron.ipcRenderer.invoke('mt::large-file::pages', id, 0, 1)
    })
    expect(nativePage.sizeBytes).toBe(Buffer.byteLength(markdown))
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await editor.press(ctrl + '+End')
    await expect(editor.locator('h1')).toContainText('Large draft tail')
    await restored.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async() => ({ canceled: false, filePath })
    }, pathname)
    await sendIpcToRenderer(restored.app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(pathname, 'utf8').catch(() => '')) === markdown).toBe(true)
  } finally {
    await running?.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a large Markdown file uses the regular rich editor and saves edits from both ends', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-large-file-e2e-'))
  const pathname = path.join(directory, 'large.md')
  const profile = path.join(directory, 'profile')
  const original = largeMarkdown()
  await writeFile(pathname, original)
  let running: ElectronApplication | undefined
  try {
    const first = await launchElectron([pathname], {
      userDataDir: profile, preferences: { language: 'en', autoSave: false }
    })
    running = first.app
    const firstPage = first.page.getByRole('textbox', { name: 'Document', exact: true })
    const heading = firstPage.locator('h1').first()
    const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control'
    await expect(heading).toContainText('Beginning')
    await expect(firstPage.locator('strong').first()).toHaveText('bold')
    await expect(firstPage.locator('code').first()).toHaveText('code')
    await expect(firstPage.locator('table').first()).toBeVisible()
    expect(await firstPage.locator('h2').count()).toBeLessThan(12)
    await heading.click()
    await heading.evaluate(element => {
      const root = element.closest('.mu-container') as (HTMLElement & { __MUYA_BLOCK__?: { muya: Muya } }) | null
      const muya = root?.__MUYA_BLOCK__?.muya
      if (!muya) throw new Error('Expected the ordinary Markdown editor')
      const position = { line: 0, ch: muya.getMarkdown().indexOf('\n') }
      muya.setCursorByOffset({ anchor: position, focus: position })
    })
    await first.page.keyboard.insertText(' first edit')
    const statePath = path.join(profile, 'state', 'application-state.json')
    await expect.poll(async() => {
      const state = JSON.parse(await readFile(statePath, 'utf8'))
      return state.session.windows[0]?.documents[0]?.content.kind
    }).toBe('recovery')
    expect(await readFile(pathname, 'utf8')).toBe(original)
    await first.app.close()
    running = undefined

    const { app, page } = await launchElectron([], { userDataDir: profile })
    running = app
    const richEditor = page.getByRole('textbox', { name: 'Document', exact: true })
    await expect(richEditor.locator('h1').first()).toContainText('Beginning first edit')
    await richEditor.press(`${shortcut}+End`)
    const tail = richEditor.locator('h1').filter({ hasText: 'Tail marker' })
    await expect(tail).toBeInViewport()
    await page.keyboard.insertText(' last edit')
    await expect(tail).toContainText('Tail marker last edit')
    await richEditor.press(`${shortcut}+z`)
    await expect(tail).not.toContainText('last edit')
    await richEditor.press(`${shortcut}+Shift+z`)
    await expect(tail).toContainText('Tail marker last edit')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    const expected = original.replace('# Beginning\n', '# Beginning first edit\n').replace('# Tail marker\n', '# Tail marker last edit\n')
    await expect.poll(async() => (await readFile(pathname, 'utf8')) === expected).toBe(true)
  } finally {
    await running?.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('undo and redo survive saving edits on different disk pages', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-buffered-undo-'))
  const pathname = path.join(directory, 'history.md')
  const initial = '# Start\n\n' + 'A paragraph between the saved edits.\n\n'.repeat(4200) + '# End marker\n'
  const firstEdit = ' é😀' + 'x'.repeat(3000)
  const lastEdit = ' — saved tail'
  await writeFile(pathname, initial)
  const { app, page } = await launchElectron([pathname], {
    userDataDir: path.join(directory, 'profile'),
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showTabBar: true }
  })
  try {
    const editor = page.getByRole('textbox', { name: 'Document', exact: true })
    const start = editor.locator('h1').filter({ hasText: 'Start' })
    const end = editor.locator('h1').filter({ hasText: 'End marker' })
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await start.click()
    await start.evaluate(element => {
      const root = element.closest('.mu-container') as (HTMLElement & { __MUYA_BLOCK__?: { muya: Muya } }) | null
      const muya = root?.__MUYA_BLOCK__?.muya
      if (!muya) throw new Error('Expected an active Muya document')
      const caret = { line: 0, ch: '# Start'.length }
      muya.setCursorByOffset({ anchor: caret, focus: caret })
    })
    await page.keyboard.insertText(firstEdit)
    await expect(start).toContainText('Start é😀')
    await editor.press(ctrl + '+End')
    await expect(end).toBeInViewport()
    await page.keyboard.insertText(lastEdit)
    await expect(end).toContainText('End marker' + lastEdit)
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    const selected = page.locator('.editor-tabs li[aria-current="true"]')
    await expect.poll(async() => await readFile(pathname, 'utf8')).toBe(
      initial.replace('# Start\n', '# Start' + firstEdit + '\n').replace('# End marker\n', '# End marker' + lastEdit + '\n')
    )
    await expect(selected).not.toHaveClass(/unsaved/)
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await expect(end).toBeInViewport()

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(end).not.toContainText(lastEdit)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(start).not.toContainText('é😀')
    await expect(selected).toHaveClass(/unsaved/)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await expect(start).toContainText('Start é😀')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await expect(end).toContainText('End marker' + lastEdit)
    await expect(selected).not.toHaveClass(/unsaved/)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('the full-file scrollbar keeps its position and the same large file switches to split editing', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-large-split-e2e-'))
  const pathname = path.join(directory, 'split.md')
  const original = largeMarkdown()
  await writeFile(pathname, original)
  try {
    const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
    try {
      const editor = page.getByRole('textbox', { name: 'Document', exact: true })
      await expect(editor.locator('h1')).toHaveText(/Beginning/)
      const scrollbar = page.locator('.large-file-scrollbar')
      const position = await scrollbar.evaluate(element => {
        element.scrollTop = element.scrollHeight
        return { top: element.scrollTop, height: element.scrollHeight }
      })
      await expect(editor.locator('h1').filter({ hasText: 'Tail marker' })).toBeInViewport()
      expect(await scrollbar.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight }))).toEqual(position)

      await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'split' })
      const source = page.locator('.source-code .CodeMirror')
      const preview = page.getByRole('region', { name: 'Markdown preview' })
      await expect(preview.locator('h1').filter({ hasText: 'Tail marker' })).toBeInViewport()
      await source.locator('.cm-content').focus()
      const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control'
      await page.keyboard.press(`${shortcut}+Home`)
      await expect(preview.locator('h1').filter({ hasText: 'Beginning' })).toBeInViewport()
      await source.evaluate(element => {
        const cm = (element as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror
        if (!cm) throw new Error('Expected the standard source editor')
        cm.setCursor({ line: 0, ch: '# Beginning'.length })
      })
      await page.keyboard.insertText(' in split view')
      await expect(preview.locator('h1').filter({ hasText: 'Beginning in split view' })).toBeInViewport()
      await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
      const expected = original.replace('# Beginning\n', '# Beginning in split view\n')
      await expect.poll(async() => (await readFile(pathname, 'utf8')) === expected).toBe(true)
      await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'wysiwyg' })
      await expect(preview).toHaveCount(0)
      await expect(editor.locator('h1').filter({ hasText: 'Beginning in split view' })).toBeInViewport()
    } finally {
      await app.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a distant reference and long fenced code keep their semantics while changing viewports', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-fenced-viewport-'))
  const pathname = path.join(directory, 'continuation.md')
  const lines = Array.from({ length: 14000 }, (_, i) => 'const codeRow' + i + ' = "long code line"').join('\n')
  await writeFile(pathname, '# Start\n\nRead [the guide][g].\n\n~~~js\n' + lines + '\n~~~\n\n# Tail\n\n[g]: https://example.com/guide\n')
  try {
    const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
    try {
      const editor = page.getByRole('textbox', { name: 'Document', exact: true })
      await expect(editor.locator('a[href="https://example.com/guide"]')).toBeVisible()
      const code = editor.locator('.mu-codeblock-content')
      await expect(code).toContainText('codeRow0')
      await page.locator('.large-file-scrollbar').evaluate(element => {
        element.scrollTop = 0.55 * (element.scrollHeight - element.clientHeight)
      })
      await expect(code).not.toContainText('codeRow0')
      await expect(code).toContainText(/codeRow\d+ = "long code line"/)
      const rendered = await code.textContent()
      expect(rendered?.split('\n').length).toBeLessThan(132)
      const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control'
      await editor.press(`${shortcut}+End`)
      await expect(editor.locator('h1').filter({ hasText: 'Tail' })).toBeInViewport()
    } finally {
      await app.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a pending remote reference lets the next viewport mount and can resolve after editing', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-reference-scroll-'))
  const pathname = path.join(directory, 'references.md')
  const paragraphs = Array.from({ length: 6000 }, (_, index) => 'Paragraph ' + index + ' with a [remote link][g].\n\n')
  await writeFile(pathname, '# Start\n\n' + paragraphs.join('') + '[g]: https://example.com/guide\n')
  const { app, page } = await launchElectron([], { preferences: { language: 'en', autoSave: false } })
  try {
    await app.evaluate(({ ipcMain, BrowserWindow }, filename) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::context'
      const context = handlers.get(channel)
      if (!context) throw new Error('Missing viewport context reader')
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      const lookup = { requests: 0, release }
      Reflect.set(globalThis, 'referenceLookup', lookup)
      handlers.set(channel, async(...args) => {
        const result = await context(...args)
        if (Array.isArray(args[5]) && args[5].length && args[8] !== 'available') {
          lookup.requests++
          await gate
        }
        return result
      })
      const win = BrowserWindow.getAllWindows()[0]
      ipcMain.emit('mt::open-file-by-window-id', { sender: win.webContents }, win.id, filename)
    }, pathname)
    const editor = page.locator('.editor-component[data-large-file]')
    const heading = editor.locator('h1').filter({ hasText: 'Start' })
    await expect(heading).toBeInViewport()
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'referenceLookup').requests)).toBeGreaterThan(0)
    await expect(editor.locator('a[href="https://example.com/guide"]')).toHaveCount(0)
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edited')
    await expect(heading).toContainText('Start edited')

    const mounted = () => editor.evaluate(element => {
      const last = element.querySelector('.mu-container > :last-child')
      if (!last) throw new Error('The editor viewport is empty')
      return {
        paragraph: Number(/Paragraph (\d+)/.exec(last.textContent ?? '')?.[1]),
        delta: last.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom
      }
    })
    const before = await mounted()
    await page.mouse.wheel(0, before.delta)
    await expect.poll(async() => (await mounted()).paragraph).toBeGreaterThan(before.paragraph)
    await app.evaluate(() => Reflect.get(globalThis, 'referenceLookup').release())
    await expect(editor.locator('a[href="https://example.com/guide"]').first()).toBeVisible()
    const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control'
    await editor.press(shortcut + '+Home')
    await expect(heading.filter({ hasText: 'Start edited' })).toBeInViewport()
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a fenced block inside nested blockquotes remains quoted and styled across physical pages', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-nested-fences-'))
  const pathname = path.join(directory, 'nested.md')
  const code = Array.from({ length: 16000 }, (_, index) => '> > const quoteRow' + index + ' = 123').join('\n')
  await writeFile(pathname, '# Beginning\n\n> > ~~~js\n' + code + '\n> > ~~~\n\n# Last heading\n')
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const body = page.locator('.editor-component blockquote blockquote .mu-codeblock-content')
    await expect(body).toContainText('quoteRow0')
    await page.locator('.large-file-scrollbar').evaluate(element => {
      element.scrollTop = 0.62 * (element.scrollHeight - element.clientHeight)
    })
    await expect(body).not.toContainText('quoteRow0')
    await expect(body).toContainText(/quoteRow\d+ = 123/)
    expect((await body.textContent())?.split('\n').length).toBeLessThan(132)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a footnote tool previews and reveals a definition outside the current pages', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-footnote-pages-'))
  const pathname = path.join(directory, 'footnote.md')
  const markdown = '# Start\n\nOpen the note[^memo].\n\n~~~markdown\n[^memo]: A literal example.\n~~~\n\n' +
    'An unrelated paragraph between the note and its definition.\n\n'.repeat(7900) +
    '[^memo]: A footnote stored near the end.\n'
  await writeFile(pathname, markdown)
  const { app, page } = await launchElectron([pathname], {
    preferences: { language: 'en', autoSave: false, footnote: true }
  })
  try {
    const editor = page.locator('.editor-component')
    await editor.locator('[id="noteref-memo"]').click()
    const tool = page.locator('.mu-footnote-tool-container')
    await expect(tool).toContainText('A footnote stored near the end.')
    await tool.getByText('Go to', { exact: true }).click()
    await expect(editor.getByText('A footnote stored near the end.', { exact: true })).toBeInViewport()
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Replace All reaches offscreen pages and undo restores all matches in one step', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-global-replace-'))
  const pathname = path.join(directory, 'replace.md')
  const initial = '# needle start\n\n' + 'A long line of text used for paging.\n\n'.repeat(9800) + '# needle finish\n'
  await writeFile(pathname, initial)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('h1')).toContainText('needle start')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'replace')
    const search = page.locator('.search-bar')
    await expect(search).toBeVisible()
    await search.locator('input[type="text"]').first().fill('needle')
    await search.locator('input[type="text"]').last().fill('replaced')
    await search.getByRole('button', { name: 'Replace All', exact: true }).click()
    await expect(editor.locator('h1')).toContainText('replaced start')
    await page.keyboard.press('Escape')
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await editor.press(ctrl + '+End')
    await expect(editor.locator('h1')).toContainText('replaced finish')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(pathname, 'utf8')).toBe(initial.replaceAll('needle', 'replaced'))
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(editor.locator('h1')).toContainText('needle start')
    await editor.press(ctrl + '+End')
    await expect(editor.locator('h1')).toContainText('needle finish')
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Find counts the entire large file and navigates both ways across rendered slices', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-find-next-'))
  const pathname = path.join(directory, 'find.md')
  const filler = 'Paragraph used as viewport filler.\n\n'
  await writeFile(pathname, '# Needle first\n\n' + filler.repeat(250) + '# Needle near\n\n' +
    filler.repeat(2300) + '# Needle cached\n\n' + filler.repeat(17000) + '# Needle last\n')
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const heading = page.locator('.editor-component h1')
    await expect(heading).toContainText('Needle first')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    const query = page.locator('.search-bar input').first()
    await query.fill('Needle')
    const count = page.locator('.search-result')
    await expect(count).toHaveText('1 / 4')
    for (const [index, label] of ['near', 'cached', 'last', 'first'].entries()) {
      await query.press('Enter')
      await expect(heading).toContainText('Needle ' + label)
      await expect(count).toHaveText(`${(index + 1) % 4 + 1} / 4`)
    }
    await query.press('Shift+Enter')
    await expect(heading).toContainText('Needle last')
    await expect(count).toHaveText('4 / 4')

    const counter = count.locator('.match-counter')
    await counter.click()
    const ordinal = count.getByRole('textbox')
    await ordinal.fill('1')
    await ordinal.press('Enter')
    await expect(heading).toContainText('Needle first')
    await expect(count).toHaveText('1 / 4')
    await expect(counter).toBeFocused()

    await counter.click()
    await ordinal.fill('4')
    await ordinal.press('Enter')
    await expect(heading).toContainText('Needle last')
    await expect(count).toHaveText('4 / 4')

    await page.getByRole('button', { name: 'Use query as RegEx' }).click()
    await query.fill('Needle (near|last)')
    await expect(count).toHaveText('2 / 2')
    await query.press('Shift+Enter')
    await expect(heading).toContainText('Needle near')
    await expect(count).toHaveText('1 / 2')
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Find in source mode includes unsaved edits and locates offscreen matches', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-find-source-'))
  const pathname = path.join(directory, 'find.md')
  const original = '# Original start\n\n' + 'Filler paragraph for source search.\n\n'.repeat(8000) + '# SearchMarker tail\n'
  await writeFile(pathname, original)
  const { app, page } = await launchElectron([pathname], {
    preferences: { language: 'en', autoSave: false, editorLayout: 'split' }
  })
  try {
    const source = page.locator('.source-code .CodeMirror')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Original start' })).toBeVisible()
    await source.evaluate(element => {
      const cm = (element as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
      cm.replaceRange('SearchMarker ', { line: 0, ch: 2 })
      cm.setCursor(0, 0)
    })
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    const query = page.locator('.search-bar input').first()
    await query.fill('SearchMarker')
    const count = page.locator('.search-result')
    await expect(count).toHaveText('1 / 2')
    await count.locator('.match-counter').click()
    const ordinal = count.getByRole('textbox')
    await ordinal.fill('2')
    await ordinal.press('Enter')
    await expect(count).toHaveText('2 / 2')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'SearchMarker tail' })).toBeVisible()
    const selected = await source.evaluate(element => (element as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror.getSelection())
    expect(selected).toBe('SearchMarker')
    await query.press('Shift+Enter')
    await expect(count).toHaveText('1 / 2')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'SearchMarker Original start' })).toBeVisible()
    expect(await readFile(pathname, 'utf8')).toBe(original)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Replace All retires the cross-viewport selection before Delete', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-replace-selection-'))
  const pathname = path.join(directory, 'replace.md')
  const original = '# AlphaNeedle Keep tail\n\n' + 'Paragraph used as viewport filler.\n\n'.repeat(7900) + '# End marker\n'
  await writeFile(pathname, original)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const heading = page.locator('.editor-component h1')
    await heading.click()
    await heading.evaluate(element => {
      const root = element.closest('.mu-container') as (HTMLElement & { __MUYA_BLOCK__: { muya: Muya } })
      const caret = { line: 0, ch: '# AlphaNeedle '.length }
      root.__MUYA_BLOCK__.muya.setCursorByOffset({ anchor: caret, focus: caret })
    })
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(ctrl + '+Shift+End')
    await expect(heading).toContainText('End marker')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'replace')
    const search = page.locator('.search-bar')
    await search.locator('input').first().fill('AlphaNeedle')
    await search.locator('input').last().fill('PrefixThatMustRemain')
    await search.getByRole('button', { name: 'Replace All', exact: true }).click()
    await expect(heading).toContainText('PrefixThatMustRemain')
    await search.locator('input').first().press('Escape')
    await expect(search).toBeHidden()
    await page.keyboard.press('Delete')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(pathname, 'utf8')).includes('PrefixThatMustRemain')).toBe(true)
    const saved = await readFile(pathname, 'utf8')
    expect(saved).toContain('# End marker')
    expect(saved.length).toBeGreaterThanOrEqual(original.length)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('regular-expression Replace All stays on each line, searches offscreen blocks and keeps fence metadata', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-regex-replace-'))
  const pathname = path.join(directory, 'regex.md')
  const initial = '# needle12 start\n\nAcrossStart\nAcrossEnd\n\n~~~needle17\nneedle17\n~~~\n\n' +
    'A paragraph between separate matches.\n\n'.repeat(9800) + '# needle34 finish\n'
  await writeFile(pathname, initial)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('h1')).toContainText('needle12 start')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'replace')
    const search = page.locator('.search-bar')
    await search.getByRole('button', { name: 'Use query as RegEx' }).click()
    await search.locator('input[type="text"]').first().fill('needle(\\d+)|AcrossStart\\nAcrossEnd')
    await search.locator('input[type="text"]').last().fill('match-$1')
    await search.getByRole('button', { name: 'Replace All', exact: true }).click()
    await expect(editor.locator('h1')).toContainText('match-12 start')
    await page.keyboard.press('Escape')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(pathname, 'utf8')).toBe(initial
      .replace('needle12 start', 'match-12 start')
      .replace('\nneedle17\n', '\nmatch-17\n')
      .replace('needle34 finish', 'match-34 finish'))
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('saves a buffered document with the selected encoding and trailing newline policy', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-buffered-format-'))
  const pathname = path.join(directory, 'format.md')
  const original = '# Café\r\n\r\n' + 'Plain paragraph.\r\n\r\n'.repeat(5000) + 'Last line'
  await writeFile(pathname, original + '\r\n\r\n')
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  const titles = page.locator('.command-palette .command-item > .title')
  const selectFormat = async(command: RegExp, option: RegExp) => {
    await sendIpcToRenderer(app, 'mt::show-command-palette')
    await titles.filter({ hasText: command }).click()
    await titles.filter({ hasText: option }).click()
  }
  try {
    const heading = page.locator('.editor-component[data-large-file] h1')
    await expect(heading).toContainText('Café')
    await selectFormat(/^Change Encoding$/, /^Western \(Windows 1252\)$/)
    await selectFormat(/^Trailing Newline$/, /^Trim all trailing newlines$/)
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(pathname)).toString('latin1')).toBe(original)
    await expect(heading).toContainText('Café')

    await selectFormat(/^Trailing Newline$/, /^Ensure single newline$/)
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(pathname)).toString('latin1')).toBe(original + '\r\n')
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('cancelling a buffered Replace All leaves the document untouched and lets the next replacement run', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-cancel-replace-'))
  const pathname = path.join(directory, 'cancel-replace.md')
  const initial = '# needle12 start\n\n' + 'A paragraph between separate matches.\n\n'.repeat(48000) + '# needle34 finish\n'
  await writeFile(pathname, initial)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false }, suppressErrorDialog: true })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('h1')).toContainText('needle12 start')
    const window = await app.browserWindow(page)
    await window.evaluate(win => win.webContents.send('mt::editor-edit-action', 'replace'))
    const search = page.locator('.search-bar')
    await search.getByRole('button', { name: 'Use query as RegEx' }).click()
    await search.locator('input[type="text"]').first().fill('needle(\\d+)')
    await search.locator('input[type="text"]').last().fill('match-$1')
    await expect(search.locator('.search-result')).toHaveText(/\/\s*2$/)
    await app.evaluate(({ ipcMain }, scanPages) => {
      const handlers = (ipcMain as unknown as {
        _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>
      })._invokeHandlers
      const channel = 'mt::large-file::pages'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing buffered scan handler')
      let release = () => {}
      const gate = new Promise<void>(resolve => { release = resolve })
      Object.assign(globalThis, { releaseReplacementRead: release })
      handlers.set(channel, async(...args) => {
        if (args[2] === scanPages && args[3] === scanPages) {
          handlers.set(channel, read)
          await gate
        }
        return read(...args)
      })
    }, LARGE_FILE_SCAN_PAGES)
    const replace = search.getByRole('button', { name: 'Replace All', exact: true })
    await test.step('cancel the paused scan after the first batch', async() => {
      await replace.click()
      await expect(search.locator('progress')).toHaveAttribute('value', /^[1-9][0-9]?$/)
      await expect(replace).toBeDisabled()
      await search.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 5000 })
      await expect(search.locator('progress')).toBeHidden()
      await app.evaluate(() => (globalThis as unknown as { releaseReplacementRead(): void }).releaseReplacementRead())
      await expect(editor.locator('h1')).toContainText('needle12 start')
      expect(await readFile(pathname, 'utf8')).toBe(initial)
    })
    await test.step('run the same replacement again', async() => {
      await replace.click()
      await expect(editor.locator('h1')).toContainText('match-12 start')
      await expect(search.locator('progress')).toBeHidden()
    })
  } finally {
    await app.evaluate(() => (globalThis as unknown as { releaseReplacementRead?: () => void }).releaseReplacementRead?.())
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Replace All journals a large change set and can undo it after saving', async() => {
  test.setTimeout(90000)
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-large-replacement-journal-'))
  const pathname = path.join(directory, 'many-matches.md')
  const replacement = 'replacement ' + 'x'.repeat(380)
  const initial = '# needle begin\n\n' + 'A needle in this paragraph and another needle at the end.\n\n'.repeat(6000) +
    '# needle tail\n'
  await writeFile(pathname, initial)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  page.on('console', message => {
    if (message.type() === 'error' && message.text().startsWith('Buffered document edit failed')) console.error(message.text())
  })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('h1')).toContainText('needle begin')
    const window = await app.browserWindow(page)
    await app.evaluate(() => {
      const filesystem = process.getBuiltinModule('node:fs') as typeof FileSystem
      const promises = process.getBuiltinModule('node:fs/promises') as typeof FileSystemPromises
      const open = promises.open
      const createReadStream = filesystem.createReadStream
      const archive = { waiting: false, journalOpened: false, release: () => {} }
      const gate = new Promise<void>(resolve => { archive.release = resolve })
      Object.assign(globalThis, { replacementArchive: archive })
      promises.open = async(...args: Parameters<typeof open>) => {
        if (args[1] === 'wx' && String(args[0]).includes('buffered-edit-history')) {
          promises.open = open
          archive.waiting = true
          await gate
        }
        return open(...args)
      }
      filesystem.createReadStream = (...args: Parameters<typeof createReadStream>) => {
        if (String(args[0]).endsWith('.jsonl') && String(args[0]).includes('buffered-edit-history')) {
          archive.journalOpened = true
          filesystem.createReadStream = createReadStream
        }
        return createReadStream(...args)
      }
    })
    await window.evaluate(win => win.webContents.send('mt::editor-edit-action', 'replace'))
    const search = page.locator('.search-bar')
    await search.locator('input[type="text"]').first().fill('needle')
    await search.locator('input[type="text"]').last().fill(replacement)
    await search.getByRole('button', { name: 'Replace All', exact: true }).click()
    await expect.poll(() => app.evaluate(() => {
      const { waiting, journalOpened } = (globalThis as unknown as {
        replacementArchive: { waiting: boolean; journalOpened: boolean }
      }).replacementArchive
      return { waiting, journalOpened }
    })).toEqual({ waiting: true, journalOpened: false })
    await app.evaluate(() => (globalThis as unknown as { replacementArchive: { release(): void } }).replacementArchive.release())
    try {
      await expect(editor.locator('h1')).toContainText(replacement, { timeout: 25000 })
    } catch (error) {
      const stages = await page.evaluate(() => performance.getEntriesByType('mark')
        .filter(entry => entry.name.startsWith('mt:buffered-replace:')).map(entry => entry.name))
      throw new Error('Buffered replacement stages: ' + stages.join(', '), { cause: error })
    }
    await expect(search.locator('progress')).toBeHidden()
    await page.keyboard.press('Escape')
    await window.evaluate(win => win.webContents.send('mt::editor-ask-file-save'))
    const expected = initial.replaceAll('needle', replacement)
    const fingerprint = (text: string) => ({
      length: text.length, untouched: text.match(/needle/g)?.length ?? 0,
      hash: createHash('sha256').update(text).digest('hex')
    })
    await expect.poll(async() => fingerprint(await readFile(pathname, 'utf8')), { timeout: 25000 }).toEqual(fingerprint(expected))
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await window.evaluate(win => win.webContents.send('mt::editor-edit-action', 'undo'))
    await expect(editor.locator('h1')).toContainText('needle begin')
    await window.evaluate(win => win.webContents.send('mt::editor-ask-file-save'))
    await expect.poll(async() => (await readFile(pathname, 'utf8')) === initial).toBe(true)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

for (const selectAllBehavior of ['document', 'progressive'] as const) {
  test(`Ctrl+A paints a buffered ${selectAllBehavior} selection and copies the full document`, async() => {
    const first = 'Beginning of the document.'
    const middle = 'A second paragraph in the first viewport.'
    const tail = 'Last paragraph outside the first viewport.'
    const body = Array.from({ length: 117 }, () => '山间的风吹过树林我们写下眼前景色'.repeat(2)).join('\n\n')
    const markdown = [first, middle, body, tail].join('\n\n') + '\n'
    const { app, page } = await launchWithMarkdown(markdown, {
      preferences: { language: 'en', autoSave: false, selectAllBehavior }
    })
    try {
      await app.evaluate(({ clipboard }) => {
        clipboard.writeText = async text => { Reflect.set(globalThis, 'bufferedTestClipboard', text) }
      })
      const editor = page.locator('.editor-component[data-virtual-document]')
      await editor.getByText(first, { exact: true }).click()
      await expect(editor.getByText(tail, { exact: true })).toHaveCount(0)
      const selected = () => page.evaluate(() => document.getSelection()?.toString() ?? '')
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
      await page.keyboard.press(`${mod}+a`)
      if (selectAllBehavior === 'progressive') {
        await expect.poll(selected).toBe(first)
        await page.keyboard.press(`${mod}+a`)
      }
      await expect.poll(selected).toContain(middle)
      expect(await selected()).toContain(first)
      await page.keyboard.press(`${mod}+c`)
      await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'bufferedTestClipboard'))).toBe(markdown)
      await page.keyboard.press('Escape')
      await expect.poll(selected).toBe('')
    } finally {
      await app.close()
    }
  })
}

test('a cross-viewport selection copies and removes the entire range, then undoes as one edit', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-cross-viewport-selection-'))
  const pathname = path.join(directory, 'selection.md')
  const suffix = 'selected\n\n' + 'Paragraphs outside both editing windows.\n\n'.repeat(8600) + '# Selected tail\n'
  const initial = '# Keep ' + suffix
  await writeFile(pathname, initial)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async text => { Object.assign(globalThis, { bufferedTestClipboard: text }) }
    })
    const editor = page.locator('.editor-component')
    const first = editor.locator('h1').filter({ hasText: 'Keep selected' })
    await first.click()
    await first.evaluate(element => {
      const root = element.closest('.mu-container') as (HTMLElement & { __MUYA_BLOCK__?: { muya: Muya } }) | null
      const muya = root?.__MUYA_BLOCK__?.muya
      if (!muya) throw new Error('Expected a document')
      const caret = { line: 0, ch: '# Keep '.length }
      muya.setCursorByOffset({ anchor: caret, focus: caret })
    })
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(ctrl + '+Shift+End')
    await expect(editor.locator('h1').filter({ hasText: 'Selected tail' })).toBeInViewport()
    await page.keyboard.press(ctrl + '+c')
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'bufferedTestClipboard'))).toBe(suffix)
    await page.keyboard.press('Delete')
    await expect(editor.locator('h1')).toContainText('Keep')
    await expect(editor.locator('h1')).not.toContainText('selected')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(pathname, 'utf8')).toBe('# Keep ')
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(first).toBeVisible()
    await editor.press(ctrl + '+End')
    await expect(editor.locator('h1').filter({ hasText: 'Selected tail' })).toBeInViewport()
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(pathname, 'utf8')).toBe(initial)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('copying a selection over the clipboard limit shows a warning and keeps the previous clipboard text', async() => {
  const paragraph = 'Paragraph outside the visible window. '.repeat(32).trimEnd() + '\n\n'
  const markdown = '# Clipboard selection\n\n' + paragraph.repeat(Math.ceil(LARGE_FILE_CLIPBOARD_MAX_UNITS / paragraph.length))
  const { app, page, filePath } = await launchWithMarkdown('# Clipboard test fixture\n', {
    preferences: { language: 'en', autoSave: false }
  })
  try {
    const pathname = path.join(path.dirname(filePath), 'oversized.md')
    await writeFile(pathname, markdown)
    await app.evaluate(({ app, clipboard }) => {
      // Windows can change the fixture's file metadata when adding it to OS recents.
      app.addRecentDocument = () => {}
      Reflect.set(globalThis, 'bufferedTestClipboard', 'previous clipboard text')
      clipboard.writeText = async text => { Reflect.set(globalThis, 'bufferedTestClipboard', text) }
    })
    await page.evaluate(file => window.electron.ipcRenderer.send('mt::open-file', file, { preview: false }), pathname)
    const editor = page.locator('.editor-component[data-virtual-document]')
    await editor.locator('h1').filter({ hasText: 'Clipboard selection' }).click()
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(ctrl + '+a')
    await page.keyboard.press(ctrl + '+c')
    const warning = page.locator('.el-message-box')
    await expect(warning).toContainText('Select a smaller range and try again.')
    expect(await app.evaluate(() => Reflect.get(globalThis, 'bufferedTestClipboard'))).toBe('previous clipboard text')
    await warning.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(warning).toBeHidden()
  } finally {
    await app.close()
  }
})

test('a selection larger than the inline draft budget survives save, undo and redo', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-archive-undo-'))
  const pathname = path.join(directory, 'archive.md')
  const original = '# Archive start\n\n' + ('Paragraph retained by the buffered undo journal. '.repeat(12) + '\n\n').repeat(14000) +
    '# Archive tail\n'
  await writeFile(pathname, original)
  const { app, page } = await launchElectron([pathname], {
    userDataDir: path.join(directory, 'profile'), windowLayout: { showTabBar: true },
    preferences: { language: 'en', autoSave: false }
  })
  try {
    const editor = page.locator('.editor-component')
    const tab = page.locator('.tabs-container > li[aria-current="true"]')
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await editor.locator('h1').filter({ hasText: 'Archive start' }).click()
    await page.keyboard.press(ctrl + '+a')
    await page.keyboard.press('Delete')
    await expect(editor.locator('h1')).toHaveCount(0)
    await expect(tab).toHaveClass(/unsaved/)
    expect((await stat(pathname)).size).toBe(Buffer.byteLength(original))
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await stat(pathname)).size).toBe(0)
    await expect(tab).not.toHaveClass(/unsaved/)
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::window'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing viewport reader')
      handlers.set(channel, async(...args) => {
        if (args[3]) {
          handlers.set(channel, read)
          throw new Error('Archive read failed once')
        }
        return read(...args)
      })
    })
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(page.getByText('Archive read failed once', { exact: false })).toBeVisible()
    await expect(editor.locator('h1')).toHaveCount(0)
    await expect(tab).not.toHaveClass(/unsaved/)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(editor.locator('h1')).toContainText('Archive start')
    await editor.press(ctrl + '+End')
    await expect(editor.locator('h1')).toContainText('Archive tail')
    await expect(tab).toHaveClass(/unsaved/)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await expect(editor.locator('h1')).toHaveCount(0)
    await expect(tab).not.toHaveClass(/unsaved/)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(editor.locator('h1')).toContainText('Archive start')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(pathname, 'utf8')) === original).toBe(true)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a full inline draft survives archived undo, redo and saving', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-full-draft-archive-'))
  const pathname = path.join(directory, 'full-draft.md')
  const heading = '# Before archived deletion\n\n'
  const paragraph = 'Ordinary document body for an archived edit.\n\n'
  const physicalPages = Array.from({ length: 80 }, (_, index) => {
    const prefix = index === 0 ? heading : ''
    const available = LARGE_FILE_PAGE_BYTES - prefix.length - 2
    return prefix + paragraph.repeat(Math.floor(available / paragraph.length)) +
      'a'.repeat(available % paragraph.length) + '\n\n'
  })
  await writeFile(pathname, physicalPages.join(''))
  const { app, page } = await launchElectron([pathname], {
    windowLayout: { showTabBar: true },
    preferences: { language: 'en', autoSave: false }
  })
  try {
    const headings = page.locator('.editor-component h1')
    await expect(headings).toContainText('Before archived deletion')
    const id = await page.locator('.tabs-container > li[aria-current="true"]').getAttribute('data-id')
    if (!id) throw new Error('Missing active document')
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '# Other tab\n')
    await expect(headings).toContainText('Other tab')
    const firstPatched = 8
    const patchCount = 32
    const draft = await page.evaluate(({ id, budget, firstPatched, patchCount }) => {
      const root = document.querySelector('#app') as HTMLElement & {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, {
          tabs: Array<{ id: string; largeFileVersion?: string; largeFileEdits?: string }>
          UPDATE_LARGE_FILE_EDITS(id: string, edits: string): void
        }> } } } }
      }
      const store = root.__vue_app__.config.globalProperties.$pinia._s.get('editor')
      const file = store?.tabs.find(tab => tab.id === id)
      if (!store || !file?.largeFileVersion) throw new Error('Missing disk buffer')
      const pages = Array.from({ length: patchCount }, (_, index): LargeFileDraft['pages'][number] =>
        [firstPatched + index, { start: 0, end: 0, text: '' }])
      const draft = { version: file.largeFileVersion, pages }
      const remaining = budget - JSON.stringify(draft).length
      const perPage = Math.floor(remaining / patchCount)
      const extra = remaining % patchCount
      for (const [, edit] of pages) edit.text = 'b'.repeat(perPage)
      pages[patchCount - 1][1].text += 'b'.repeat(extra)
      store.UPDATE_LARGE_FILE_EDITS(id, JSON.stringify(draft))
      return { length: file.largeFileEdits?.length, perPage, extra }
    }, { id, budget: LARGE_FILE_RECOVERY_CHARS, firstPatched, patchCount })
    expect(draft.length).toBe(LARGE_FILE_RECOVERY_CHARS)
    await page.locator(`.tabs-container > li[data-id="${id}"]`).click()
    await headings.filter({ hasText: 'Before archived deletion' }).click()
    const ctrl = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(ctrl + '+a')
    await page.keyboard.press('Delete')
    await expect(headings).toHaveCount(0)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(headings).toContainText('Before archived deletion')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await expect(headings).toHaveCount(0)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(headings).toContainText('Before archived deletion')

    const expected = createHash('sha256')
    const end = firstPatched + patchCount
    for (const [index, text] of physicalPages.entries()) {
      if (index >= firstPatched && index < end) expected.update('b'.repeat(draft.perPage + (index === end - 1 ? draft.extra : 0)))
      expected.update(text)
    }
    const expectedHash = expected.digest('hex')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => createHash('sha256').update(await readFile(pathname)).digest('hex')).toBe(expectedHash)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a staged disk-backed edit survives renderer restart without changing the original file', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-archive-recovery-'))
  const pathname = path.join(directory, 'recover-archive.md')
  const profile = path.join(directory, 'profile')
  const original = '# Keep the original on disk\n\n' + ('This content belongs to the original version. '.repeat(10) + '\n\n').repeat(12000)
  await writeFile(pathname, original)
  let running: ElectronApplication | undefined
  try {
    const first = await launchElectron([pathname], { userDataDir: profile, preferences: { language: 'en', autoSave: false } })
    running = first.app
    const editor = first.page.locator('.editor-component')
    await editor.locator('h1').click()
    await first.page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+a')
    await first.page.keyboard.press('Delete')
    await expect(editor.locator('h1')).toHaveCount(0)
    const state = path.join(profile, 'state', 'application-state.json')
    await expect.poll(async() => {
      const metadata = JSON.parse(await readFile(state, 'utf8'))
      return metadata.session.windows[0]?.documents[0]?.content.kind
    }).toBe('recovery')
    await first.app.close()
    running = undefined

    const restored = await launchElectron([], { userDataDir: profile })
    running = restored.app
    const body = restored.page.locator('.editor-component[data-large-file]')
    await expect(body.locator('.mu-container')).toBeVisible()
    await expect(body.locator('h1')).toHaveCount(0)
    expect((await stat(pathname)).size).toBe(Buffer.byteLength(original))
    await sendIpcToRenderer(restored.app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await stat(pathname)).size).toBe(0)
  } finally {
    await running?.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('dragging a selection through the bottom of a viewport keeps its original anchor', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-drag-range-'))
  const pathname = path.join(directory, 'drag.md')
  const lines = Array.from({ length: 8800 }, (_, index) => 'Drag line ' + index + ' with one sentence.')
  await writeFile(pathname, lines.join('\n\n') + '\n')
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async text => { Object.assign(globalThis, { dragRangeClipboard: text }) }
    })
    const editor = page.locator('.editor-component')
    const first = editor.locator('p').filter({ hasText: 'Drag line 0 with one sentence.' })
    await expect(first).toBeInViewport()
    const start = await first.boundingBox()
    const view = await editor.boundingBox()
    if (!start || !view) throw new Error('Expected the visible document geometry')
    const mountedBefore = await editor.locator('p').count()
    await page.mouse.move(start.x + 2, start.y + start.height / 2)
    await page.mouse.down()
    try {
      await page.mouse.move(start.x + 80, view.y + view.height - 5, { steps: 18 })
      await expect.poll(() => editor.locator('p').last().evaluate(element =>
        Number(/Drag line (\d+)/.exec(element.textContent ?? '')?.[1]))).toBeGreaterThan(mountedBefore + 4)
      await expect(editor.locator('p').filter({ hasText: lines[mountedBefore + 1] })).toBeInViewport({ ratio: 1 })
    } finally {
      await page.mouse.up()
    }
    await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+c')
    const copied = () => app.evaluate(() => Reflect.get(globalThis, 'dragRangeClipboard') as string | undefined)
    await expect.poll(copied).toContain('Drag line 0')
    expect(await copied()).toContain('Drag line ' + mountedBefore)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a single long plain paragraph mounts a slice and saves an edit at the correct absolute position', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-long-paragraph-'))
  const pathname = path.join(directory, 'long-paragraph.md')
  const markdown = Array.from({ length: 115000 }, (_, index) => 'word' + String(index).padStart(6, '0')).join(' ') + '\n'
  await writeFile(pathname, markdown)
  const { app, page } = await launchElectron([pathname], {
    userDataDir: path.join(directory, 'profile'),
    preferences: { language: 'en', autoSave: false }
  })
  try {
    const editor = page.getByRole('textbox', { name: 'Document', exact: true })
    const body = editor.locator('.mu-paragraph-content')
    await expect(body).toContainText('word000000')
    expect((await body.textContent())?.length).toBeLessThan(9000)
    await page.locator('.large-file-scrollbar').evaluate(element => {
      element.scrollTop = 0.45 * (element.scrollHeight - element.clientHeight)
    })
    await expect(body).not.toContainText('word000000')
    await expect(body).toContainText(/word0[45]\d{4}/)
    expect((await body.textContent())?.length).toBeLessThan(9000)

    const target = await body.evaluate(element => {
      const root = element.closest('.mu-container') as (HTMLElement & { __MUYA_BLOCK__?: { muya: Muya } }) | null
      const muya = root?.__MUYA_BLOCK__?.muya
      const marker = /\bword\d{6}\b/.exec(element.textContent ?? '')
      if (!muya || !marker) throw new Error('Expected a word at the visible source location')
      muya.domNode.focus({ preventScroll: true })
      const caret = { line: 0, ch: marker.index + marker[0].length }
      muya.setCursorByOffset({ anchor: caret, focus: caret })
      return marker[0]
    })
    await page.keyboard.insertText(' MIDDLEEDIT')
    await expect(body).toContainText(target + ' MIDDLEEDIT')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(pathname, 'utf8')) === markdown.replace(target, target + ' MIDDLEEDIT'))
      .toBe(true)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a long inline-styled paragraph retains complete formatting when its viewport changes', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-inline-paragraph-'))
  const pathname = path.join(directory, 'styled-paragraph.md')
  const markdown = Array.from({ length: 12000 }, (_, index) =>
    '**strong' + index + '** and [link' + index + '](https://example.test/x)').join(' ') + '\n'
  await writeFile(pathname, markdown)
  const { app, page } = await launchElectron([pathname], {
    preferences: { language: 'en', autoSave: false }, suppressErrorDialog: true
  })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('strong').first()).toHaveText('strong0')
    expect(await editor.locator('strong').count()).toBeLessThan(150)
    const rail = page.locator('.large-file-scrollbar')
    await rail.evaluate(element => { element.scrollTop = 0.6 * (element.scrollHeight - element.clientHeight) })
    await expect.poll(() => editor.locator('strong').first().evaluate(element =>
      Number(element.textContent?.match(/\d+/)?.[0]))).toBeGreaterThan(2000)
    expect(await editor.locator('strong').count()).toBeLessThan(150)
    await expect(editor.locator('.mu-link[data-raw$="(https://example.test/x)"]').first()).toHaveText(/link\d+/)
    await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'split' })
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    await expect(preview.locator('strong').first()).toHaveText(/strong\d+/)
    await expect(preview.locator('.mu-link[data-raw$="(https://example.test/x)"]').first()).toHaveText(/link\d+/)
    expect(await preview.locator('strong').count()).toBeLessThan(160)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

for (const prefix of ['', '> ']) test(`a continued ${prefix ? 'quoted' : 'root'} ordered list keeps its numbering in rich text and split preview`, async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-ordered-pages-'))
  const pathname = path.join(directory, 'ordered.md')
  const suffix = prefix ? ' A line has enough text for the document to span multiple physical pages.'.repeat(4) : ''
  const markdown = Array.from({ length: prefix ? 1350 : 14000 }, (_, index) =>
    prefix + '1. Entry ' + index + ' contains **formatting**.' + suffix
  ).join('\n') + '\n'
  await writeFile(pathname, markdown)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component')
    const list = editor.locator('ol').first()
    await expect(list.locator('li').first()).toContainText('Entry 0')
    const rail = page.locator('.large-file-scrollbar')
    const seek = () => rail.evaluate(element => { element.scrollTop = 0.58 * (element.scrollHeight - element.clientHeight) })
    await seek()
    const readOrdinal = (selector: string) => page.locator(selector).locator('ol').first().evaluate(element => {
      const item = element.querySelector('li')
      return { start: Number(element.getAttribute('start')), first: Number(/Entry (\d+)/.exec(item?.textContent ?? '')?.[1]) }
    })
    const threshold = prefix ? 200 : 2000
    await expect.poll(async() => (await readOrdinal('.editor-component')).first).toBeGreaterThan(threshold)
    const rich = await readOrdinal('.editor-component')
    expect(rich.start).toBe(rich.first + 1)
    if (!prefix) expect(await list.locator('li').count()).toBeLessThan(100)

    await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'split' })
    await expect(page.locator('.split-preview-pane')).toHaveAttribute('aria-busy', 'false', { timeout: 15000 })
    await seek()
    await expect.poll(async() => (await readOrdinal('.split-preview')).first).toBeGreaterThan(threshold)
    const preview = await readOrdinal('.split-preview')
    expect(preview.first).toBeGreaterThan(threshold)
    expect(preview.start).toBe(preview.first + 1)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('editing a clipped nested list item keeps its original parent and indentation', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-nested-list-pages-'))
  const pathname = path.join(directory, 'list.md')
  const markdown = '# List\n\n1. Parent item\n   - Subgroup\n' + Array.from({ length: 14000 }, (_, index) =>
    '     - Child ' + index + ' with **style**.').join('\n') + '\n'
  await writeFile(pathname, markdown)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component')
    const children = editor.locator('ol > li ul ul > li')
    await expect(children.first()).toContainText('Child 0')
    expect(await children.count()).toBeLessThan(100)
    await page.locator('.large-file-scrollbar').evaluate(element => {
      element.scrollTop = 0.63 * (element.scrollHeight - element.clientHeight)
    })
    await expect.poll(() => children.first().evaluate(element =>
      Number(/Child (\d+)/.exec(element.textContent ?? '')?.[1]))).toBeGreaterThan(3000)
    expect(await children.count()).toBeLessThan(100)

    const label = await children.evaluateAll(elements => {
      const bounds = elements[0]?.closest('.editor-component')?.getBoundingClientRect()
      const visible = elements.find(element => {
        const position = element.getBoundingClientRect()
        return !!bounds && position.top > bounds.top + 20 && position.bottom < bounds.bottom - 20
      })
      return /Child \d+/.exec(visible?.textContent ?? '')?.[0]
    })
    if (!label) throw new Error('Missing visible list item')
    const item = children.filter({ hasText: label + ' with' })
    await item.locator('.mu-paragraph-content').click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' Updated')
    await expect(item).toContainText('Updated')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    const expected = markdown.replace(label + ' with **style**.', label + ' with **style**. Updated')
    await expect.poll(async() => (await readFile(pathname, 'utf8')) === expected).toBe(true)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('continuous scrollbar movement reaches the latest target in a dense 15 MiB document', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-drag-measurement-'))
  const pathname = path.join(directory, 'drag-mixed.md')
  const sections: string[] = []
  let length = 0
  while (length < 15 * 1024 ** 2) {
    const part = '## Sample ' + sections.length + '\n\n' + Array.from({ length: 6 }, () =>
      '**Data** ' + randomBytes(240).toString('base64url') + '\n\n' + '| Column | Value |\n| --- | --- |\n| Entry | ' +
      randomBytes(100).toString('base64url') + ' |\n\n'
    ).join('')
    sections.push(part)
    length += part.length
  }
  await writeFile(pathname, sections.join('') + '# Final drag target\n')
  const { app, page } = await launchElectron([pathname], {
    preferences: { language: 'en', autoSave: false }, suppressErrorDialog: true
  })
  try {
    const editor = page.locator('.editor-component')
    const rail = page.locator('.large-file-scrollbar')
    await expect(editor.locator('h2').first()).toContainText('Sample 0')
    const measurement = await rail.evaluate(async element => {
      const title = () => document.querySelector('.editor-component h2')?.textContent ?? ''
      const height = element.scrollHeight - element.clientHeight
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const settled: number[] = []
      let reversals = 0
      for (const fraction of [0.04, 0.09, 0.14, 0.19, 0.24, 0.29, 0.34, 0.39, 0.44, 0.49, 0.54, 0.59]) {
        const previous = title()
        const begin = performance.now()
        element.scrollTop = fraction * height
        const requested = element.scrollTop
        for (let index = 0; index < 90 && title() === previous; index++) await frame()
        if (title() !== previous) settled.push(Math.round(performance.now() - begin))
        if (Math.abs(element.scrollTop - requested) > 1) reversals++
      }
      for (const fraction of [0.76, 0.13, 0.83, 0.25, 0.91, 0.41, 1]) {
        element.scrollTop = fraction * height
        await frame()
      }
      const begin = performance.now()
      for (let index = 0; index < 180 && !document.querySelector('.editor-component h1'); index++) await frame()
      settled.sort((a, b) => a - b)
      return {
        settled: settled.length, median: settled[Math.floor(settled.length / 2)],
        slowP95: settled[Math.ceil(settled.length * 0.95) - 1],
        fastSettle: Math.round(performance.now() - begin), reversals
      }
    })
    expect(measurement.settled).toBe(12)
    expect(measurement.reversals).toBe(0)
    await expect(editor.locator('h1')).toHaveText(/Final drag target/)
    console.info('Buffered scrollbar measurements (ms):', measurement)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('keeps the quote after an embedded cover in the initial buffered viewport', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-embedded-cover-'))
  const pathname = path.join(directory, 'embedded-cover.md')
  const cover = await readFile(path.join(__dirname, '../../build/icons/512x512/marktext.png'))
  await writeFile(pathname, '# Cover\n\n![Cover](data:image/png;base64,' + cover.toString('base64') + ')\n\n' +
    '> The quote immediately follows the cover.\n\n' + 'A paragraph after the cover.\n\n'.repeat(12000))
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    const image = editor.locator('.mu-embedded-picture img')
    await image.evaluate(node => (node as HTMLImageElement).decode())
    const quote = editor.locator('blockquote')
    await expect(quote).toContainText('The quote immediately follows the cover.')
    const gap = await quote.evaluate(node => {
      const cover = node.previousElementSibling?.querySelector('img')
      return node.getBoundingClientRect().top - (cover?.getBoundingClientRect().bottom ?? -Infinity)
    })
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThan(40)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('renders cross-page attachments when scrolling back from the last embedded picture', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-buffered-pictures-'))
  const pathname = path.join(directory, 'buffered-pictures.md')
  const picture = await readFile(path.join(__dirname, '../../build/icons/icon.png'))
  const image = (alt: string) => `![${alt}](data:image/png;base64,${picture.toString('base64')})`
  await writeFile(pathname, ['# Pictures', image('First picture'), image('Previous picture'), image('Last picture'), '## End'].join('\n\n'))
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component[data-large-file]')
    await expect(editor.locator('h1')).toContainText('Pictures')
    await editor.evaluate(node => (node as HTMLElement).focus({ preventScroll: true }))
    await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+End')
    await expect(editor.locator('h2')).toContainText('End')
    await expect(editor.getByRole('img', { name: 'Last picture', exact: true })).toBeVisible()
    await editor.hover()
    await page.mouse.wheel(0, -150)
    const previous = editor.locator('.mu-embedded-picture img[alt="Previous picture"]')
    await expect(previous).toBeAttached()
    expect(await editor.evaluate(node => /[\w+/]{150}/.test((node as HTMLElement).innerText))).toBe(false)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('fills the next viewport while a tall table still crosses the top of the screen', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-table-scroll-edge-'))
  const pathname = path.join(directory, 'table-scroll-edge.md')
  const sections = Array.from({ length: 260 }, (_, section) => {
    const rows = Array.from({ length: 32 }, (_, row) => `| Row ${row} | Observation ${section}-${row} |`).join('\n')
    return `## Survey ${section}\n\n| Site | Reading |\n| --- | --- |\n${rows}\n\n`
  })
  await writeFile(pathname, sections.join(''))
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    const table = editor.locator('table').first()
    await expect(table).toBeVisible()
    const next = editor.locator('h2').filter({ hasText: /Survey 1$/ })
    await expect(next).toHaveCount(0)
    const edge = await table.evaluate(node => {
      const viewport = node.closest('.editor-component')
      if (!viewport) throw new Error('Expected the table inside the viewport')
      return node.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom
    })
    expect(edge).toBeGreaterThan(100)
    await editor.hover()
    await page.mouse.wheel(0, edge - 70)
    await expect(next).toBeAttached()
    const position = await table.evaluate(node => {
      const viewport = node.closest('.editor-component')
      if (!viewport) throw new Error('Expected the table inside the viewport')
      const view = viewport.getBoundingClientRect()
      const bounds = node.getBoundingClientRect()
      return { top: bounds.top - view.top, bottom: bounds.bottom - view.bottom }
    })
    expect(position.top).toBeLessThan(0)
    expect(position.bottom).toBeCloseTo(70, -1)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('the scrollbar follows wheel and drag positions inside a fully mounted tall table', async() => {
  const sections = Array.from({ length: 8 }, (_, section) => {
    const rows = Array.from({ length: 32 }, (_, row) => `| Row ${section}-${row} | ${'Observation '.repeat(row % 4 + 1).trim()} |`)
    const layout = section === 0 ? '<!-- table-layout: row-min-heights="4:190" -->\n\n' : ''
    return `## Survey ${section}\n\n${layout}| Site | Reading |\n| --- | --- |\n${rows.join('\n')}\n\n`
  })
  const markdown = sections.join('')
  const { app, page } = await launchElectron([], { preferences: { language: 'en', autoSave: false } })
  try {
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, markdown)
    const editor = page.locator('.editor-component[data-virtual-document]')
    const table = editor.locator('figure.mu-table').first()
    const rows = table.locator('tr')
    await expect(rows).toHaveCount(33)
    const next = editor.locator('h2').filter({ hasText: /Survey 1$/ })
    await expect(next).toHaveCount(0)

    const control = page.locator('.large-file-scroll-control')
    const thumb = control.locator('.large-file-scroll-thumb')
    const thumbTop = () => thumb.evaluate(node => node.getBoundingClientRect().top)
    const rowTop = (index: number) => rows.nth(index).evaluate(row =>
      row.getBoundingClientRect().top - (row.closest('.editor-component')?.getBoundingClientRect().top ?? 0)
    )
    await editor.hover()
    await page.mouse.wheel(0, Math.ceil(await rowTop(2)) + 12)
    await expect.poll(() => rowTop(2)).toBeLessThan(0)
    const before = await thumbTop()
    await page.mouse.wheel(0, 100)
    await expect.poll(thumbTop).toBeGreaterThan(before + 2)
    const after = await thumbTop()
    await page.mouse.wheel(0, -100)
    await expect.poll(thumbTop).toBeLessThan(after - 2)
    await expect.poll(thumbTop).toBeCloseTo(before, 0)

    const start = markdown.indexOf('| Row 0-9 |')
    const end = markdown.indexOf('| Row 0-10 |')
    const track = await control.boundingBox()
    const handle = await thumb.boundingBox()
    if (!track || !handle) throw new Error('Expected the document scrollbar')
    const fraction = (start + end) / (2 * markdown.length)
    const x = track.x + track.width / 2
    const y = track.y + handle.height / 2 + fraction * (track.height - handle.height)
    await page.mouse.move(x, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => rowTop(10)).toBeLessThan(0)
    await expect.poll(() => rowTop(11)).toBeGreaterThan(0)

    await editor.hover()
    const beforeEdge = await thumbTop()
    const beforeEdgeRow = await rowTop(10)
    const edge = await rows.last().evaluate(row =>
      row.getBoundingClientRect().bottom - (row.closest('.editor-component')?.getBoundingClientRect().bottom ?? 0)
    )
    const distance = Math.max(50, Math.ceil(edge - 70))
    await page.mouse.wheel(0, distance)
    await expect(next).toBeAttached()
    await expect.poll(thumbTop).toBeGreaterThan(beforeEdge)
    await expect.poll(() => rowTop(10)).toBeCloseTo(beforeEdgeRow - distance, -1)

    await table.evaluate(node => {
      const block = Reflect.get(node, '__MUYA_BLOCK__') as { muya: Muya; insertRow(index: number): void }
      block.muya.transact(() => block.insertRow(10))
    })
    await expect(rows).toHaveCount(34)
    const afterEdit = await thumbTop()
    await page.mouse.wheel(0, 100)
    await expect.poll(thumbTop).toBeGreaterThan(afterEdit + 2)
  } finally {
    await app.close()
  }
})

test('dragging and wheeling advance through a clipped table in a short Markdown file', async() => {
  const rows = Array.from({ length: 190 }, (_, index) => `| ${index} | ${'山间清风'.repeat(6)} |`).join('\n')
  const markdown = `# Start\n\n| Number | Reading |\n| --- | --- |\n${rows}\n\n# After the table\n`
  const { app, page } = await launchWithMarkdown(markdown, { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    const table = editor.locator('table')
    await expect(table).toBeVisible()
    expect(await table.locator('tr').count()).toBeLessThan(190)
    const tail = editor.getByRole('heading', { name: 'After the table' })
    await expect(tail).toHaveCount(0)

    const control = page.locator('.large-file-scroll-control')
    const track = await control.boundingBox()
    const thumb = await control.locator('.large-file-scroll-thumb').boundingBox()
    if (!track || !thumb) throw new Error('Expected the document scrollbar')
    const x = track.x + track.width / 2
    const offset = thumb.height / 2
    const y = (fraction: number) => track.y + offset + (track.height - thumb.height) * fraction
    await page.mouse.move(x, thumb.y + offset)
    await page.mouse.down()
    await page.mouse.move(x, y(0.1), { steps: 5 })
    const top = () => editor.evaluate(node => node.scrollTop)
    await expect.poll(top).toBeGreaterThan(100)
    const earlier = await top()
    await page.mouse.move(x, y(0.22), { steps: 5 })
    await page.mouse.up()
    await expect.poll(top).toBeGreaterThan(earlier + 100)

    await editor.hover()
    const step = await editor.evaluate(node => Math.floor(node.clientHeight / 2))
    await expect.poll(async() => {
      if (await tail.count()) return true
      await page.mouse.wheel(0, step)
      return false
    }, { intervals: [80], timeout: 10000 }).toBe(true)
    await expect(table.locator('tr').last()).toContainText('189')
  } finally {
    await app.close()
  }
})

test('the wheel crosses a gap with no rendered scroll height in a buffered document', async() => {
  const markdown = '# Before the gap\n\n<!--\n' + ' '.repeat(5 * LARGE_FILE_PAGE_BYTES) + '\n-->\n\n' +
    '# After the gap\n\n' + 'A visible paragraph after the gap.\n\n'.repeat(12000)
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', editorLayout: 'wysiwyg', isHtmlEnabled: true, autoSave: false }
  })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    const before = editor.getByRole('heading', { name: 'Before the gap' })
    const after = editor.getByRole('heading', { name: 'After the gap' })
    await expect(before).toBeInViewport()
    await expect.poll(() => editor.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1)

    await editor.hover()
    await expect.poll(async() => {
      if (await after.count()) return true
      await page.mouse.wheel(0, 680)
      return false
    }, { intervals: [120], timeout: 5000 }).toBe(true)
    await expect(after).toBeInViewport()
  } finally {
    await app.close()
  }
})

test('the wheel continues past the last words of a clipped paragraph', async() => {
  const paragraph = Array.from({ length: 36 }, (_, index) =>
    `Reading line ${index + 1}. This paragraph belongs to the visible text in the 512 MiB Markdown test.`
  ).join('  \n')
  const markdown = Array.from({ length: 12 }, (_, index) => {
    const heading = index === 0 ? '# Scroll sample\n\n' : ''
    const section = `${heading}## Reading section ${index + 1}\n\n${paragraph}\n\n<!--\n`
    const end = '\n-->\n\n'
    return section + ' '.repeat(LARGE_FILE_PAGE_BYTES - section.length - end.length) + end
  }).join('')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', editorLayout: 'wysiwyg', theme: 'pine-ink', followSystemTheme: false, autoSave: false }
  })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    await expect(editor.getByRole('heading', { name: 'Reading section 1' })).toBeVisible()
    await editor.evaluate(element => {
      element.style.width = '802px'
      element.style.height = '574px'
    })
    await editor.hover()
    await expect.poll(async() => {
      const reached = await editor.evaluate(element => {
        const view = element.getBoundingClientRect()
        return Array.from(element.querySelectorAll('h2')).some(heading => {
          const bounds = heading.getBoundingClientRect()
          return heading.textContent?.includes('Reading section 3') && bounds.bottom > view.top && bounds.top < view.bottom
        })
      })
      if (reached) return true
      await page.mouse.wheel(0, 300)
      return false
    }, { intervals: [120], timeout: 8000 }).toBe(true)
  } finally {
    await app.close()
  }
})

for (const scenario of ['reading-position', 'blocked-wheel', 'reversed-wheel'] as const) test(`edge load handles ${scenario} scrolling`, async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-edge-scroll-'))
  const pathname = path.join(directory, 'edge-scroll.md')
  const paragraphs = Array.from({ length: 14000 }, (_, index) => `Paragraph ${index} has a visible scroll anchor.\n\n`)
  await writeFile(pathname, '# Start\n\n' + paragraphs.join(''))
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('p').first()).toContainText('Paragraph 0')
    await editor.locator('h1').click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edit')
    await expect(editor.locator('h1')).toContainText('Start edit')
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::context'
      const context = handlers.get(channel)
      if (!context) throw new Error('Missing viewport context reader')
      handlers.set(channel, async(...args) => {
        handlers.set(channel, context)
        await new Promise<void>(resolve => Reflect.set(globalThis, 'releaseEdgeContext', resolve))
        const result = await context(...args)
        Reflect.set(globalThis, 'edgeContextComplete', true)
        return result
      })
    })
    const read = () => editor.evaluate(el => {
      const viewport = el.getBoundingClientRect()
      const paragraphs = Array.from(el.querySelectorAll('p'))
      const visible = paragraphs.find(p => p.getBoundingClientRect().bottom > viewport.top + 30)
      return {
        top: el.scrollTop,
        edge: (paragraphs.at(-1)?.getBoundingClientRect().bottom ?? 0) - viewport.bottom,
        max: el.scrollHeight - el.clientHeight,
        height: el.clientHeight,
        anchor: Number(/Paragraph (\d+)/.exec(visible?.textContent ?? '')?.[1]),
        last: Number(/Paragraph (\d+)/.exec(paragraphs.at(-1)?.textContent ?? '')?.[1])
      }
    })
    const initial = await read()
    await editor.hover()
    await page.mouse.wheel(0, Math.min(initial.max, Math.max(1, initial.edge - Math.floor(initial.height * 0.18))))
    await expect.poll(() => app.evaluate(() => !!Reflect.get(globalThis, 'releaseEdgeContext'))).toBe(true)
    const before = await read()
    if (scenario === 'reading-position') {
      await page.mouse.wheel(0, (before.max - before.top) * 0.6)
      await expect.poll(async() => (await read()).anchor).toBeGreaterThan(before.anchor)
    } else {
      await editor.evaluate(element => { element.scrollTop = element.scrollHeight })
      const limit = await read()
      expect(Math.abs(limit.top - limit.max)).toBeLessThanOrEqual(1)
      await page.mouse.wheel(0, before.height * 0.4)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect((await read()).top).toBe(limit.top)
      if (scenario === 'reversed-wheel') {
        await page.mouse.wheel(0, -before.height * 0.15)
        await expect.poll(async() => (await read()).top).toBeLessThan(limit.top)
      }
    }
    const latest = await read()
    expect(latest.edge).toBeGreaterThanOrEqual(-48)
    await app.evaluate(() => Reflect.get(globalThis, 'releaseEdgeContext')())
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'edgeContextComplete'))).toBe(true)
    await expect.poll(async() => (await read()).last).toBeGreaterThan(initial.last)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    if (scenario === 'blocked-wheel') {
      await expect.poll(async() => (await read()).anchor).toBeGreaterThan(latest.anchor + 1)
    } else {
      await expect.poll(async() => Math.abs((await read()).anchor - latest.anchor)).toBeLessThanOrEqual(1)
      if (scenario === 'reading-position') expect((await read()).anchor).toBeGreaterThan(before.anchor)
    }
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('source scrollbar reuses the last page of a mounted window', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-seek-loaded-page-'))
  const pathname = path.join(directory, 'seek-loaded.md')
  const pageSize = 65536
  await writeFile(pathname, Array.from({ length: 6 }, (_, n) => {
    const title = `# Page ${n}\n\n`
    const line = 'Source text used for the mounted physical page. '.repeat(8) + '\n\n'
    const length = pageSize - title.length - 2
    return title + line.repeat(Math.floor(length / line.length)) + 'a'.repeat(length % line.length) + '\n\n'
  }).join(''))
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    await expect(page.locator('.editor-component h1')).toContainText('Page 0')
    await sendIpcToRenderer(app, 'mt::toggle-view-mode-entry', 'sourceCode')
    const source = page.locator('.source-code .CodeMirror')
    await expect(source).toBeVisible()
    const details = () => source.evaluate(el => {
      const cm = (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
      return { top: cm.getScrollInfo().top, text: cm.getValue().slice(0, 12), hasSecondPage: cm.getValue().includes('# Page 1') }
    })
    await expect.poll(async() => (await details()).hasSecondPage).toBe(true)
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::window'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing viewport reader')
      Reflect.set(globalThis, 'seekReadCount', 0)
      handlers.set(channel, (...args) => {
        if (args[2] === 1) Reflect.set(globalThis, 'seekReadCount', Reflect.get(globalThis, 'seekReadCount') + 1)
        return read(...args)
      })
    })
    await page.locator('.large-file-scrollbar').evaluate(el => {
      el.scrollTop = (1.01 / 6) * (el.scrollHeight - el.clientHeight)
    })
    await expect.poll(async() => (await details()).top).toBeGreaterThan(100)
    expect(await app.evaluate(() => Reflect.get(globalThis, 'seekReadCount'))).toBe(0)
    expect((await details()).text).toContain('# Page 0')
    await expect(page.locator('.document-seeking')).toBeHidden()
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('resizing split source at the end keeps the last line in view', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-source-end-'))
  const pathname = path.join(directory, 'source-end.md')
  await writeFile(pathname, '# Start\n\n' + 'A short paragraph for pagination.\n\n'.repeat(12000) +
    ('Long wrap words ending in the line. '.repeat(18) + '\n\n').repeat(35) + '# Last source marker\n')
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    await expect(page.locator('.editor-component h1')).toContainText('Start')
    await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'split' })
    const source = page.locator('.source-code .CodeMirror')
    await expect(source).toBeVisible()
    const read = () => source.evaluate(el => {
      const cm = (el as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
      const info = cm.getScrollInfo()
      return { width: info.clientWidth, gap: info.height - info.top - info.clientHeight, hasEnd: cm.getValue().includes('Last source marker') }
    })
    await page.locator('.large-file-scrollbar').evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect.poll(async() => (await read()).hasEnd).toBe(true)
    await expect.poll(async() => Math.abs((await read()).gap)).toBeLessThan(4)
    const before = await read()
    const divider = page.getByRole('separator')
    await divider.press('Home')
    await expect.poll(async() => (await read()).width).toBeLessThan(before.width - 50)
    await expect.poll(async() => Math.abs((await read()).gap)).toBeLessThan(4)
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Last source marker' })).toBeInViewport()
    await source.hover()
    await page.mouse.wheel(0, -280)
    await expect.poll(async() => (await read()).gap).toBeGreaterThan(100)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('the first scrollbar drag keeps showing its newest loading target while the pointer is held', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-cold-drag-'))
  const pathname = path.join(directory, 'cold-drag.md')
  await writeFile(pathname, '# Before any jump\n\n' + 'A paragraph with **formatting**.\n\n'.repeat(48000) + '# Latest drag target\n')
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const heading = page.locator('.editor-component h1')
    await expect(heading).toContainText('Before any jump')
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as {
        _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>
      })._invokeHandlers
      const channel = 'mt::large-file::window'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing viewport reader')
      const pending: Array<() => void> = []
      Object.assign(globalThis, { dragReads: pending })
      handlers.set(channel, async(...args) => {
        if (typeof args[2] === 'number' && args[2] > 0)
          await new Promise<void>(resolve => pending.push(resolve))
        return read(...args)
      })
    })
    const control = page.getByRole('scrollbar', { name: 'cold-drag.md' })
    const track = await control.boundingBox()
    const thumb = await control.locator('.large-file-scroll-thumb').boundingBox()
    if (!track || !thumb) throw new Error('The document scrollbar is hidden')
    const x = track.x + track.width / 2
    const indicator = page.locator('.document-seeking')
    await page.mouse.move(x, thumb.y + thumb.height / 2)
    await page.mouse.down()
    try {
      await page.mouse.move(x, track.y + track.height * 0.42)
      await expect(indicator).toBeVisible()
      await expect(indicator.getByText('Locating in document…', { exact: true })).toBeVisible()
      await expect(indicator.getByRole('button', { name: 'Cancel' })).toBeVisible()
      await expect(indicator).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      expect(await indicator.boundingBox()).toEqual(await page.locator('.document-body').boundingBox())
      await expect(heading).toContainText('Before any jump')
      await page.mouse.move(x, track.y + track.height - 1)
      await expect(control).toHaveAttribute('aria-valuenow', '100')
      const pending = () => app.evaluate(() => (globalThis as unknown as { dragReads: unknown[] }).dragReads.length)
      const release = () => app.evaluate(() => (globalThis as unknown as { dragReads: Array<() => void> }).dragReads.shift()?.())
      await expect.poll(pending).toBe(1)
      await release()
      await expect.poll(pending).toBe(1)
      await expect(indicator).toBeVisible()
      await expect(heading).toContainText('Before any jump')
      await release()
      await expect(heading).toContainText('Latest drag target')
      await expect(indicator).toBeHidden()
      await expect(control).toHaveAttribute('aria-valuenow', '100')
    } finally {
      await page.mouse.up()
    }
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a first drag straight to the end during split startup covers the content area until both panes load', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-early-drag-'))
  const pathname = path.join(directory, 'early-drag.md')
  await writeFile(pathname, '# First viewport\n\n' + 'A paragraph with **formatting**.\n\n'.repeat(36000) + '# Last viewport\n')
  const { app, page } = await launchElectron([], { preferences: { language: 'en', autoSave: false, editorLayout: 'split' } })
  try {
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as {
        _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>
      })._invokeHandlers
      const channel = 'mt::large-file::window'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing viewport reader')
      let releaseOpening = () => {}
      let releaseSeek = () => {}
      const opening = new Promise<void>(resolve => { releaseOpening = resolve })
      const seek = new Promise<void>(resolve => { releaseSeek = resolve })
      const gate = { releaseOpening, releaseSeek, seeking: false }
      Object.assign(globalThis, { earlyDragGate: gate })
      handlers.set(channel, async(...args) => {
        if (args[2] === 0) await opening
        else {
          gate.seeking = true
          await seek
        }
        return read(...args)
      })
    })
    await page.evaluate(file => window.electron.ipcRenderer.send('mt::open-file', file, { preview: false }), pathname)
    const content = page.locator('.document-body.split-view')
    await expect(page.getByRole('status').filter({ hasText: 'Opening early-drag.md' })).toBeVisible()
    const control = page.getByRole('scrollbar', { name: 'early-drag.md' })
    const track = await control.boundingBox()
    const thumb = await control.locator('.large-file-scroll-thumb').boundingBox()
    if (!track || !thumb) throw new Error('The document scrollbar is hidden')
    const x = track.x + track.width / 2
    await page.mouse.move(x, thumb.y + thumb.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, track.y + track.height - 1)
    await page.mouse.up()
    await expect(control).toHaveAttribute('aria-valuenow', '100')
    await app.evaluate(() => (globalThis as unknown as { earlyDragGate: { releaseOpening(): void } }).earlyDragGate.releaseOpening())
    const indicator = content.locator('.document-seeking')
    await expect(indicator.getByText('Locating in document…', { exact: true })).toBeVisible()
    await expect(indicator.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await expect(indicator).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    expect(await indicator.boundingBox()).toEqual(await content.boundingBox())
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { earlyDragGate: { seeking: boolean } }).earlyDragGate.seeking)).toBe(true)
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    await expect(preview.locator('h1')).toContainText('First viewport')
    await app.evaluate(() => (globalThis as unknown as { earlyDragGate: { releaseSeek(): void } }).earlyDragGate.releaseSeek())
    await expect(preview.locator('h1')).toContainText('Last viewport')
    await expect(content.locator('.CodeMirror-code')).toContainText('Last viewport')
    await expect(indicator).toBeHidden()
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a table continuation cannot leak a synthetic closing fence into the saved document', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-table-fence-'))
  const pathname = path.join(directory, 'table-fence.md')
  const pageSize = 65536
  const header = '| H | V |\n| --- | --- |\n'
  const cell = '| CellProbe | value |\n'
  const row = (length: number) => {
    const body = length - '|  | b |\n'.length
    return '| ' + 'tiny '.repeat(Math.floor(body / 5)) + 'x'.repeat(body % 5) + ' | b |\n'
  }
  const rows = (length: number) => row(1024).repeat(Math.floor(length / 1024)) + row(length % 1024)
  const original = header + rows(pageSize - header.length) + cell + rows(pageSize - cell.length - 1) + '\n' +
    '~~~txt\n  ~~\nFENCEANCHOR\n' + 'example code line\n'.repeat(9000) + '~~~\n\n# Tail marker\n'
  await writeFile(pathname, original)
  const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
  try {
    const editor = page.locator('.editor-component')
    await expect(editor.locator('table')).toBeVisible()
    await page.locator('.large-file-scrollbar').evaluate(el => {
      el.scrollTop = (2.000001 / 5) * (el.scrollHeight - el.clientHeight)
    })
    const code = editor.locator('.mu-codeblock-content')
    await expect(code).toContainText('FENCEANCHOR')
    const setCodeCaret = () => editor.evaluate(el => {
      const root = el.querySelector('.mu-container') as (HTMLElement & { __MUYA_BLOCK__: { muya: Muya } })
      const muya = root.__MUYA_BLOCK__.muya
      const markdown = muya.getMarkdown()
      if (!markdown.includes('CellProbe')) throw new Error('Expected the simulated table header in the editor document')
      const lines = markdown.split('\n')
      const line = lines.findIndex(text => text.trim() === '~~')
      el.focus({ preventScroll: true })
      const caret = { line, ch: lines[line].length }
      muya.setCursorByOffset({ anchor: caret, focus: caret })
    })
    await setCodeCaret()
    await page.keyboard.insertText('~')
    await expect(page.getByText('Move to the original fence marker to edit it.')).toBeVisible()
    await expect(code).toContainText(/~~\s+FENCEANCHOR/)
    await setCodeCaret()
    await page.keyboard.insertText('safe edit')
    await expect(code).toContainText('~~safe edit')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(pathname, 'utf8')).toBe(original.replace('  ~~\n', '  ~~safe edit\n'))
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a long table keeps its columns and mounts only nearby rows after a scrollbar jump', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-table-viewport-'))
  const pathname = path.join(directory, 'table.md')
  const rows = Array.from({ length: 16000 }, (_, i) => '| Record ' + i + ' | Value ' + i + ' |').join('\n')
  await writeFile(pathname, '| Label | Value |\n| :--- | ---: |\n' + rows + '\n\n# Tail\n')
  try {
    const { app, page } = await launchElectron([pathname], { preferences: { language: 'en', autoSave: false } })
    try {
      const editor = page.getByRole('textbox', { name: 'Document', exact: true })
      const table = editor.locator('table')
      await expect(table.getByText('Label', { exact: true })).toBeAttached()
      await expect(table).toContainText('Record 0')
      await page.locator('.large-file-scrollbar').evaluate(element => {
        element.scrollTop = 0.61 * (element.scrollHeight - element.clientHeight)
      })
      await expect(table).not.toContainText('Record 0')
      await expect(table).toContainText(/Record \d+/)
      await expect(table.getByText('Label', { exact: true })).toBeAttached()
      expect(await table.locator('tr').count()).toBeLessThan(132)
      const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control'
      await editor.press(`${shortcut}+End`)
      await expect(editor.locator('h1').filter({ hasText: 'Tail' })).toBeInViewport()
    } finally {
      await app.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
