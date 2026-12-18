import { expect, test } from '@playwright/test'
import { launchWithMarkdown } from './helpers'

test('scrolling the caret out of a buffered slice cannot redirect typing to the first mounted paragraph', async() => {
  const markdown = Array.from({ length: 3000 }, (_, i) => `Line${10000 + i} This is a simple paragraph.`).join('\n\n')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', editorLayout: 'wysiwyg', autoSave: false, autoGuessEncoding: false }
  })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    const paragraphs = editor.locator('.mu-container p')
    await expect(paragraphs.first()).toContainText('Line10000')
    await paragraphs.first().click()
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 520)
      await page.waitForTimeout(250)
      if (await paragraphs.first().evaluate(p => Number(p.textContent?.slice(4, 9)) > 10040)) break
    }
    await expect(editor).not.toContainText('Line10000')
    await expect(editor).toBeFocused()
    await page.keyboard.type('QQQ')
    await page.keyboard.press('Backspace')
    await expect(editor).not.toContainText('Q')
    const visible = paragraphs.filter({ hasText: 'simple paragraph' })
    const index = await visible.evaluateAll(nodes => nodes.findIndex(node => {
      const rect = node.getBoundingClientRect()
      return rect.top > 160 && rect.bottom < window.innerHeight - 80
    }))
    expect(index).toBeGreaterThan(0)
    await visible.nth(index).click()
    await page.keyboard.type('ZZZ')
    await expect(editor).toContainText('ZZZ')
    await expect(editor).not.toContainText('Q')
  } finally {
    await app.close()
  }
})
