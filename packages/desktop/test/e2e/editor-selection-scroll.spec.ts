import { expect, test, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { clickMenuById, enterSourceMode, exitSourceMode, launchWithMarkdown } from './helpers'

const paragraphs = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n')
const code = Array.from({ length: 150 }, (_, i) => `const value${i} = ${i}`).join('\n')

const scrollTopAfterLayout = (element: Locator) => element.evaluate(async el => {
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  return el.scrollTop
})

for (const paragraphCount of [12, 80]) {
  test(`switching source mode preserves the viewport after inserting an input box after ${paragraphCount} paragraphs`, async() => {
    const markdown = paragraphs.split('\n\n').slice(0, paragraphCount).join('\n\n')
    const { app, page } = await launchWithMarkdown(`${markdown}\n`, { preferences: { language: 'en' } })
    try {
      const editor = page.locator('.editor-component')
      const lastParagraph = editor.getByText(`Paragraph ${paragraphCount}.`, { exact: true })
      await editor.getByText('Paragraph 1.', { exact: true }).click()
      await page.keyboard.press('ControlOrMeta+End')
      await lastParagraph.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await lastParagraph.click()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
      await page.keyboard.press('Enter')
      await page.keyboard.type('/input')
      await page.locator('.mu-quick-insert [data-label="input-box"]').click()
      const input = editor.locator('[data-input-box]')
      await expect(input).toBeInViewport()
      await input.click()
      await input.evaluate(el => el.scrollIntoView({ block: 'center' }))
      const inputInset = () => input.evaluate(el => {
        const viewport = el.closest('.editor-component')
        if (!viewport) throw new Error('Missing editor viewport')
        return el.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      })
      const scrollTop = await scrollTopAfterLayout(editor)
      expect(scrollTop).toBeGreaterThan(100)
      const before = await inputInset()
      const scrollbar = page.getByRole('scrollbar', { name: 'note.md' })
      const scrollbarCount = await scrollbar.count()
      const scrollProgress = scrollbarCount ? await scrollbar.getAttribute('aria-valuenow') : null

      await enterSourceMode(page, app)
      await expect(page.locator('.source-code .CodeMirror')).toContainText('```input')
      await exitSourceMode(page, app)

      await expect(input).toBeInViewport()
      expect(await inputInset()).toBeCloseTo(before, 0)
      if (scrollProgress !== null) await expect(scrollbar).toHaveAttribute('aria-valuenow', scrollProgress)
      else expect(await scrollTopAfterLayout(editor)).toBe(scrollTop)
    } finally {
      await app.close()
    }
  })
}

test('Backspace at the table edge keeps a visible destination caret from scrolling the editor', async() => {
  const before = Array.from({ length: 10 }, (_, i) => `Before ${i + 1}.`).join('\n\n')
  const after = Array.from({ length: 35 }, (_, i) => `After ${i + 1}.`).join('\n\n')
  const { app, page } = await launchWithMarkdown(`${before}\n\n| Header |\n| --- |\n| Cell |\n\n${after}\n`)
  try {
    const editor = page.locator('.editor-component')
    const table = editor.locator('.mu-table')
    const next = editor.getByText('After 1.', { exact: true })
    await next.evaluate(el => {
      type ContentElement = HTMLElement & {
        __MUYA_BLOCK__: { setCursor(start: number, end: number, update: boolean): void }
      }
      const content = el.closest<ContentElement>('.mu-paragraph-content')
      if (!content) throw new Error('Missing paragraph content')
      content.__MUYA_BLOCK__.setCursor(0, 0, true)
    })
    await table.evaluate(el => {
      const viewport = el.closest('.editor-component')
      if (!viewport) throw new Error('Missing editor viewport')
      viewport.scrollTop += el.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16
    })
    const scrollTop = await scrollTopAfterLayout(editor)
    expect(scrollTop).toBeGreaterThan(100)
    await page.keyboard.press('Backspace')
    await expect(editor.locator('.mu-table-end-caret')).toBeVisible()
    expect(await scrollTopAfterLayout(editor)).toBe(scrollTop)
    await page.keyboard.press('Backspace')
    await expect(table).toHaveCount(0)
    expect(await next.evaluate(el => el.contains(window.getSelection()?.focusNode ?? null))).toBe(true)
    await expect(next).toBeInViewport()
    expect(await scrollTopAfterLayout(editor)).toBe(scrollTop)
  } finally {
    await app.close()
  }
})

for (const axis of ['column', 'row'] as const) {
  test(`resizing a ${axis} in the last table keeps the viewport and the opening caret`, async() => {
    const layout = '<!-- table-layout: col-widths="1:95,2:81" row-min-heights="1:148,2:76" -->'
    const diagram = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="880"/>').toString('base64')
    const spacing = `![Diagram](data:image/svg+xml;base64,${diagram})`
    const { app, page, filePath } = await launchWithMarkdown(`# Start\n\n${spacing}\n\n${layout}\n\n| | |\n| --- | --- |\n| | |\n`)
    try {
      const editor = page.locator('.editor-component')
      const title = editor.locator('h1')
      const caretInTitle = () => title.evaluate(el => el.contains(window.getSelection()?.focusNode ?? null))
      await expect.poll(caretInTitle).toBe(true)
      const cell = editor.locator('.mu-table-inner td').first()
      await cell.evaluate(el => el.scrollIntoView({ block: 'center' }))
      const before = await scrollTopAfterLayout(editor)
      expect(before).toBeGreaterThan(100)
      const box = await cell.boundingBox()
      if (!box) throw new Error('Missing header cell')
      const column = axis === 'column'
      const x = box.x + (column ? box.width - 2 : box.width / 2)
      const y = box.y + (column ? box.height / 2 : box.height - 2)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + (column ? 12 : 0), y + (column ? 0 : 12), { steps: 4 })
      await page.mouse.up()
      expect(await scrollTopAfterLayout(editor)).toBe(before)
      expect(await caretInTitle()).toBe(true)
      await clickMenuById(app, 'fileSaveMenuItem')
      const expectedSize = column ? 'col-widths="1:107,2:69"' : 'row-min-heights="1:160,2:64"'
      await expect.poll(() => readFileSync(filePath, 'utf8')).toContain(expectedSize)
      await page.keyboard.press('ArrowRight')
      await expect(title).toBeInViewport()
    } finally {
      await app.close()
    }
  })
}

test('pasting long code in an empty capped block keeps the code and caret visible', async() => {
  const { app, page } = await launchWithMarkdown(`Heading\n\n~~~js\n~~~\n\n${paragraphs}`)
  try {
    const editor = page.locator('.editor-component')
    const viewport = editor.locator('.mu-code')
    const content = viewport.locator('.mu-codeblock-content')
    await content.click()
    const before = await scrollTopAfterLayout(editor)
    await content.evaluate((el, text) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, code)
    await expect(content).toHaveJSProperty('textContent', code)
    await expect(viewport).toHaveClass(/mu-compact-limited/)
    expect(await scrollTopAfterLayout(editor)).toBe(before)
    expect(await viewport.evaluate(el => {
      const selection = window.getSelection()
      if (!selection?.rangeCount) return false
      const caret = selection.getRangeAt(0)
      const rect = caret.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return caret.collapsed && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
    })).toBe(true)
    await page.keyboard.insertText(';')
    await expect(content).toHaveJSProperty('textContent', code + ';')
  } finally {
    await app.close()
  }
})

test('selecting a code block and escalating from a paragraph to the document preserve scroll', async() => {
  const { app, page } = await launchWithMarkdown(`Heading\n\n~~~\n${code}\n~~~\n\n${paragraphs}`, { preferences: { selectAllBehavior: 'progressive' } })
  try {
    const editor = page.locator('.editor-component')
    const viewport = editor.locator('.mu-code')
    await expect(viewport).toHaveClass(/mu-compact-limited/)
    await viewport.evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
    await viewport.click({ position: { x: 20, y: 30 } })
    const codeTop = await scrollTopAfterLayout(viewport)
    const beforeCode = await scrollTopAfterLayout(editor)
    const editorWindow = await app.browserWindow(page)
    const selectAll = () => editorWindow.evaluate((win, modifiers) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers })
    }, [process.platform === 'darwin' ? 'meta' : 'control'])
    const selected = () => page.evaluate(() => window.getSelection()?.toString())
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async text => { Object.assign(globalThis, { copiedSelection: text }) }
    })
    const copySelection = async() => {
      await page.keyboard.press('ControlOrMeta+c')
      return app.evaluate(() => Reflect.get(globalThis, 'copiedSelection'))
    }
    await selectAll()
    await expect.poll(copySelection).toBe(code)
    expect(await scrollTopAfterLayout(editor)).toBe(beforeCode)
    expect(await scrollTopAfterLayout(viewport)).toBe(codeTop)

    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+End')
    const paragraph = editor.getByText('Paragraph 80.', { exact: true })
    await paragraph.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await paragraph.click()
    const beforeParagraph = await scrollTopAfterLayout(editor)
    await selectAll()
    await expect.poll(selected).toBe('Paragraph 80.')
    expect(await scrollTopAfterLayout(editor)).toBe(beforeParagraph)
    await selectAll()
    await expect.poll(copySelection).toMatch(/^Heading[\s\S]*Paragraph 80\./)
    expect(await scrollTopAfterLayout(editor)).toBe(beforeParagraph)
  } finally {
    await app.close()
  }
})
