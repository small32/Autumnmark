import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import {
  clickMenuById,
  enterSourceMode,
  launchWithMarkdown,
  waitForMenuReady
} from './helpers'

// Headings follow Typora: Command+1..6 on macOS, Ctrl+1..6 on Windows. The host
// owns these accelerators (electron-localshortcut on the BrowserWindow), so drive
// them through Electron's input dispatcher like host-keybindings.spec.ts does —
// page.keyboard events bypass that path.
const primaryModifier = process.platform === 'darwin' ? 'meta' : 'control'

const pressNumberChord = async(app: ElectronApplication, page: Page, digit: string): Promise<void> => {
  const win = await app.browserWindow(page)
  await win.evaluate(
    (window, chord) => {
      window.webContents.sendInputEvent({
        type: 'keyDown',
        keyCode: chord.key,
        modifiers: chord.modifiers
      })
      window.webContents.sendInputEvent({
        type: 'keyUp',
        keyCode: chord.key,
        modifiers: chord.modifiers
      })
    },
    { key: digit, modifiers: [primaryModifier] }
  )
}

const getSourceValue = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const cm = document.querySelector('.source-code .CodeMirror') as
      (Element & { CodeMirror?: { getValue(): string } }) | null
    return cm && cm.CodeMirror ? cm.CodeMirror.getValue() : null
  })

const setSourceValue = (page: Page, value: string): Promise<void> =>
  page.evaluate((text) => {
    const cm = document.querySelector('.source-code .CodeMirror') as
      (Element & { CodeMirror?: { setValue(v: string): void } }) | null
    cm?.CodeMirror?.setValue(text)
  }, value)

const setSourceCaret = (page: Page, line: number, ch = 0): Promise<void> =>
  page.evaluate(({ line, ch }) => {
    const cm = document.querySelector('.source-code .CodeMirror') as
      (Element & { CodeMirror?: { setCursor(pos: { line: number; ch: number }): void } }) | null
    cm?.CodeMirror?.setCursor({ line, ch })
  }, { line, ch })

const menuItemEnabled = (app: ElectronApplication, id: string): Promise<boolean | null> =>
  app.evaluate(({ Menu }, menuId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(menuId)
    return item ? item.enabled : null
  }, id)

test.describe('source-mode heading shortcuts (Typora alignment)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('Paragraph one\n\nSecond paragraph\n', {
      suppressErrorDialog: true
    })
    app = launched.app
    page = launched.page
    await waitForMenuReady(app)
    await enterSourceMode(page, app)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('heading and paragraph menu items stay enabled in source mode', async() => {
    // Source mode converts these directly, so they must be actionable instead of
    // greyed out; block-only commands like the table still target the hidden view.
    await expect.poll(() => menuItemEnabled(app, 'heading1MenuItem')).toBe(true)
    await expect.poll(() => menuItemEnabled(app, 'paragraphMenuItem')).toBe(true)
    await expect.poll(() => menuItemEnabled(app, 'tableMenuItem')).toBe(false)
  })

  test('number chord converts the caret line and toggles back on repeat', async() => {
    await setSourceCaret(page, 2)
    await pressNumberChord(app, page, '2')
    await expect.poll(() => getSourceValue(page)).toBe('Paragraph one\n\n## Second paragraph\n')

    await pressNumberChord(app, page, '2')
    await expect.poll(() => getSourceValue(page)).toBe('Paragraph one\n\nSecond paragraph\n')
  })

  test('Paragraph menu applies the same conversion in source mode', async() => {
    await setSourceCaret(page, 0, 5)
    await clickMenuById(app, 'heading1MenuItem')
    await expect.poll(() => getSourceValue(page)).toBe('# Paragraph one\n\nSecond paragraph\n')
  })

  test('paragraph chord strips an existing heading', async() => {
    await setSourceValue(page, '# Heading text\n')
    await setSourceCaret(page, 0, 5)
    await pressNumberChord(app, page, '0')
    await expect.poll(() => getSourceValue(page)).toBe('Heading text\n')
  })
})