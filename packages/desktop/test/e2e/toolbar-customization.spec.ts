import { expect, test } from '@playwright/test'
import { expectNoRendererErrors, launchWithMarkdown } from './helpers'

test('customizes superscript and subscript commands in the toolbar', async() => {
  const { app, page } = await launchWithMarkdown('H2O\n', { preferences: { language: 'en', showTopFormatToolbar: true } })
  try {
    await page.locator('.top-format-fold').click()
    const controls = page.getByRole('group', { name: 'Top formatting toolbar' })
    const sup = controls.getByRole('button', { name: 'Superscript', exact: true })
    const sub = controls.getByRole('button', { name: 'Subscript', exact: true })
    await expect(sup).toBeVisible()
    await expect(sub).toBeVisible()

    const open = page.locator('.customize-toolbar')
    const dialog = page.locator('dialog.toolbar-settings')
    const supOption = dialog.getByRole('checkbox', { name: 'Superscript', exact: true })
    const subOption = dialog.getByRole('checkbox', { name: 'Subscript', exact: true })
    await open.click()
    await expect(supOption).toBeChecked()
    await expect(subOption).toBeChecked()
    await subOption.uncheck()
    await dialog.locator('footer button').click()
    await expect(sub).toHaveCount(0)
    await expect(sup).toBeVisible()

    await open.click()
    await subOption.check()
    await expect(subOption).toBeChecked()
    await dialog.locator('header button').click()
    await expect.poll(() => dialog.locator('section > div').allTextContents())
      .toEqual(expect.arrayContaining([expect.stringContaining('Subscript')]))
    await dialog.locator('footer button').click()
    await expect(sub).toBeVisible()
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})
