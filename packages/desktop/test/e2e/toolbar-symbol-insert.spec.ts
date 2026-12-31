import { expect, test } from '@playwright/test'
import type { Editor } from '@/codeMirror'
import { enterSourceMode, expectNoRendererErrors, getMarkdownContent, launchWithMarkdown } from './helpers'

test('customizing the toolbar removes, restores and reorders symbols', async() => {
  const { app, page } = await launchWithMarkdown('Note\n', { preferences: { language: 'en', showTopFormatToolbar: true } })
  try {
    await page.locator('.top-format-fold').click()
    const open = page.locator('.customize-toolbar')
    const dialog = page.locator('dialog.toolbar-settings')
    const symbols = dialog.getByRole('checkbox', { name: 'Emoji and symbols' })
    const rows = dialog.locator('section > div')
    await open.click()
    const original = await rows.allTextContents()
    await symbols.uncheck()
    await dialog.locator('footer button').click()
    await expect(page.locator('.mark-symbols')).toHaveCount(0)
    await open.click()
    await symbols.check()
    await expect(symbols).toBeChecked()
    const checked = rows.filter({ has: page.locator('input:checked') })
    await expect(checked.last()).toContainText('Emoji and symbols')
    await checked.last().locator('button').first().click()
    await expect(checked.last()).not.toContainText('Emoji and symbols')
    await dialog.locator('header button').click()
    await expect.poll(() => rows.allTextContents()).toEqual(original)
    await dialog.locator('footer button').click()
    await expect(page.locator('.mark-symbols')).toBeVisible()
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

for (const source of [false, true]) {
  test(`symbol search replaces the selection in ${source ? 'source' : 'Muya'} and supports undo`, async() => {
    const { app, page } = await launchWithMarkdown('Replace\n', {
      preferences: { language: 'en', showTopFormatToolbar: true, autoSave: false }
    })
    try {
      if (source) await enterSourceMode(page, app)
      await page.locator('.top-format-fold').click()
      const content = page.locator(source ? '.source-code .CodeMirror' : '.editor-component .mu-paragraph-content').first()
      await content.click()
      if (source) {
        await content.evaluate(element => {
          const cm = (element as HTMLElement & { CodeMirror: Editor }).CodeMirror
          cm.focus()
          cm.setSelection(cm.posFromIndex(0), cm.posFromIndex('Replace'.length))
        })
      } else {
        await page.keyboard.press('ControlOrMeta+a')
      }
      await page.getByRole('button', { name: 'Emoji and symbols', exact: true }).click()
      const input = page.locator('.symbol-palette input')
      await input.fill('无穷大 infinity')
      const selected = await page.locator('.symbol-palette .active').innerText()
      expect(['∞', '\u267e\ufe0f']).toContain(selected)
      await input.press('Enter')
      await expect(content).toContainText(selected)
      await expect(content).not.toContainText('Replace')
      await page.keyboard.press('ControlOrMeta+z')
      await expect(content).toContainText('Replace')
      expect((await getMarkdownContent(page, app)).trim()).toBe('Replace')
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })
}
