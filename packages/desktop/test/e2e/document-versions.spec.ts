import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { enterSourceMode, getMarkdownContent, launchWithMarkdown, sendIpcToRenderer, setSourceMarkdown } from './helpers'

for (const source of [false, true]) {
  test('restoring protects unsaved edits and is undoable in ' + (source ? 'source mode' : 'Muya'), async() => {
    const { app, page, filePath } = await launchWithMarkdown('Original\r\n', {
      preferences: { language: 'en', autoSave: false },
      windowLayout: { showSideBar: true, showTabBar: true }
    })
    try {
      await setSourceMarkdown(page, app, 'Saved\n')
      await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
      await expect.poll(async() => (await readFile(filePath, 'utf8')).trim()).toBe('Saved')
      await setSourceMarkdown(page, app, 'Unsaved\n')
      if (source) await enterSourceMode(page, app)
      const button = page.locator('.sidebar-footer').getByRole('button', { name: 'History', exact: true })
      const history = page.getByRole('dialog', { name: 'Version history' })
      await button.click()
      await expect(history).toContainText('Before first save')
      await history.getByRole('button', { name: /Before first save/ }).click()
      await expect(history.locator('pre')).toHaveText('Original')
      await history.getByRole('button', { name: /Compare with current/ }).click()
      await expect(history.locator('pre')).toContainText('- Unsaved')
      await history.getByRole('button', { name: 'Restore', exact: true }).click()
      await history.getByRole('button', { name: 'Confirm restore' }).click()
      await expect(history).toBeHidden()
      const content = page.locator(source ? '.source-code .CodeMirror-code' : '.mu-container .mu-paragraph').first()
      await expect(content).toContainText('Original')
      await content.click()
      await page.keyboard.press('ControlOrMeta+z')
      await expect(content).toContainText('Unsaved')
      await button.click()
      await expect(history.getByRole('button', { name: /Before restore/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(history.locator('pre')).toHaveText('Unsaved')
      await history.getByRole('button', { name: 'Open a copy' }).click()
      await expect(history).toBeHidden()
      await expect.poll(() => getMarkdownContent(page, app)).toContain('Unsaved')
      expect((await readFile(filePath, 'utf8')).trim()).toBe('Saved')
    } finally { await app.close() }
  })
}

test('automatic saves are promoted by manual confirmation and disabling history keeps prior versions', async() => {
  const { app, page, filePath } = await launchWithMarkdown('First\n', {
    preferences: { language: 'en', autoSave: true, autoSaveDelay: 1000 },
    windowLayout: { showSideBar: true }
  })
  try {
    const dir = await app.evaluate(({ app }) => app.getPath('userData'))
    const kinds = async() => {
      const index = JSON.parse(await readFile(join(dir, 'document-history', 'index.json'), 'utf8'))
      return Object.values<{ versions: { kind: string }[] }>(index).flatMap(item => item.versions.map(v => v.kind))
    }
    await setSourceMarkdown(page, app, 'Second\n')
    await expect.poll(kinds).toEqual(['baseline', 'auto'])
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(kinds).toEqual(['baseline', 'manual'])
    const opened = app.waitForEvent('window')
    await page.evaluate(() => window.electron.ipcRenderer.send('mt::open-setting-window'))
    const settings = await opened
    const toggle = settings.locator('#setting-documentHistoryEnabled .el-switch')
    await expect(toggle).toHaveClass(/is-checked/)
    await toggle.click()
    await expect(toggle).not.toHaveClass(/is-checked/)
    await page.bringToFront()
    await page.locator('.mu-container .mu-paragraph').first().click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edit')
    await expect.poll(async() => (await readFile(filePath, 'utf8')).trim()).toBe('Second edit')
    await page.locator('.sidebar-footer').getByRole('button', { name: 'History', exact: true }).click()
    const history = page.getByRole('dialog', { name: 'Version history' })
    await expect(history.locator('pre')).toHaveText('Second')
    await expect(history.getByRole('button', { name: 'Restore', exact: true })).toBeDisabled()
    await history.getByRole('button', { name: 'Close', exact: true }).click()
    expect(await kinds()).toEqual(['baseline', 'manual'])
    await settings.getByRole('button', { name: 'Clear all versions', exact: true }).click()
    expect(await kinds()).toEqual(['baseline', 'manual'])
    await settings.getByRole('dialog').getByRole('button', { name: 'Clear all versions', exact: true }).click()
    await expect.poll(kinds).toEqual([])
  } finally { await app.close() }
})

test('cancelled and failed Save As operations leave history untouched', async() => {
  const { app, page, filePath } = await launchWithMarkdown('Original\n', {
    preferences: { language: 'en', autoSave: false }, windowLayout: { showSideBar: true }
  })
  try {
    await setSourceMarkdown(page, app, 'Changed\n')
    await app.evaluate(({ dialog }, file) => {
      const state = Object.assign(dialog, { saveAsCalls: 0 })
      dialog.showSaveDialog = async() => {
        state.saveAsCalls++
        return { canceled: state.saveAsCalls === 1, filePath: file }
      }
    }, join(filePath, 'missing', 'invalid.md'))
    for (const count of [1, 2]) {
      await sendIpcToRenderer(app, 'mt::editor-ask-file-save-as')
      await expect.poll(() => app.evaluate(({ dialog }) => Reflect.get(dialog, 'saveAsCalls'))).toBe(count)
    }
    await page.locator('.sidebar-footer').getByRole('button', { name: 'History', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Version history' })).toContainText('No saved versions')
    const dir = await app.evaluate(({ app }) => app.getPath('userData'))
    expect(JSON.parse(await readFile(join(dir, 'document-history', 'index.json'), 'utf8'))).toEqual({})
    expect(await readFile(filePath, 'utf8')).toBe('Original\n')
  } finally { await app.close() }
})

test('partial viewports cannot replace a fragment with a full version', async() => {
  const original = 'First\n\n' + 'A paragraph for the next page.\n\n'.repeat(25000)
  const { app, page, filePath } = await launchWithMarkdown(original, {
    preferences: { language: 'en', autoSave: false }, windowLayout: { showSideBar: true }
  })
  try {
    const first = page.locator('.mu-container .mu-paragraph').first()
    await first.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edit')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(async() => (await readFile(filePath, 'utf8')).startsWith('First edit')).toBe(true)
    await page.locator('.sidebar-footer').getByRole('button', { name: 'History', exact: true }).click()
    const history = page.getByRole('dialog', { name: 'Version history' })
    await expect(history.getByRole('button', { name: 'Restore', exact: true })).toBeDisabled()
    await expect(history.getByRole('button', { name: 'Open a copy' })).toBeEnabled()
    expect(await history.locator('pre').textContent()).toBe(original.replace('First', 'First edit'))
  } finally { await app.close() }
})
