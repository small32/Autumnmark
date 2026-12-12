import { expect, test } from '@playwright/test'
import type * as CodeMirror from '@/codeMirror'
import { randomFillSync } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { LARGE_FILE_PAGE_BYTES, LARGE_FILE_RECOVERY_CHARS } from '../../src/shared/largeFile'
import { launchElectron, launchWithMarkdown, sendIpcToRenderer } from './helpers'

const preferences = { language: 'en', autoSave: false, autoGuessEncoding: false }

for (const offset of [-1, 0, 1]) test(`source edit at disk page boundary offset ${offset} saves and undoes without relocating text`, async() => {
  const heading = '# Before boundary\r\n\r\n'
  const line = 'Text before the physical boundary.\r\n\r\n'
  const fullLines = line.repeat(Math.floor((LARGE_FILE_PAGE_BYTES - heading.length - 4) / line.length))
  const padding = 'x'.repeat(LARGE_FILE_PAGE_BYTES - heading.length - fullLines.length - 4)
  const first = heading + fullLines + padding + '\r\n\r\n'
  const original = first + '# After boundary\r\n\r\nExisting text.\r\n'
  const rawOffset = offset === -1 ? first.length - 2 : first.length + offset
  const insert = '中文😀'
  const expected = original.slice(0, rawOffset) + insert + original.slice(rawOffset)
  const { app, page, filePath } = await launchWithMarkdown(original, {
    preferences: { ...preferences, endOfLine: 'crlf' }
  })
  try {
    await expect(page.locator('.editor-component h1').first()).toContainText('Before boundary')
    await sendIpcToRenderer(app, 'mt::toggle-view-mode-entry', 'sourceCode')
    const source = page.locator('.source-code .CodeMirror')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Before boundary' }).first()).toBeAttached()
    const clipboardOffset = original.slice(0, rawOffset).replace(/\r\n/g, '\n').length
    await source.evaluate((element, { clipboardOffset, insert }) => {
      const editor = (element as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!editor) throw new Error('Missing source editor')
      const position = editor.posFromIndex(clipboardOffset)
      editor.replaceRange(insert, position, position, '+input')
    }, { clipboardOffset, insert })
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(filePath, 'utf8')).toBe(expected)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(filePath, 'utf8')).toBe(original)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => await readFile(filePath, 'utf8')).toBe(expected)
    if (offset === 0) {
      const reopened = await launchElectron([filePath], { preferences })
      try {
        await expect(reopened.page.locator('.editor-component h1').first()).toContainText('Before boundary')
        await sendIpcToRenderer(reopened.app, 'mt::toggle-view-mode-entry', 'sourceCode')
        const reopenedSource = reopened.page.locator('.source-code .CodeMirror')
        await expect.poll(() => reopenedSource.evaluate(element =>
          (element as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror?.getValue()
        )).toBe(expected.replace(/\r\n/g, '\n'))
      } finally {
        await reopened.app.close()
      }
    }
  } finally {
    await app.close()
  }
})

test('a 730 KiB rich-text paste fits in a disk-backed editing window and survives saving', async() => {
  const original = '# Paste here\n\nExisting final text.\n'
  const paragraph = 'A paragraph of clipboard text. '.repeat(17).trimEnd()
  const body = (paragraph + '\n\n').repeat(Math.ceil((730 * 1024) / (paragraph.length + 2)))
  const insertion = '# Pasted start\n\n' + body + '# Pasted end\n'
  const { app, page, filePath } = await launchWithMarkdown(original, { preferences: { ...preferences, endOfLine: 'lf' } })
  try {
    const editor = page.locator('.editor-component')
    await editor.locator('h1').filter({ hasText: 'Paste here' }).click()
    await page.keyboard.press('End')
    await editor.evaluate((element, text) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, '\n\n' + insertion)
    await expect(editor.locator('h1').filter({ hasText: 'Pasted start' })).toBeVisible()
    const drafts = await app.evaluate(({ app }) => app.getPath('userData'))
    const archives = await readdir(path.join(drafts, 'buffered-edit-history'), { recursive: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    expect(archives.filter(name => name.endsWith('.md'))).toEqual([])
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => {
      const text = await readFile(filePath, 'utf8')
      return text.includes(body) && text.includes('# Pasted end\n') && text.includes('Existing final text.')
    }).toBe(true)
  } finally {
    await app.close()
  }
})

test('a single oversized source edit on a saved file reports the recovery draft limit', async() => {
  const original = '# Saved file\n'
  const { app, page, filePath } = await launchWithMarkdown(original, { preferences })
  try {
    await expect(page.locator('.editor-component h1')).toContainText('Saved file')
    await sendIpcToRenderer(app, 'mt::toggle-view-mode-entry', 'sourceCode')
    const source = page.locator('.source-code .CodeMirror')
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Saved file' }).first()).toBeAttached()
    await source.evaluate((element, limit) => {
      const editor = (element as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!editor) throw new Error('Missing source editor')
      const line = 'A paragraph for the recovery draft limit.\n\n'
      editor.replaceRange(line.repeat(Math.ceil(limit / line.length) + 1), { line: 1, ch: 0 }, undefined, '+input')
    }, LARGE_FILE_RECOVERY_CHARS)
    await expect(page.getByText('This change is too large to store in a recovery draft.', { exact: false })).toBeVisible()
    await expect.poll(() => readFile(filePath, 'utf8')).toBe(original)
  } finally {
    await app.close()
  }
})

function pngChunk(type: string, bytes: Buffer): Buffer {
  const name = Buffer.from(type)
  const length = Buffer.alloc(4)
  const checksum = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  checksum.writeUInt32BE(crc32(bytes, crc32(name)))
  return Buffer.concat([length, name, bytes, checksum])
}

function largePng(): Buffer {
  const width = 2048
  const height = 1536
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const stride = width * 3 + 1
  const pixels = randomFillSync(Buffer.alloc(stride * height))
  for (let row = 0; row < height; row++) pixels[row * stride] = 0
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels, { level: 1 })), pngChunk('IEND', Buffer.alloc(0))
  ])
}

test('a cross-page 9 MiB PNG decodes and retains its exact payload after editing beside it', async() => {
  test.setTimeout(60000)
  const image = largePng()
  const source = '# Before image\n\n![Large picture](data:image/png;base64,' + image.toString('base64') + ')\n\n' +
    '> Immediately after the image.\n\n' + 'Following paragraph.\n\n'.repeat(14000)
  const { app, page, filePath } = await launchWithMarkdown(source, { preferences: { ...preferences, endOfLine: 'lf' } })
  try {
    const editor = page.locator('.editor-component')
    const heading = editor.locator('h1').filter({ hasText: 'Before image' })
    const picture = editor.locator('img[alt="Large picture"]')
    await expect(picture).toBeAttached({ timeout: 20000 })
    await expect.poll(() => picture.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(2048)
    await expect(editor.getByText('Immediately after the image.', { exact: true })).toBeAttached()
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edited')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(filePath, 'utf8')) === source.replace('Before image', 'Before image edited')).toBe(true)
  } finally {
    await app.close()
  }
})
