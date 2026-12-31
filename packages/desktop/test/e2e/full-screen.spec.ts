import { expect, test } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { clickMenuById, expectNoRendererErrors, focusEditor, launchWithMarkdown, sendIpcToRenderer } from './helpers'

const isMac = process.platform === 'darwin'
const menuLabels = (app: ElectronApplication) => app.evaluate(({ Menu }) => {
  const menu = Menu.getApplicationMenu()
  return ['fullScreenMenuItem', 'exitFullScreenMenuItem'].flatMap(id => {
    const item = menu?.getMenuItemById(id)
    return item?.visible ? [item.label] : []
  })
})

test('full screen frees the title row and reveals the window menu without moving the editor', async() => {
  const { app, page } = await launchWithMarkdown('# Full screen\n', {
    preferences: { language: 'zh-CN', titleBarStyle: 'custom', showTopFormatToolbar: true },
    windowLayout: { showSideBar: true, showTabBar: true },
    suppressErrorDialog: true
  })
  try {
    const win = await app.browserWindow(page)
    const title = page.locator('.title-bar')
    const workspace = page.locator('.editor-workspace')
    const hint = page.locator('.full-screen-hint')
    const original = await win.evaluate(window => window.getBounds())
    await expect.poll(() => menuLabels(app)).toEqual(['全屏'])
    await clickMenuById(app, 'fullScreenMenuItem')
    await expect(hint).toContainText(isMac ? '⌃⌘F 或 Esc' : 'F11 或 Esc')
    await expect.poll(() => win.evaluate(window => window.isFullScreen())).toBe(true)
    await expect.poll(() => menuLabels(app)).toEqual(['退出全屏'])
    await page.mouse.move(250, 190)
    await expect(title).not.toBeInViewport()
    await expect(title).toHaveCSS('-webkit-app-region', 'no-drag')
    const area = await workspace.boundingBox()
    expect(area?.y).toBe(0)
    await page.locator('.top-format-fold').click()
    for (const selector of ['.editor-tabs', '.side-bar', '.top-format-toolbar']) {
      await expect(page.locator(selector)).toBeVisible()
    }
    await page.mouse.move(250, 1)
    await expect(title).toBeInViewport({ ratio: 1 })
    expect(await workspace.boundingBox()).toEqual(area)
    await page.mouse.move(250, 180)
    await expect(title).not.toBeInViewport()
    await expect(hint).toHaveCount(0)
    await sendIpcToRenderer(app, 'mt::show-command-palette')
    await expect(page.locator('input.search')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('input.search')).toBeHidden()
    await expect.poll(() => menuLabels(app)).toEqual(['退出全屏'])

    await page.evaluate(() => window.electron.ipcRenderer.send('mt::set-user-preference', { language: 'en' }))
    await expect.poll(() => menuLabels(app)).toEqual(['Exit Full Screen'])
    await page.mouse.move(250, 0)
    await expect(title).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: 'Exit Full Screen' }).click()
    await expect.poll(() => win.evaluate(window => window.isFullScreen())).toBe(false)
    await expect.poll(() => menuLabels(app)).toEqual(['Full Screen'])
    await expect.poll(() => win.evaluate(window => window.getBounds())).toEqual(original)
    await expect(title).toHaveCSS('-webkit-app-region', 'drag')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('Escape dismisses search, dialogs and keyboard menus before leaving full screen', async() => {
  const { app, page } = await launchWithMarkdown('Escape\n', {
    preferences: { titleBarStyle: 'native', language: 'en' },
    userDataFiles: { 'keybindings.json': JSON.stringify({ 'window.toggle-full-screen': 'F8' }) },
    suppressErrorDialog: true
  })
  try {
    const win = await app.browserWindow(page)
    await focusEditor(page)
    await win.evaluate(window => {
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F8' })
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F8' })
    })
    await expect(page.locator('.full-screen-hint')).toContainText('F8 or Esc')
    const fullScreen = page.locator('.title-bar-editor-bg.full-screen')
    await page.mouse.move(400, 300)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    await expect(page.locator('.search-bar')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.search-bar')).toBeHidden()
    await expect(fullScreen).toBeAttached()
    await sendIpcToRenderer(app, 'mt::show-command-palette')
    await expect(page.locator('input.search')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('input.search')).toBeHidden()
    await expect(fullScreen).toBeAttached()
    if (!isMac) {
      await page.keyboard.press('Alt')
      await expect(page.getByRole('menuitem').first()).toBeFocused()
      await expect(page.locator('.title-bar')).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      await expect(page.locator('.title-bar')).not.toBeInViewport()
    }
    await page.keyboard.press('Shift+Escape')
    await expect(fullScreen).toBeAttached()
    await page.keyboard.press('Escape')
    await expect.poll(() => win.evaluate(window => window.isFullScreen())).toBe(false)
    await expect(fullScreen).toHaveCount(0)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('F11 and the Window menu preserve a maximized window and its restore bounds', async() => {
  test.skip(process.platform !== 'win32', 'Windows maximize and restore behavior')
  const { app, page } = await launchWithMarkdown('Window states\n', {
    preferences: { titleBarStyle: 'custom', language: 'en' },
    suppressErrorDialog: true
  })
  try {
    const win = await app.browserWindow(page)
    await win.evaluate(window => window.setSize(700, 450))
    const original = await win.evaluate(window => window.getBounds())
    const maximize = page.locator('.frameless-titlebar-toggle')
    await maximize.click()
    await expect(maximize).toHaveAttribute('aria-label', 'Restore')
    await clickMenuById(app, 'focusModeMenuItem')
    await expect(page.locator('.editor-component')).toHaveClass(/mu-focus-mode/)
    const pressF11 = () => win.evaluate(window => {
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F11' })
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F11' })
    })
    await pressF11()
    await expect.poll(() => menuLabels(app)).toEqual(['Exit Full Screen'])
    const display = await app.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).bounds, original)
    await expect.poll(() => win.evaluate(window => window.getContentBounds())).toEqual(display)
    await pressF11()
    await expect(maximize).toHaveAttribute('aria-label', 'Restore')
    await expect(page.locator('.full-screen-hint')).toHaveCount(0)
    await pressF11()
    await expect.poll(() => menuLabels(app)).toEqual(['Exit Full Screen'])
    await clickMenuById(app, 'exitFullScreenMenuItem')
    await expect.poll(() => win.evaluate(window => window.isFullScreen())).toBe(false)
    await expect.poll(() => win.evaluate(window => window.isMaximized())).toBe(true)
    await expect(page.locator('.editor-component')).toHaveClass(/mu-focus-mode/)
    await expect(maximize).toHaveAttribute('aria-label', 'Restore')
    await maximize.click()
    await expect.poll(() => win.evaluate(window => window.getBounds())).toEqual(original)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})
