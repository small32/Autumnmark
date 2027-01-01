import { writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchElectron, launchWithMarkdown, sendIpcToRenderer } from './helpers'

const tabSelector = '.tabs-container > li'

const activeTabId = (page: Page): Promise<string | null> =>
  page.evaluate(
    () => document.querySelector('.tabs-container > li.active')?.getAttribute('data-id') ?? null
  )

const readTabIds = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.tabs-container > li')).map(
      (li) => li.getAttribute('data-id') ?? ''
    )
  )

const centerOf = async(page: Page, tabId: string): Promise<{ x: number; y: number }> => {
  const box = await page.locator(`${tabSelector}[data-id="${tabId}"]`).boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
}

// #4895 — a tab click that drifts a few pixels between press and release used to
// be hijacked by dragula (its slideFactor defaults to 0, so one pixel starts a
// drag) and the resulting drag swallowed the `click` event outright, leaving the
// tab inactive. Real mouse and trackpad clicks drift, so switching tabs by mouse
// was close to impossible; a synthetic pixel-perfect click never showed it.
test.describe('Issue #4895 — clicking an inactive tab activates it', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('# Tab A\n')
    app = launched.app
    page = launched.page
    await sendIpcToRenderer(app, 'mt::set-view-layout', { showTabBar: true })
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, 'body B\n')
    await page.waitForFunction(
      (selector) => document.querySelectorAll(selector).length >= 2,
      tabSelector,
      { timeout: 5000 }
    )
    await page.waitForSelector(tabSelector, { state: 'visible', timeout: 5000 })
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('a click with a few pixels of pointer drift activates the tab', async() => {
    const ids = await readTabIds(page)
    const active = await activeTabId(page)
    const targetId = ids.find((id) => id !== active)!

    const { x, y } = await centerOf(page, targetId)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 3, y)
    await page.mouse.up()

    await expect.poll(() => activeTabId(page), { timeout: 3000 }).toBe(targetId)
  })

  test('a pixel-perfect click activates the tab', async() => {
    const ids = await readTabIds(page)
    const active = await activeTabId(page)
    const targetId = ids.find((id) => id !== active)!

    await page.locator(`${tabSelector}[data-id="${targetId}"]`).click()

    await expect.poll(() => activeTabId(page), { timeout: 3000 }).toBe(targetId)
  })

  test('incoming and outgoing highlights change together without transitions', async() => {
    const current = await activeTabId(page)
    const target = page.locator(`${tabSelector}:not(.active)`).first()
    const appearance = await target.evaluate(async(incoming, selector) => {
      const outgoing = document.querySelector(`${selector}.active`)
      if (!(incoming instanceof HTMLElement) || !outgoing) throw new Error('Expected two tabs')
      const previousOpacity = getComputedStyle(outgoing, '::before').opacity

      incoming.click()
      await Promise.resolve()

      const opacity = getComputedStyle(incoming, '::before').opacity
      return {
        active: incoming.getAttribute('aria-current'),
        opacity,
        previousOpacity,
        outgoingOpacity: getComputedStyle(outgoing, '::before').opacity,
        animations: [incoming, outgoing].flatMap(tab => tab.getAnimations({ subtree: true })).length
      }
    }, tabSelector)
    expect(appearance).toEqual({
      active: 'true',
      opacity: '1',
      previousOpacity: '1',
      outgoingOpacity: '0',
      animations: 0
    })
    expect(await activeTabId(page)).not.toBe(current)
  })

  test('canceling a press keeps the original tab even when the mouse is released over the target', async() => {
    const current = await activeTabId(page)
    const target = (await readTabIds(page)).find(id => id !== current)!
    const { x, y } = await centerOf(page, target)
    await page.mouse.move(x, y)
    await page.mouse.down()
    expect(await activeTabId(page)).toBe(current)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(await activeTabId(page)).toBe(current)
    await page.mouse.click(x, y)
    await expect.poll(() => activeTabId(page)).toBe(target)
  })

  // The threshold must not cost us drag-to-reorder: a deliberate drag past it
  // still has to move the tab.
  test('a deliberate drag past the threshold still reorders the tabs', async() => {
    const before = await readTabIds(page)
    expect(before.length).toBeGreaterThanOrEqual(2)

    const from = await centerOf(page, before[0])
    const to = await centerOf(page, before[1])

    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x + 10, to.y, { steps: 10 })
    await page.mouse.up()

    await expect
      .poll(async() => (await readTabIds(page)).slice(0, 2).join(','), { timeout: 3000 })
      .toBe([before[1], before[0]].join(','))
  })
})

test('file labels switch on left click and close on middle click without activating a background tab', async() => {
  const files = ['第一份笔记', '示例文档', '示例 — 文件三', '第四份笔记', '开发记录'].map(name => {
    const path = test.info().outputPath(name + '.md')
    writeFileSync(path, '# ' + name + '\n')
    return path
  })
  const { app, page } = await launchElectron(files, {
    windowLayout: { tabBarMode: 'visible' },
    preferences: { theme: 'ayu-mirage', titleBarStyle: 'custom', showTopFormatToolbar: true }
  })
  try {
    const tabs = page.locator(tabSelector)
    await expect(tabs).toHaveCount(files.length)
    await expect(page.locator('.editor-tabs')).toHaveCSS('app-region', 'no-drag')
    const label = (index: number) => tabs.nth(index).locator('span').first()
    await label(0).click()
    await expect(tabs.nth(0)).toHaveClass(/active/)
    await label(1).click()
    await expect(tabs.nth(1)).toHaveClass(/active/)
    await expect(page.locator('.mu-editor')).toContainText('示例文档')
    await label(2).evaluate(el => {
      el.addEventListener('pointerdown', event => event.preventDefault(), { once: true })
    })
    await label(2).click({ button: 'middle' })
    await expect(tabs).toHaveCount(files.length - 1)
    await expect(tabs.nth(1)).toHaveClass(/active/)
    await expect(tabs.filter({ hasText: '示例 — 文件三' })).toHaveCount(0)
    await label(1).click({ button: 'middle' })
    await expect(tabs).toHaveCount(files.length - 2)
  } finally {
    await app.close()
  }
})
