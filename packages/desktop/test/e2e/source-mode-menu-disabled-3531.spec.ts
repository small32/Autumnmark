import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchWithMarkdown, focusEditor, enterSourceMode, exitSourceMode } from './helpers'

// Commands that only target the hidden Muya editor must stay disabled in source mode.

const readEnabled = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const m = Menu.getApplicationMenu()
    const get = (id: string) => {
      const i = m?.getMenuItemById(id)
      return i ? i.enabled : null
    }
    return {
      table: get('tableMenuItem'),
      heading1: get('heading1MenuItem'),
      strong: get('strongMenuItem'),
      emphasis: get('emphasisMenuItem')
    }
  })

test.describe('paragraph/format menus disabled in source mode (#3531)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('# Doc\n\nhello world\n', { suppressErrorDialog: true })
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('source mode keeps heading conversion and restores Muya commands on exit', async() => {
    await expect.poll(() => readEnabled(app)).toEqual({
      table: true, heading1: true, strong: true, emphasis: true
    })

    await enterSourceMode(page, app)
    await expect.poll(() => readEnabled(app)).toEqual({
      table: false, heading1: true, strong: false, emphasis: false
    })

    await exitSourceMode(page, app)
    await expect.poll(() => readEnabled(app)).toEqual({
      table: true, heading1: true, strong: true, emphasis: true
    })
  })
})

test.describe('menus reflect cursor context after exiting source mode (#3531)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('```js\nconst x = 1\n```\n\n# Heading\n', {
      suppressErrorDialog: true
    })
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('a cursor in a code block keeps Format items disabled after a source-mode round-trip', async() => {
    await page.locator('.editor-component pre.mu-code-block .mu-codeblock-content').first().click()
    await expect.poll(() => readEnabled(app).then((s) => s.strong)).toBe(false)

    await enterSourceMode(page, app)
    await expect.poll(() => readEnabled(app).then((s) => s.strong)).toBe(false)

    await exitSourceMode(page, app)
    await expect.poll(() => readEnabled(app).then((s) => s.strong)).toBe(false)
  })
})
