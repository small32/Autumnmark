import { expect, test } from '@playwright/test'
import type * as FileSystem from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  clickMenuById,
  enterSourceMode,
  expectNoRendererErrors,
  exitSourceMode,
  getMarkdownContent,
  launchElectron,
  launchWithMarkdown,
  placeCaretInEditor,
  waitForMenuReady
} from './helpers'

const options = { preferences: { language: 'en', autoSave: false }, suppressErrorDialog: true }
const paragraphSelector = '.editor-component .mu-paragraph-content'

test('save roundtrip keeps three empty paragraphs on reopen', async() => {
  const first = await launchWithMarkdown('First\n\nSecond\n', options)
  const separator = '\n'.repeat(8)
  try {
    const paragraphs = first.page.locator(paragraphSelector)
    await paragraphs.first().click()
    await first.page.keyboard.press('End')
    for (let index = 0; index < 3; index++) await first.page.keyboard.press('Enter')
    await expect(paragraphs).toHaveText(['First', '', '', '', 'Second'])
    await clickMenuById(first.app, 'fileSaveMenuItem')
    await expect.poll(() => readFile(first.filePath, 'utf8')).toBe('First' + separator + 'Second\n')
    await expectNoRendererErrors(first.app)
  } finally {
    await first.app.close()
  }

  const reopened = await launchElectron([first.filePath], options)
  try {
    await waitForMenuReady(reopened.app)
    const paragraphs = reopened.page.locator(paragraphSelector)
    await expect(paragraphs).toHaveText(['First', '', '', '', 'Second'])
    await paragraphs.first().click()
    await reopened.page.keyboard.press('End')
    await reopened.page.keyboard.insertText(' edited')
    await clickMenuById(reopened.app, 'fileSaveMenuItem')
    await expect.poll(() => readFile(first.filePath, 'utf8')).toBe('First edited' + separator + 'Second\n')
    await expectNoRendererErrors(reopened.app)
  } finally {
    await reopened.app.close()
  }
})

test('save roundtrip keeps empty paragraphs beside headings, tables and code blocks', async() => {
  const blocks = ['# Heading', '| Name |\n| ---- |\n| Cell |', '~~~text\nCode\n~~~', 'After']
  const separator = '\n\n\n'
  const markdown = ['Before', ...blocks].join(separator) + '\n'
  const edited = ['Before edited', ...blocks].join(separator) + '\n'
  const paragraphs = ['Before', '', '', '', '', 'After']
  const first = await launchWithMarkdown(markdown, options)
  try {
    const rendered = first.page.locator(paragraphSelector)
    await expect(rendered).toHaveText(paragraphs)
    expect(await getMarkdownContent(first.page, first.app)).toBe(markdown)
    await expect(rendered).toHaveText(paragraphs)
    await rendered.first().click()
    await first.page.keyboard.press('End')
    await first.page.keyboard.insertText(' edited')
    await clickMenuById(first.app, 'fileSaveMenuItem')
    await expect.poll(() => readFile(first.filePath, 'utf8')).toBe(edited)
    await expectNoRendererErrors(first.app)
  } finally {
    await first.app.close()
  }

  const reopened = await launchElectron([first.filePath], options)
  try {
    await waitForMenuReady(reopened.app)
    await expect(reopened.page.locator(paragraphSelector)).toHaveText(['Before edited', ...paragraphs.slice(1)])
    await expectNoRendererErrors(reopened.app)
  } finally {
    await reopened.app.close()
  }
})

for (const { count, newline } of [{ count: 1, newline: '\n' }, { count: 2, newline: '\r\n' }, { count: 6, newline: '\n' }]) {
  test('reopening a saved document restores ' + count + ' trailing empty paragraphs', async() => {
    const options = { preferences: { autoSave: false } }
    const first = await launchWithMarkdown('Last paragraph' + newline, options)
    const paragraphs = '.editor-component .mu-paragraph-content'
    const empty = Array<string>(count).fill('')
    const ending = newline.repeat(1 + count * 2)
    try {
      await expect(first.page.locator(paragraphs)).toHaveText(['Last paragraph'])
      await placeCaretInEditor(first.page)
      for (let index = 0; index < count; index++) await first.page.keyboard.press('Enter')
      await expect(first.page.locator(paragraphs)).toHaveText(['Last paragraph', ...empty])
      await clickMenuById(first.app, 'fileSaveMenuItem')
      await expect.poll(() => readFile(first.filePath, 'utf8')).toBe('Last paragraph' + ending)
    } finally {
      await first.app.close()
    }

    const reopened = await launchElectron([first.filePath], options)
    try {
      await expect(reopened.page.locator(paragraphs)).toHaveText(['Last paragraph', ...empty])
      await placeCaretInEditor(reopened.page)
      await reopened.page.keyboard.insertText(' edited')
      await clickMenuById(reopened.app, 'fileSaveMenuItem')
      await expect.poll(() => readFile(first.filePath, 'utf8')).toBe('Last paragraph edited' + ending)
      await enterSourceMode(reopened.page, reopened.app)
      await exitSourceMode(reopened.page, reopened.app)
      await expect(reopened.page.locator(paragraphs)).toHaveText(['Last paragraph edited', ...empty])
    } finally {
      await reopened.app.close()
    }
  })
}

test('opening Markdown restores leading empty paragraphs and entirely blank documents', async() => {
  const cases = [
    { markdown: '\n\n\n\nFirst paragraph\n', expected: ['', '', 'First paragraph'] },
    { markdown: '\n\n\n\n\n', expected: ['', '', ''] }
  ]
  for (const { markdown, expected } of cases) {
    const { app, page } = await launchWithMarkdown(markdown, { preferences: { autoSave: false } })
    try {
      const paragraphs = page.locator('.editor-component .mu-paragraph-content')
      await expect(paragraphs).toHaveText(expected)
      expect(await getMarkdownContent(page, app)).toBe(markdown)
      await expect(paragraphs).toHaveText(expected)
    } finally {
      await app.close()
    }
  }
})

test('save roundtrip waits for the save before classifying a watched write', async() => {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-watched-save-'))
  const pathname = path.join(directory, 'document.md')
  const { app, page } = await launchElectron([pathname], {
    ...options,
    preferences: { ...options.preferences, watcherUsePolling: true }
  })
  const diskText = () => readFile(pathname, 'utf8').catch(() => '')
  const dirtyTabs = page.locator('.editor-tabs li.unsaved')
  const notification = page.locator('.editor-notifications .msg')

  try {
    await waitForMenuReady(app)
    const paragraph = page.locator(paragraphSelector).first()
    await paragraph.click()
    await page.keyboard.insertText('First')
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(diskText).toContain('First')
    await expect(dirtyTabs).toHaveCount(0)

    await app.evaluate((_electron, targetPath) => {
      const fs = process.getBuiltinModule('fs') as typeof FileSystem
      const rename = fs.rename
      fs.rename = ((source, destination, callback) => {
        rename(source, destination, (error) => {
          if (error || String(destination).toLowerCase() !== targetPath.toLowerCase()) callback(error)
          else setTimeout(() => callback(null), 2600)
        })
      }) as typeof rename
    }, pathname)

    await paragraph.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' saved')
    await expect(dirtyTabs).toHaveCount(1)
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(diskText).toContain('First saved')
    await expect(dirtyTabs).toHaveCount(0)
    await expect(notification).toHaveCount(0)

    await paragraph.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' local')
    await expect(dirtyTabs).toHaveCount(1)
    await writeFile(pathname, 'External update')
    await expect(notification).toContainText('Do you want to reload it?')
    await expect(paragraph).toHaveText('First saved local')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})
