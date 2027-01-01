import type { Locator } from 'playwright'
import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { MenuTemplate } from '../../src/shared/types/menu'
import { clickMenuById, enterSourceMode, exitSourceMode, expectNoRendererErrors, launchWithDoc, launchWithMarkdown, sendIpcToRenderer } from './helpers'

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect fill="teal" width="800" height="600"/></svg>'
const source = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
const rect = (element: Locator) => element.evaluate(el => {
  const { x, y, width, height } = el.getBoundingClientRect()
  return { x, y, width, height }
})

test('embedded pictures wrap prose, clear at headings and keep their size across layout changes', async() => {
  const { app, page, filePath } = await launchWithMarkdown(
    `# Start\n\n<img src="${source}" alt="picture" width="180" />\n\nFirst paragraph\n\nSecond paragraph\n\n## End\n`,
    { preferences: { language: 'en', compactMode: false } }
  )
  try {
    const picture = page.locator('.mu-embedded-picture img')
    const bar = page.locator('.mu-image-toolbar')
    const paragraph = page.locator('.mu-paragraph-content').filter({ hasText: 'Second paragraph' })
    const container = page.locator('.mu-container').filter({ has: picture })
    await container.evaluate(el => el.style.setProperty('max-width', '900px'))
    await picture.hover()
    await bar.locator('.item.center').click()
    await expect(page.locator('.mu-embedded-picture.center')).toHaveCount(1)
    await picture.hover()
    await bar.locator('.item.wrap-left').click()
    await expect(page.locator('.mu-embedded-picture')).toHaveCSS('float', 'left')
    const textLeft = await paragraph.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getBoundingClientRect().left
    })
    const bounds = await rect(picture)
    expect(textLeft).toBeGreaterThanOrEqual(bounds.x + bounds.width)
    expect((await rect(page.locator('.mu-atx-heading').last())).y).toBeGreaterThanOrEqual(bounds.y + bounds.height - 1)
    await container.evaluate(el => el.style.setProperty('max-width', '500px'))
    await expect(page.locator('.mu-embedded-picture')).toHaveCSS('float', 'none')
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFileSync(filePath, 'utf8')).toContain('data-am-layout="wrap-left"')
    expect(readFileSync(filePath, 'utf8')).toContain('width="180"')
    await clickMenuById(app, 'undoMenuItem')
    await expect(page.locator('.mu-embedded-picture.center')).toHaveCount(1)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('layout updates one reference without changing the shared definition', async() => {
  const path = test.info().outputPath('layout.md')
  writeFileSync(test.info().outputPath('leaf.svg'), svg)
  writeFileSync(path, '![first][leaf]\n\n![second][leaf]\n\n[leaf]: leaf.svg "Caption"')
  const { app, page } = await launchWithDoc(path, { preferences: { language: 'en' } })
  try {
    await page.locator('.mu-image-marked-text + img').last().hover()
    await page.locator('.mu-image-toolbar .item.wrap-right').click()
    await expect(page.locator('.mu-wrap-image')).toHaveCSS('float', 'right')
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFileSync(path, 'utf8')).toContain('data-am-layout="wrap-right"')
    const saved = readFileSync(path, 'utf8')
    expect(saved).toContain('![first][leaf]')
    expect(saved).toContain('[leaf]: leaf.svg "Caption"')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('right-click layout survives save, source mode and reopening the same file', async() => {
  const file = test.info().outputPath('image-layout.md')
  writeFileSync(file, `![leaf](${source})\n`)
  const options = { preferences: { language: 'en', autoSave: false } }
  const { app, page } = await launchWithDoc(file, options)
  try {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeAllListeners('mt::menu::popup')
      ipcMain.on('mt::menu::popup', (event, template: MenuTemplate) => {
        const menu = template.find(item => item.label === 'Image layout')
        const item = menu?.submenu?.find(item => item.label === 'Align Right')
        if (item?.enabled) event.sender.send('mt::menu::click', { id: item.id })
        event.sender.send('mt::menu::closed', {})
      })
    })
    await page.locator('.mu-embedded-picture img').click({ button: 'right' })
    await expect(page.locator('.mu-embedded-picture.right')).toHaveCount(1)
    await enterSourceMode(page, app)
    await exitSourceMode(page, app)
    await expect(page.locator('.mu-embedded-picture.right')).toHaveCount(1)
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('data-align="right"')
    expect(readFileSync(file, 'utf8')).toContain(source)
  } finally {
    await app.close()
  }
  const reopened = await launchWithDoc(file, options)
  try {
    await expect(reopened.page.locator('.mu-embedded-picture.right img')).toBeVisible()
    await expectNoRendererErrors(reopened.app)
  } finally {
    await reopened.app.close()
  }
})

test('layout changes preserve adjacent emphasis and an image-only Setext heading on reopen', async() => {
  const file = test.info().outputPath('layout-blocks.md')
  writeFileSync(test.info().outputPath('leaf.svg'), svg)
  writeFileSync(file, '![first](leaf.svg)\n**green**\n\n![second](leaf.svg)\n---\n')
  const options = { preferences: { language: 'en', autoSave: false } }
  const { app, page } = await launchWithDoc(file, options)
  try {
    const first = page.locator('.mu-paragraph-content img').first()
    await first.hover()
    await page.locator('.mu-image-toolbar .item.center').click()
    await expect(page.locator('.mu-paragraph-content .center')).toHaveCount(1)
    await first.hover()
    await page.locator('.mu-image-toolbar .item.inline').click()
    await expect(page.locator('.mu-paragraph-content .center')).toHaveCount(0)
    await page.getByRole('img', { name: 'second' }).hover()
    await page.locator('.mu-image-toolbar .item.center').click()
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('data-align="center"')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
  const reopened = await launchWithDoc(file, options)
  try {
    await expect(reopened.page.locator('.mu-paragraph-content strong')).toContainText('green')
    await expect(reopened.page.locator('h2.mu-setext-heading .center img')).toBeVisible()
    await expectNoRendererErrors(reopened.app)
  } finally {
    await reopened.app.close()
  }
})

test('exported image flow works in standalone HTML and print', async() => {
  test.setTimeout(60000)
  const markdown = [
    '# Contents', `<img src="${source}" width="140" data-am-layout="wrap-left" />`,
    'Beside the picture', '## Section', `<img src="${source}" width="100" data-align="left" />`
  ].join('\n\n')
  const { app, page } = await launchWithMarkdown(markdown, { preferences: { editorLineWidth: '720px' } })
  try {
    const html = test.info().outputPath('pictures.html')
    const pdf = test.info().outputPath('pictures.pdf')
    for (const [type, file] of [['styledHtml', html], ['pdf', pdf]] as const) {
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async() => ({ canceled: false, filePath })
      }, file)
      await sendIpcToRenderer(app, 'mt::show-export-dialog', type)
      await page.locator('.print-settings-dialog .button-primary').click()
      await expect.poll(() => existsSync(file) ? statSync(file).size : 0, { timeout: 20000 }).toBeGreaterThan(0)
    }
    expect(readFileSync(pdf).subarray(0, 4).toString()).toBe('%PDF')
    const opening = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }) => new BrowserWindow({ show: false }).loadURL('about:blank'))
    const reader = await opening
    await reader.setViewportSize({ width: 1200, height: 900 })
    await reader.goto(pathToFileURL(html).href)
    for (const media of ['screen', 'print'] as const) {
      await reader.emulateMedia({ media })
      await expect(reader.locator('img.mu-wrap-image')).toHaveCSS('float', 'left')
      await expect(reader.locator('img[data-align="left"]')).toHaveCSS('display', 'block')
      const bounds = await rect(reader.locator('img.mu-wrap-image'))
      expect((await rect(reader.locator('h2'))).y).toBeGreaterThanOrEqual(bounds.y + bounds.height - 1)
    }
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('keyboard layout changes leave unsized files unsized and let full-width images fall back', async() => {
  const file = test.info().outputPath('keyboard.md')
  writeFileSync(test.info().outputPath('leaf.svg'), svg)
  writeFileSync(file, '![first](leaf.svg)\n\nWords\n\n<img src="leaf.svg" alt="second" width="100%" data-am-layout="wrap-right" />')
  const { app, page } = await launchWithDoc(file, { preferences: { language: 'en', compactMode: false } })
  try {
    const first = page.locator('.mu-inline-image img[alt="first"]')
    const toolbar = page.locator('.mu-image-toolbar')
    await first.click()
    await page.keyboard.press('Alt+F10')
    await expect(toolbar.locator('.edit')).toBeFocused()
    for (let index = 0; index < 5; index++) await page.keyboard.press('Tab')
    await expect(toolbar.locator('.item.wrap-left')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('.mu-wrap-image')).toHaveCSS('float', 'left')
    expect((await rect(first)).width).toBeLessThanOrEqual((await rect(page.locator('.mu-container'))).width / 2)
    await expect(first).not.toHaveAttribute('width')
    await expect(page.locator('.mu-wrap-block')).toHaveCSS('float', 'none')
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('data-am-layout="wrap-left"')
    expect(readFileSync(file, 'utf8').split('Words')[0]).not.toContain('width=')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('height-limited embedded pictures keep their chosen edge in compact mode', async() => {
  const tag = (side: string) => `<img src="${source}" width="180" height="240" data-align="${side}" />`
  const { app, page } = await launchWithMarkdown([tag('left'), tag('right')].join('\n\n'), {
    preferences: { compactMode: true, compactImageMaxHeight: 100 }
  })
  try {
    for (const side of ['left', 'right']) {
      const image = page.locator(`.mu-compact-limited .mu-embedded-picture.${side}`)
      await expect(image).toHaveCount(1)
      const bounds = await rect(image)
      const picture = await rect(image.locator('img'))
      const distance = side === 'left' ? picture.x - bounds.x : bounds.x + bounds.width - picture.x - picture.width
      expect(Math.abs(distance)).toBeLessThanOrEqual(1)
    }
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})
