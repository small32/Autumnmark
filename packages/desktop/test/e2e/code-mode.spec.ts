import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { clickMenuById, launchElectron, launchWithMarkdown } from './helpers'

test('keeps code literal across split Markdown and cached code tabs', async() => {
  const typescript = test.info().outputPath('demo.TS')
  const yaml = test.info().outputPath('settings.yml')
  const text = 'const value: string = "![icon](data:image/png;base64,AAAA)"\r\n\t// keep spaces  \r\n'
  writeFileSync(typescript, text)
  writeFileSync(yaml, 'enabled: true\n')
  const { app, page } = await launchWithMarkdown('# Hello', {
    preferences: { language: 'en', editorLayout: 'split', autoSave: false },
    windowLayout: { showTabBar: true }
  })
  try {
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    const source = page.locator('.source-code .CodeMirror')
    await expect(preview).toBeVisible()
    await page.evaluate(file => window.electron.ipcRenderer.send('mt::window::drop', [file]), typescript)
    await expect(source.locator('.cm-keyword').first()).toHaveText('const')
    await expect(preview).toHaveCount(0)
    await expect(source).toHaveCount(1)
    await expect(page.locator('.top-format-toolbar, .embedded-image-chip')).toHaveCount(0)
    await source.locator('.cm-content').click()
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.insertText('// added\n')
    await page.evaluate(file => window.electron.ipcRenderer.send('mt::window::drop', [file]), yaml)
    await expect(source.locator('.cm-atom')).toHaveText('enabled')
    await page.locator('.tabs-container > li', { hasText: 'note.md' }).click()
    await expect(preview.getByRole('heading', { name: 'Hello' })).toBeVisible()
    await page.locator('.tabs-container > li', { hasText: 'demo.TS' }).click()
    await expect(source.locator('.cm-keyword').first()).toHaveText('const')
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFileSync(typescript, 'utf8')).toBe('// added\r\n' + text)
  } finally {
    await app.close()
  }
})

test('updates the parser in place when Save As changes the extension', async() => {
  const original = test.info().outputPath('demo.py')
  const saved = test.info().outputPath('demo.json')
  writeFileSync(original, '{"key": true}\n')
  const { app, page } = await launchElectron([original])
  try {
    const source = page.locator('.source-code .CodeMirror')
    await expect(source.locator('.cm-string')).toHaveText('"key"')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async() => ({ canceled: false, filePath })
    }, saved)
    await clickMenuById(app, 'fileSaveAsMenuItem')
    await expect(source.locator('.cm-property')).toHaveText('"key"')
    expect(readFileSync(saved, 'utf8')).toBe('{"key": true}\n')
  } finally {
    await app.close()
  }
})
