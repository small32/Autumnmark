import { expect, test } from '@playwright/test'
import { truncate, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  LARGE_FILE_CLIPBOARD_MAX_UNITS, LARGE_FILE_PDF_MAX_BYTES, LARGE_FILE_REPLACE_BLOCK_MAX_UNITS,
  LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES
} from '../../src/shared/largeFile'
import { launchWithMarkdown, sendIpcToRenderer } from './helpers'

const pagedMarkdown = '# Beginning here\n\n' + 'A paragraph on the way to the end.\n\n'.repeat(23000) + '# Offscreen tail\n'
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

async function openPagedMarkdown(markdown: string, sizeBytes?: number) {
  const { app, page, filePath } = await launchWithMarkdown('# Fixture\n', {
    preferences: { language: 'en', autoSave: false, autoGuessEncoding: false }
  })
  try {
    const pathname = path.join(path.dirname(filePath), 'paged.md')
    await writeFile(pathname, markdown)
    if (sizeBytes !== undefined) await truncate(pathname, sizeBytes)
    await page.evaluate(file => window.electron.ipcRenderer.send('mt::open-file', file, { preview: false }), pathname)
    const editor = page.locator('.editor-component[data-virtual-document]')
    await expect(editor.locator('h1')).toContainText('Beginning here')
    return { app, page, editor, pathname }
  } catch (error) {
    await app.close()
    throw error
  }
}

test('paged export, statistics and clipboard commands use the full document state', async() => {
  const { app, page, editor, pathname } = await openPagedMarkdown(pagedMarkdown)
  try {
    const recents = await page.evaluate(() => window.electron.ipcRenderer.invoke('mt::get-recently-used-documents'))
    expect(recents).toContainEqual(expect.objectContaining({ pathname }))
    await app.evaluate(({ clipboard, dialog, ipcMain }) => {
      dialog.showSaveDialog = async() => ({ canceled: true, filePath: '' })
      ipcMain.on('mt::response-pandoc-export', (_event, payload) => {
        Reflect.set(globalThis, 'pagedExportMarkdown', payload.markdown)
      })
      Reflect.set(globalThis, 'pagedClipboardWrites', 0)
      clipboard.writeText = async() => { Reflect.set(globalThis, 'pagedClipboardWrites', 1) }
    })
    await expect(page.locator('.document-statistics-trigger')).toHaveText('Full document statistics unavailable')
    const heading = editor.locator('h1').first()
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edited')
    await expect(heading).toContainText('Beginning here edited')
    await sendIpcToRenderer(app, 'mt::export-with-pandoc', 'docx')
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'pagedExportMarkdown'))).toBe(
      pagedMarkdown.replace('# Beginning here\n', '# Beginning here edited\n')
    )

    await page.keyboard.press(modifier + '+a')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'copyAsHtml')
    const dialog = page.locator('.el-message-box')
    await expect(dialog).toContainText('Formatted copy is unavailable')
    expect(await app.evaluate(() => Reflect.get(globalThis, 'pagedClipboardWrites'))).toBe(0)
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(dialog).toBeHidden()

    await heading.click()
    const canceled = await editor.evaluate((element, maxUnits) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', 'x'.repeat(maxUnits + 1))
      return !element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, LARGE_FILE_CLIPBOARD_MAX_UNITS)
    expect(canceled).toBe(true)
    await expect(dialog).toContainText('exceeds the 32 MiB paste limit')
    await expect(heading).toContainText('Beginning here edited')
  } finally {
    await app.close()
  }
})

test('oversized PDF export stops before the file dialog and pagination', async() => {
  const { app, page, pathname } = await openPagedMarkdown(pagedMarkdown, LARGE_FILE_PDF_MAX_BYTES + 1)
  try {
    await app.evaluate(({ app, dialog }) => {
      dialog.showMessageBox = async(windowOrOptions, options?: Electron.MessageBoxOptions) => {
        const request = options ?? windowOrOptions as Electron.MessageBoxOptions
        Reflect.set(globalThis, 'pagedPdfWarning', request.message)
        return { response: 0, checkboxChecked: false }
      }
      dialog.showSaveDialog = async() => {
        Reflect.set(globalThis, 'pagedPdfSaveDialog', true)
        return { canceled: true, filePath: '' }
      }
      app.on('browser-window-created', () => { Reflect.set(globalThis, 'pagedPdfWindow', true) })
    })
    const id = await page.locator('.document-body').getAttribute('data-document-id')
    if (!id) throw new Error('Expected the paged document ID')
    await page.evaluate(({ id, pathname }) => {
      window.electron.ipcRenderer.invoke('mt::response-export', {
        type: 'pdf', title: 'Paged document', filename: 'paged.md', pathname, content: '',
        pageOptions: {}, bufferedPdf: { documentId: id, draft: '', options: {}, engineOptions: {} }
      })
    }, { id, pathname })
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'pagedPdfWarning'))).toContain('32 MiB')
    expect(await app.evaluate(() => Reflect.get(globalThis, 'pagedPdfSaveDialog'))).toBeUndefined()
    expect(await app.evaluate(() => Reflect.get(globalThis, 'pagedPdfWindow'))).toBeUndefined()
  } finally {
    await app.close()
  }
})

test('canceling a cold jump to the end retains the current viewport', async() => {
  const { app, page, editor } = await openPagedMarkdown(pagedMarkdown)
  try {
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const read = handlers.get('mt::large-file::context')
      const cancel = handlers.get('mt::large-file::cancel-context')
      if (!read || !cancel) throw new Error('Missing Markdown context handlers')
      handlers.set('mt::large-file::context', async(...args) => {
        handlers.set('mt::large-file::context', read)
        await new Promise<void>(resolve => { Reflect.set(globalThis, 'releasePagedJump', resolve) })
        const result = await read(...args)
        Reflect.set(globalThis, 'pagedJumpFinished', true)
        return result
      })
      handlers.set('mt::large-file::cancel-context', async(...args) => {
        Reflect.set(globalThis, 'pagedJumpCanceled', true)
        return cancel(...args)
      })
    })
    const heading = editor.locator('h1').first()
    await heading.click()
    await page.keyboard.press(modifier + '+End')
    const seeking = page.locator('.document-seeking')
    await expect(seeking).toBeVisible()
    await expect.poll(() => app.evaluate(() => typeof Reflect.get(globalThis, 'releasePagedJump'))).toBe('function')
    await seeking.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(seeking).toBeHidden()
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'pagedJumpCanceled'))).toBe(true)
    await app.evaluate(() => Reflect.get(globalThis, 'releasePagedJump')())
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'pagedJumpFinished'))).toBe(true)
    await expect(heading).toContainText('Beginning here')
    await expect(editor.locator('h1').filter({ hasText: 'Offscreen tail' })).toHaveCount(0)
    await editor.press(modifier + '+End')
    await expect(editor.locator('h1').filter({ hasText: 'Offscreen tail' })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('opening an oversized document with an unsupported encoding reports the file limit', async() => {
  const { app, page, editor, pathname } = await openPagedMarkdown(pagedMarkdown)
  try {
    const unsupported = path.join(path.dirname(pathname), 'unsupported.md')
    await writeFile(unsupported, Buffer.from([0xff]))
    await truncate(unsupported, LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES + 1)
    await page.evaluate(file => window.electron.ipcRenderer.send('mt::open-file', file, { preview: false }), unsupported)
    await expect(page.getByText('The document is too large to load without paging.', { exact: false })).toBeVisible()
    await expect(editor.locator('h1')).toContainText('Beginning here')
  } finally {
    await app.close()
  }
})

test('Replace All rejects a giant Markdown block before committing earlier matches', async() => {
  test.setTimeout(60000)
  const markdown = '# Beginning here\n\nFind this needle first.\n\n' +
    'x'.repeat(LARGE_FILE_REPLACE_BLOCK_MAX_UNITS + 1) + '\n\n# Offscreen tail\n'
  const { app, page, editor } = await openPagedMarkdown(markdown)
  try {
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'replace')
    const search = page.locator('.search-bar')
    await search.locator('input[type="text"]').first().fill('needle')
    await search.locator('input[type="text"]').last().fill('replacement')
    await search.getByRole('button', { name: 'Replace All', exact: true }).click()
    await expect(page.getByText('A Markdown block is too large for Replace All.', { exact: false })).toBeVisible({ timeout: 30000 })
    await expect(editor).toContainText('Find this needle first.')
  } finally {
    await app.close()
  }
})
