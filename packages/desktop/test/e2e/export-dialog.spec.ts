import { expect, test } from '@playwright/test'
import { launchWithMarkdown, sendIpcToRenderer, waitForMenuReady } from './helpers'

test('PDF export dropdowns fit their tabs and keep labels in view on focus', async() => {
  const { app, page } = await launchWithMarkdown('# Heading\n', {
    preferences: { language: 'zh-CN' }
  })
  try {
    await waitForMenuReady(app)
    await sendIpcToRenderer(app, 'mt::show-export-dialog', 'pdf')
    const dialog = page.locator('.print-settings-dialog')
    const content = dialog.locator('.el-tabs__content')
    const expectNoHorizontalScroll = async() => {
      const layout = await content.evaluate(el => ({
        overflow: el.scrollWidth - el.clientWidth,
        offset: el.scrollLeft
      }))
      expect(layout).toEqual({ overflow: 0, offset: 0 })
    }

    for (const [tab, count] of [['page', 1], ['theme', 1], ['header', 2]] as const) {
      await dialog.locator(`#tab-${tab}`).click()
      const selects = dialog.locator(`#pane-${tab} .el-select`)
      await expect(selects).toHaveCount(count)
      await expectNoHorizontalScroll()
      for (const select of await selects.all()) {
        const combobox = select.getByRole('combobox')
        await select.click()
        await expect(combobox).toHaveAttribute('aria-expanded', 'true')
        await expectNoHorizontalScroll()
        await select.click()
        await expect(combobox).toHaveAttribute('aria-expanded', 'false')
        await expectNoHorizontalScroll()
      }
    }
  } finally {
    await app.close()
  }
})
