import { expect, test } from '@playwright/test'
import { getMarkdownContent, launchWithMarkdown, sendIpcToRenderer } from './helpers'

test('converts selected soft lines into separate list items and undoes the conversion together', async() => {
  const original = 'alpha\nbeta\ngamma'
  const { app, page } = await launchWithMarkdown(original + '\n')
  try {
    const editor = page.locator('.editor-component')
    await editor.locator('.mu-paragraph-content').first().click()
    await page.keyboard.press('ControlOrMeta+a')
    await sendIpcToRenderer(app, 'mt::editor-paragraph-action', { type: 'ol-order' })
    await expect(editor.locator('ol.mu-order-list li')).toHaveText(['alpha', 'beta', 'gamma'])
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(editor.locator('ol.mu-order-list')).toHaveCount(0)
    expect((await getMarkdownContent(page, app)).trim()).toBe(original)
  } finally {
    await app.close()
  }
})

test('pasting an HTML block in the middle of prose leaves the suffix outside the block', async() => {
  const { app, page } = await launchWithMarkdown('beforeafter\n')
  try {
    const paragraph = page.locator('.editor-component .mu-paragraph-content').first()
    await paragraph.click()
    await page.keyboard.press('Home')
    for (let i = 0; i < 'before'.length; i++) await page.keyboard.press('ArrowRight')
    await paragraph.evaluate(node => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', '<div>block</div>')
      node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })
    await expect(page.locator('.editor-component .mu-paragraph-content').last()).toHaveText('after')
    expect((await getMarkdownContent(page, app)).trim()).toMatch(/^before\n\n<div>block<\/div>\n\nafter$/)
  } finally {
    await app.close()
  }
})
