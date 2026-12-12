import { expect, test } from '@playwright/test'
import { launchWithDoc, launchWithMarkdown } from './helpers'

const markdown = 'Inline `code`\n\n```js\nconst a = 1\n```\n\n```js\nconst b = 2\n```\n'
const diagrams = '\n```mermaid\nflowchart LR\nA --> B\n```\n\n```flowchart\na=>start: Start\nb=>end: End\na->b\n```\n'

test('a code block can change the shared palette and restore it after restart', async() => {
  const launched = await launchWithMarkdown(markdown + diagrams, {
    preferences: { language: 'en', followSystemTheme: false, theme: 'pine-ink' }
  })
  const { app, page, filePath } = launched
  const userDataDir = await app.evaluate(({ app }) => app.getPath('userData'))
  try {
    const blocks = page.locator('pre.mu-code-block')
    const inline = page.locator('code.mu-inline-rule')
    await expect(blocks).toHaveCount(2)
    const inlineBackground = await inline.evaluate(element => getComputedStyle(element).backgroundColor)
    const opener = blocks.first().getByRole('button', { name: 'Code block theme' })
    await opener.click()
    const menu = page.getByRole('dialog', { name: 'Code block theme' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('button', { name: 'Follow app theme' })).toBeFocused()
    const anchorRight = await opener.evaluate(element => element.getBoundingClientRect().right)
    const popupRight = await menu.evaluate(element => element.getBoundingClientRect().right)
    expect(popupRight).toBeCloseTo(anchorRight, 0)
    await menu.getByRole('button', { name: 'Dracula', exact: true }).click()
    await expect(menu).toBeHidden()

    await expect(page.locator('.mu-diagram-card').getByRole('button', { name: 'Code block theme' })).toHaveCount(2)
    const diagramSources = page.locator('pre.mu-diagram-source')
    await expect(diagramSources).toHaveCount(2)
    for (const block of [...await blocks.all(), ...await diagramSources.all()]) {
      await expect(block).toHaveCSS('background-color', 'rgb(40, 42, 54)')
      await expect(block.locator('.token.keyword').first()).toHaveCSS('color', 'rgb(255, 121, 198)')
    }
    await expect(inline).toHaveCSS('background-color', inlineBackground)
    await page.evaluate(() => window.electron.ipcRenderer.invoke('mt::preferences::update', { theme: 'violet-diary' }))
    await expect(page.locator('body')).toHaveClass(/\bdark\b/)
    await expect(blocks.first()).toHaveCSS('background-color', 'rgb(40, 42, 54)')
  } finally {
    await app.close()
  }

  const restarted = await launchWithDoc(filePath, { userDataDir })
  try {
    const block = restarted.page.locator('pre.mu-code-block').first()
    await expect(block).toHaveCSS('background-color', 'rgb(40, 42, 54)')
    const diagram = restarted.page.locator('.mu-diagram-card').first()
    await expect(diagram.getByRole('button', { name: 'Edit source' })).toBeVisible()
    await diagram.getByRole('button', { name: 'Code block theme' }).press('Enter')
    const menu = restarted.page.getByRole('dialog', { name: 'Code block theme' })
    await expect(menu.getByRole('button', { name: 'Dracula', exact: true })).toHaveAttribute('aria-current', 'true')
    await menu.getByRole('button', { name: 'Nord', exact: true }).click()
    await expect(diagram.locator('.mu-diagram-source')).toHaveCSS('background-color', 'rgb(46, 52, 64)')
    await expect(block).toHaveCSS('background-color', 'rgb(46, 52, 64)')

    await diagram.getByRole('button', { name: 'Code block theme' }).click()
    await menu.getByRole('button', { name: 'Follow app theme' }).click()
    await expect(restarted.page.locator('#code-block-theme-style')).toHaveCount(0)
  } finally {
    await restarted.app.close()
  }
})

test('the editor setting and split preview share a code block theme', async() => {
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', editorLayout: 'split' }
  })
  try {
    const opening = app.waitForEvent('window')
    await app.evaluate(({ ipcMain }) => ipcMain.emit('app-create-settings-window', 'editor'))
    const settings = await opening
    await settings.locator('#setting-codeBlockTheme .el-select').click()
    await settings.getByRole('option', { name: 'Catppuccin Latte', exact: true }).click()
    const preview = page.locator('.split-preview pre.mu-code-block').first()
    await expect(preview).toHaveCSS('background-color', 'rgb(230, 233, 239)')

    const settingsWindow = await app.browserWindow(settings)
    await settingsWindow.evaluate(window => window.close())
    await preview.getByRole('button', { name: 'Code block theme' }).click()
    const menu = page.getByRole('dialog', { name: 'Code block theme' })
    await expect(menu.getByRole('button', { name: 'Catppuccin Latte' })).toHaveAttribute('aria-current', 'true')
    await menu.getByRole('button', { name: 'Nord', exact: true }).click()
    await expect(preview).toHaveCSS('background-color', 'rgb(46, 52, 64)')
  } finally {
    await app.close()
  }
})
