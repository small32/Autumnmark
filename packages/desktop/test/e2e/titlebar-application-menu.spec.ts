import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import {
  expectNoRendererErrors,
  launchWithMarkdown,
  toggleReadingMode,
  waitForMenuReady
} from './helpers'

test.describe('Persistent title bar menus', () => {
  test.skip(process.platform === 'darwin', 'macOS uses the system menu bar')

  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('Alpha beta gamma\n', {
      preferences: { titleBarStyle: 'custom', language: 'zh-CN' },
      suppressErrorDialog: true
    })
    app = launched.app
    page = launched.page
    await waitForMenuReady(app)
    await page.waitForSelector('.mu-container')
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('shows every category directly in the title bar', async() => {
    await expect(page.getByRole('menubar').getByRole('menuitem')).toHaveText([
      '文件',
      '编辑',
      '段落',
      '格式',
      '窗口',
      '主题',
      '视图',
      '帮助'
    ])
    await expect(page.getByRole('menuitem', { name: '文件', exact: true })).toBeVisible()
    await expect(page.locator('.frameless-titlebar-menu')).toHaveCount(0)
    const title = page.locator('.title-bar .title')
    await expect(title.locator('.title-brand, .filename')).toHaveText(['AutumnMark+', 'note.md'])
    await expect(title.locator('.title-brand img')).toBeVisible()
    await expect(page.locator('.announcement-trigger')).toHaveCount(0)
    await expect(page.locator('.document-status .word-count')).toBeVisible()
  })

  test('opens on release and leaves the same menu mounted on repeated clicks', async() => {
    const file = page.getByRole('menubar').getByRole('menuitem').first()
    await file.hover()
    const hoverBackground = await file.evaluate(element => getComputedStyle(element).backgroundColor)
    await page.mouse.down()
    try {
      await expect(file).not.toHaveCSS('background-color', hoverBackground)
      await expect(file).toHaveAttribute('aria-expanded', 'false')
    } finally {
      await page.mouse.up()
    }
    const popup = page.getByRole('menu', { name: '文件', exact: true })
    await expect(popup).toBeVisible()
    await expect(file).toHaveAttribute('aria-expanded', 'true')
    const original = await popup.elementHandle()
    const observer = await file.evaluateHandle(button => {
      const changes: string[] = []
      const watch = new MutationObserver(records => {
        for (const record of records) changes.push(record.attributeName ?? '')
      })
      watch.observe(button, { attributes: true, attributeFilter: ['aria-expanded'] })
      return { watch, changes }
    })
    try {
      await file.click()
      await file.dblclick()
      expect(await observer.evaluate(({ changes }) => changes)).toEqual([])
      expect(await original.evaluate(node => node.isConnected)).toBe(true)
      await expect(popup.getByRole('menuitem', { name: '新建标签页' })).toContainText('Ctrl+T')
      await expect(file).toHaveAttribute('aria-expanded', 'true')
    } finally {
      await observer.evaluate(({ watch }) => watch.disconnect())
      await observer.dispose()
      await original.dispose()
      await page.keyboard.press('Escape')
    }
    await expect(file).toHaveAttribute('aria-expanded', 'false')
    await expectNoRendererErrors(app)
  })

  test('reuses the panel across categories and keeps a repeated submenu open', async() => {
    const items = page.getByRole('menubar').getByRole('menuitem')
    await items.first().click()
    const popup = page.locator('.application-menu-popup').first()
    const original = await popup.elementHandle()
    const output = popup.getByRole('menuitem', { name: '导出', exact: true })
    await output.hover()
    const child = page.getByRole('menu', { name: '导出', exact: true })
    await expect(child).toBeVisible()
    const childNode = await child.elementHandle()
    await output.click()
    expect(await childNode.evaluate(node => node.isConnected)).toBe(true)
    await expect(child.getByRole('menuitem', { name: '导出为 HTML' })).toBeVisible()
    await items.nth(1).hover()
    await expect(items.nth(1)).toHaveAttribute('aria-expanded', 'true')
    await expect(items.first()).toHaveAttribute('aria-expanded', 'false')
    await expect(child).toHaveCount(0)
    await expect(popup.getByRole('menuitem', { name: '复制', exact: true })).toBeVisible()
    expect(await original.evaluate(node => node.isConnected)).toBe(true)
    await items.nth(1).click()
    await expect(items.nth(1)).toHaveAttribute('aria-expanded', 'true')
    await page.mouse.click(490, 170)
    await expect(items.nth(1)).toHaveAttribute('aria-expanded', 'false')
    await expectNoRendererErrors(app)
  })

  test('supports keyboard navigation across categories', async() => {
    const items = page.getByRole('menubar').getByRole('menuitem')
    await items.first().focus()
    await page.keyboard.press('ArrowRight')
    await expect(items.nth(1)).toBeFocused()
    await page.keyboard.press('End')
    await expect(items.last()).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(items.first()).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(items.last()).toBeFocused()
  })

  test('keeps menus, drag space, statistics and controls separate at minimum width', async() => {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(550, 500)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(560)
    const width = await page.evaluate(() => window.innerWidth)
    const selectors = [
      '.application-menubar',
      '.title-bar .title',
      '.statistics-toolbar',
      '.window-controls'
    ]
    const bounds = await page.evaluate(
      (selectors) =>
        selectors.map((selector) => {
          const element = document.querySelector(selector)
          if (!element) throw new Error(`Missing ${selector}`)
          const rect = element.getBoundingClientRect()
          return { left: rect.left, right: rect.right, width: rect.width }
        }),
      selectors
    )
    for (let index = 1; index < bounds.length; index++) {
      expect(bounds[index].left).toBeGreaterThanOrEqual(bounds[index - 1].right - 0.1)
    }
    expect(bounds[1].width).toBeGreaterThanOrEqual(32)
    await expect(page.locator('.title-brand img')).toBeVisible()
    const filename = page.locator('.title-bar .filename')
    expect(await filename.evaluate(element => element.clientWidth)).toBeGreaterThanOrEqual(32)
    expect(bounds[3].right).toBeLessThanOrEqual(width + 0.1)
    await expect(page.locator('.frameless-titlebar-close')).toBeVisible()
    await expectNoRendererErrors(app)
  })

  test('updates category availability when reading mode changes', async() => {
    const paragraph = page.getByRole('menuitem', { name: '段落', exact: true })
    const format = page.getByRole('menuitem', { name: '格式', exact: true })
    await expect(paragraph).toBeEnabled()
    await toggleReadingMode(page)
    await expect(paragraph).toBeDisabled()
    await expect(format).toBeDisabled()
    await toggleReadingMode(page)
    await expect(paragraph).toBeEnabled()
    await expect(format).toBeEnabled()
  })

  test('updates category labels after changing the application language', async() => {
    await page.evaluate(() => {
      window.electron.ipcRenderer.send('mt::set-user-preference', { language: 'en' })
    })
    await expect(page.getByRole('menubar').getByRole('menuitem').first()).toHaveText('File')
    await page.evaluate(() => {
      window.electron.ipcRenderer.send('mt::set-user-preference', { language: 'zh-CN' })
    })
    await expect(page.getByRole('menubar').getByRole('menuitem').first()).toHaveText('文件')
    await expectNoRendererErrors(app)
  })

  test('keeps the Windows Mica backdrop while changing themes and window focus', async() => {
    test.skip(!await page.evaluate(() => window.marktext?.env?.micaTitleBar), 'Mica requires Windows 11 22H2')
    const editor = await app.browserWindow(page)
    const titleBar = page.locator('.title-bar-editor-bg')
    const startupColor = await editor.evaluate(win => win.getBackgroundColor())
    await editor.evaluate(win => win.focus())
    await expect(titleBar).toHaveClass(/mica-title-bar/)

    const settingsOpened = app.waitForEvent('window')
    await page.evaluate(() => window.electron.ipcRenderer.send('mt::open-setting-window'))
    const settings = await settingsOpened
    await expect(settings.locator('.pref-container')).toBeVisible()
    await expect(titleBar).not.toHaveClass(/mica-title-bar/)
    for (const theme of ['dark', 'light']) {
      await settings.evaluate(theme => window.electron.ipcRenderer.invoke('mt::preferences::update', {
        theme, followSystemTheme: false
      }), theme)
      await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(theme)
      expect(await editor.evaluate(win => win.getBackgroundColor())).toBe(startupColor)
    }
    await editor.evaluate(win => win.focus())
    await expect(titleBar).toHaveClass(/mica-title-bar/)
  })
})

test.describe('Application menu actions', () => {
  test.skip(process.platform === 'darwin', 'macOS uses the system menu bar')

  test('dispatches checkbox actions once and closes on window changes', async() => {
    const { app, page } = await launchWithMarkdown('A document behind the menu.', {
      preferences: {
        titleBarStyle: 'custom', language: 'en', theme: 'dark', followSystemTheme: false, autoSave: false
      },
      suppressErrorDialog: true
    })
    try {
      const bar = page.getByRole('menubar')
      const file = bar.getByRole('menuitem', { name: 'File' })
      const popup = page.locator('.application-menu-popup')
      const preferences = () => page.evaluate(() => window.electron.ipcRenderer.invoke('mt::preferences::get'))
      const editor = await app.browserWindow(page)
      await editor.evaluate(win => {
        win.setSize(720, 480)
        win.focus()
      })
      await file.click()
      const check = page.getByRole('menuitemcheckbox', { name: 'Auto Save' })
      await expect(check).toHaveAttribute('aria-checked', 'false')
      await check.click()
      await expect(popup).toHaveCount(0)
      await expect.poll(async() => (await preferences()).autoSave).toBe(true)
      await file.click()
      await expect(check).toHaveAttribute('aria-checked', 'true')
      await page.keyboard.press('Escape')
      await expect(popup).toHaveCount(0)
      await file.click()
      await editor.evaluate(win => win.setSize(840, 580))
      await expect(popup).toHaveCount(0)
      await file.click()
      await editor.evaluate(win => {
        const [x, y] = win.getPosition()
        win.setPosition(x + 12, y + 6)
      })
      await expect(popup).toHaveCount(0)
      await file.click()
      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      await expect(popup).toHaveCount(0)
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })

  test('keyboard opens a nested menu, traverses categories and escapes one level at a time', async() => {
    const { app, page } = await launchWithMarkdown('Keyboard navigation', {
      preferences: { language: 'en', titleBarStyle: 'custom', theme: 'dark', followSystemTheme: false }
    })
    try {
      const editor = page.locator('.editor-component')
      await editor.focus()
      const bar = page.getByRole('menubar')
      const file = bar.getByRole('menuitem', { name: 'File' })
      await page.keyboard.press('Alt')
      await expect(file).toBeFocused()
      await page.keyboard.press('ArrowDown')
      const root = page.getByRole('menu', { name: 'File', exact: true })
      await expect(root.getByRole('menuitem', { name: 'New Tab', exact: true })).toBeFocused()
      await page.keyboard.press('e')
      const output = root.getByRole('menuitem', { name: 'Export', exact: true })
      await expect(output).toBeFocused()
      await page.keyboard.press('ArrowRight')
      const nested = page.getByRole('menu', { name: 'Export', exact: true })
      await expect(nested.getByRole('menuitem').first()).toBeFocused()
      await page.keyboard.press('End')
      await expect(nested.getByRole('menuitem').last()).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(nested).toHaveCount(0)
      await expect(output).toBeFocused()
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await expect(page.getByRole('menu', { name: 'Edit' })).toBeVisible()
      await page.keyboard.press('ArrowLeft')
      await expect(root).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(file).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(editor).toBeFocused()
    } finally {
      await app.close()
    }
  })

  test('mouse and keyboard edit roles dispatch with the original backward selection and focus', async() => {
    const { app, page } = await launchWithMarkdown('Alpha beta gamma', {
      preferences: { titleBarStyle: 'custom', language: 'en' },
      suppressErrorDialog: true
    })
    try {
      const win = await app.browserWindow(page)
      await win.evaluate(w => w.focus())
      const editor = page.locator('.editor-component')
      const bar = page.getByRole('menubar')
      const edit = bar.getByRole('menuitem', { name: 'Edit', exact: true })
      const popup = page.locator('.application-menu-popup')
      // 拦截原生剪贴板动作，避免测试读写系统剪贴板。
      const calls = await app.evaluateHandle(({ Menu }) => {
        const log: string[] = []
        const items = Menu.getApplicationMenu()?.items[1].submenu?.items ?? []
        for (const item of items) {
          const role = item.role
          if (role === 'cut' || role === 'copy' || role === 'paste') {
            item.click = (_event: unknown, window: Electron.BrowserWindow, contents: Electron.WebContents) => {
              if (window.webContents === contents) log.push(role)
            }
          }
        }
        return log
      })
      await editor.focus()
      await editor.locator('.mu-paragraph-content').first().evaluate(element => {
        document.getSelection()?.setBaseAndExtent(element, element.childNodes.length, element, 0)
      })
      for (const [index, role] of ['Copy', 'Cut', 'Paste'].entries()) {
        if (index === 0) {
          await edit.click()
          await expect(popup).toBeVisible()
          await page.keyboard.press('Backspace')
          await page.keyboard.press('Delete')
          await popup.getByRole('menuitem', { name: role, exact: true }).click()
        } else {
          await page.keyboard.press('Alt')
          await page.keyboard.press('ArrowRight')
          await expect(edit).toBeFocused()
          await page.keyboard.press('Enter')
          const target = popup.getByRole('menuitem', { name: role, exact: true })
          await expect(target).toBeEnabled()
          for (let n = 0; n < 8; n++) {
            const focused = await target.evaluate(el => el.matches(':focus'))
            if (focused) break
            await page.keyboard.press('ArrowDown')
          }
          await expect(target).toBeFocused()
          await page.keyboard.press(index === 1 ? 'Space' : 'Enter')
        }
        await expect(popup).toHaveCount(0)
        await expect.poll(() => calls.evaluate(log => log.at(-1))).toBe(role.toLowerCase())
        await expect(editor).toBeFocused()
        expect(await page.evaluate(() => document.getSelection()?.toString())).toContain('Alpha beta gamma')
        expect(await page.evaluate(() => document.getSelection()?.direction)).toBe('backward')
      }
      expect(await calls.jsonValue()).toEqual(['copy', 'cut', 'paste'])
      await bar.getByRole('menuitem', { name: 'File' }).click()
      await popup.getByRole('menuitem', { name: 'New Tab', exact: true }).click()
      await expect(page.locator('.tabs-container > li')).toHaveCount(2)
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })
})
