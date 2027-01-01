import { expect, test } from '@playwright/test'
import type { Muya } from '@muyajs/core'
import type * as CodeMirror from '@/codeMirror'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  clickMenuById, enterSourceMode, expectNoRendererErrors, getMarkdownContent, launchElectron,
  launchWithDoc, launchWithMarkdown, sendIpcToRenderer, type LaunchOptions
} from './helpers'

const foldButton = (page: Page) => page.locator('.top-format-fold')
const toolbar = (page: Page) => page.getByRole('group', { name: 'Top formatting toolbar' })
const fontList = (page: Page) => page.getByRole('listbox', { name: 'Font family' })
const collapseButton = (page: Page) => toolbar(page).getByRole('button', { name: 'Collapse formatting toolbar' })

type ContentElement = HTMLElement & {
  __MUYA_BLOCK__: { muya: Muya; text: string; setCursor: (start: number, end: number, update: boolean) => void }
}

async function selectWysiwygText(content: Locator, text: string, length = text.length) {
  await content.click()
  await content.evaluate((element, { text, length }) => {
    const block = (element as ContentElement).__MUYA_BLOCK__
    const offset = block.text.indexOf(text)
    if (offset < 0) throw new Error('Text is outside the content block')
    block.setCursor(offset, offset + length, true)
  }, { text, length })
}

async function selectSourceText(page: Page, text: string, range = { start: 0, end: text.length }) {
  await page.locator('.source-code .CodeMirror').evaluate((element, { text, range }) => {
    const cm = (element as Element & { CodeMirror?: CodeMirror.Editor }).CodeMirror
    if (!cm) throw new Error('Source editor not initialized')
    const offset = cm.getValue().indexOf(text)
    if (offset < 0) throw new Error('Selected text is outside the source window')
    cm.focus()
    cm.setSelection(cm.posFromIndex(offset + range.start), cm.posFromIndex(offset + range.end))
  }, { text, range })
}

async function launchDraft(markdown: string, preferences: LaunchOptions['preferences'] = {}) {
  const launched = await launchElectron([], { preferences: { language: 'en', ...preferences }, suppressErrorDialog: true })
  await sendIpcToRenderer(launched.app, 'mt::new-untitled-tab', true, markdown)
  return launched
}

async function openToolbarSetting(app: ElectronApplication, editor: Page) {
  const opened = app.waitForEvent('window')
  await editor.evaluate(() => window.electron.ipcRenderer.send('mt::open-setting-window'))
  const settings = await opened
  await settings.locator('.pref-sidebar input').fill('showTopFormatToolbar')
  await settings.getByRole('option', { name: 'Editing Top formatting toolbar' }).click()
  return settings.locator('#setting-showTopFormatToolbar')
}

test('the toolbar starts collapsed and its settings switch hides both the controls and arrow', async() => {
  const { app, page } = await launchDraft('Weekly plan\n')
  try {
    await page.locator('.editor-component .mu-paragraph-content', { hasText: 'Weekly plan' }).click()
    const fold = foldButton(page)
    await expect(fold).toHaveAttribute('aria-expanded', 'false')
    await expect(toolbar(page)).toBeHidden()
    await fold.focus()
    await expect(fold).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(toolbar(page)).toBeVisible()
    await expect(fold).toHaveCount(0)
    await expect(collapseButton(page)).toBeFocused()
    await collapseButton(page).press('Enter')
    await expect(toolbar(page)).toBeHidden()
    await expect(fold).toBeFocused()
    await fold.click()

    const preference = await openToolbarSetting(app, page)
    await expect(preference.getByRole('switch')).toBeChecked()
    await preference.locator('.el-switch__core').click()
    await expect(fold).toHaveCount(0)
    await expect(toolbar(page)).toHaveCount(0)
    await preference.locator('.el-switch__core').click()
    await expect(fold).toHaveAttribute('aria-expanded', 'false')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

for (const mode of ['wysiwyg', 'split', 'source'] as const) {
  const modePreferences = {
    editorLayout: mode === 'split' ? 'split' : 'wysiwyg',
    sourceCodeModeEnabled: mode === 'source'
  } as const

  test('formats chemical formulas with superscript/subscript and continuous typing in ' + mode, async() => {
    const { app, page } = await launchDraft('H2O and Fe3+\n', modePreferences)
    try {
      await foldButton(page).click()
      const controls = toolbar(page)
      const sup = controls.getByRole('button', { name: 'Superscript', exact: true })
      const sub = controls.getByRole('button', { name: 'Subscript', exact: true })
      await expect(sup).toBeVisible()
      await expect(sub).toBeVisible()
      await expect(sup.locator('sup')).toHaveText('2')
      await expect(sub.locator('sub')).toHaveText('2')

      const order = await controls.locator('.top-format-commands button').evaluateAll(els =>
        els.map(el => el.getAttribute('aria-label'))
      )
      const delIndex = order.indexOf('Strikethrough')
      expect(order.slice(delIndex, delIndex + 4)).toEqual(['Strikethrough', 'Superscript', 'Subscript', 'Hyperlink'])

      const content = page.locator('.editor-component .mu-paragraph-content').first()
      const readMarkdown = () => mode === 'wysiwyg'
        ? content.evaluate(el => (el as ContentElement).__MUYA_BLOCK__.muya.getMarkdown())
        : getMarkdownContent(page, app)
      const selectRange = async(target: string, range?: { start: number; end: number }) => {
        if (mode === 'wysiwyg') {
          await content.click()
          await content.evaluate((element, { target, range }) => {
            const block = (element as ContentElement).__MUYA_BLOCK__
            const offset = block.text.indexOf(target)
            if (offset < 0) throw new Error(`Missing target ${target} in ${block.text}`)
            const start = offset + (range?.start ?? 0)
            const end = offset + (range?.end ?? target.length)
            block.setCursor(start, end, true)
          }, { target, range })
        } else {
          await selectSourceText(page, target, range ?? { start: 0, end: target.length })
        }
      }

      await selectRange('2')
      await sub.click()
      await expect.poll(readMarkdown).toContain('H<sub>2</sub>O and Fe3+')
      await expect(sub).toHaveAttribute('aria-pressed', 'true')
      await sub.click()
      await expect.poll(readMarkdown).toContain('H2O and Fe3+')
      await expect(sub).toHaveAttribute('aria-pressed', 'false')
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(readMarkdown).toContain('H<sub>2</sub>O and Fe3+')

      await selectRange('3+')
      await sup.click()
      await expect.poll(readMarkdown).toContain('H<sub>2</sub>O and Fe<sup>3+</sup>')
      await expect(sup).toHaveAttribute('aria-pressed', 'true')
      await sub.click()
      await expect.poll(readMarkdown).toContain('H<sub>2</sub>O and Fe<sub>3+</sub>')
      await expect(sub).toHaveAttribute('aria-pressed', 'true')
      await expect(sup).toHaveAttribute('aria-pressed', 'false')

      await selectRange('3+', { start: 1, end: 2 })
      await sup.click()
      await expect.poll(readMarkdown).toContain('H<sub>2</sub>O and Fe<sub>3</sub><sup>+</sup>')
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(readMarkdown).toContain('H<sub>2</sub>O and Fe<sub>3+</sub>')

      await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '')
      const activeContent = page.locator('.editor-component .mu-paragraph-content').first()
      const readActive = () => mode === 'wysiwyg'
        ? activeContent.evaluate(el => (el as ContentElement).__MUYA_BLOCK__.muya.getMarkdown())
        : getMarkdownContent(page, app)
      if (mode === 'wysiwyg') {
        await activeContent.click()
      } else {
        await page.locator('.source-code .cm-content').click()
      }
      await expect(sub).toBeEnabled()
      await sub.click()
      await page.keyboard.type('2')
      await expect.poll(readActive).toContain('<sub>2</sub>')

      await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '')
      if (mode === 'wysiwyg') {
        await activeContent.click()
      } else {
        await page.locator('.source-code .cm-content').click()
      }
      await page.keyboard.type('SO')
      await sub.click()
      await page.keyboard.type('4')
      await expect.poll(readActive).toContain('SO<sub>4</sub>')
      if (mode === 'wysiwyg') {
        await activeContent.evaluate(el => {
          const block = (el as ContentElement).__MUYA_BLOCK__
          block.setCursor(block.text.length, block.text.length, true)
        })
      } else {
        await page.locator('.source-code .CodeMirror').evaluate(el => {
          const cm = (el as Element & { CodeMirror?: CodeMirror.Editor }).CodeMirror
          if (!cm) throw new Error('Source editor not initialized')
          cm.focus()
          cm.setCursor(cm.posFromIndex(cm.getValue().length))
        })
      }
      await expect(sub).toHaveAttribute('aria-pressed', 'false')
      await sup.click()
      await page.keyboard.type('2-')
      await expect.poll(readActive).toContain('SO<sub>4</sub><sup>2-</sup>')
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })

  test('protects inline code from superscript and subscript in ' + mode, async() => {
    const { app, page } = await launchDraft('H3O and `H2O`\n', modePreferences)
    try {
      await foldButton(page).click()
      const controls = toolbar(page)
      const sup = controls.getByRole('button', { name: 'Superscript', exact: true })
      const sub = controls.getByRole('button', { name: 'Subscript', exact: true })
      const select = (text: string) => mode === 'wysiwyg'
        ? selectWysiwygText(page.locator('.editor-component .mu-paragraph-content').first(), text)
        : selectSourceText(page, text)
      await select('3')
      await expect(sup).toBeEnabled()
      await expect(sub).toBeEnabled()
      await select('2')
      await expect(sup).toBeDisabled()
      await expect(sub).toBeDisabled()
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })

  test('disables superscript and subscript when HTML is disabled in ' + mode, async() => {
    const { app, page } = await launchDraft('H2O\n', { ...modePreferences, isHtmlEnabled: false })
    try {
      await foldButton(page).click()
      const controls = toolbar(page)
      if (mode === 'wysiwyg') {
        await selectWysiwygText(page.locator('.editor-component .mu-paragraph-content').first(), '2')
      } else {
        await selectSourceText(page, '2')
      }
      await expect(controls.getByRole('button', { name: 'Superscript', exact: true })).toBeDisabled()
      await expect(controls.getByRole('button', { name: 'Subscript', exact: true })).toBeDisabled()
      await expect(controls.locator('.mark-sup')).toHaveAccessibleDescription(/HTML/i)
      await expect(controls.locator('.mark-sub')).toHaveAccessibleDescription(/HTML/i)
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })
}

test('the expanded toolbar has no close button and only the setting hides it', async() => {
  const { app, page } = await launchDraft('Weekly plan\n')
  try {
    const directory = await app.evaluate(({ app }) => app.getPath('userData'))
    const toolbarPreference = async() => {
      const saved = JSON.parse(await readFile(join(directory, 'preferences.json'), 'utf8'))
      return saved.showTopFormatToolbar
    }
    await foldButton(page).click()
    await expect(toolbar(page)).toBeVisible()
    await expect(toolbar(page).getByRole('button', { name: 'Close formatting toolbar' })).toHaveCount(0)
    await expect(page.locator('.format-toolbar-feedback')).toHaveCount(0)

    const preference = await openToolbarSetting(app, page)
    await expect(preference.getByRole('switch')).toBeChecked()
    await preference.locator('.el-switch__core').click()
    await expect(foldButton(page)).toHaveCount(0)
    await expect(toolbar(page)).toHaveCount(0)
    await expect.poll(toolbarPreference).toBe(false)

    await preference.locator('.el-switch__core').click()
    await expect(foldButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(toolbarPreference).toBe(true)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('formats the original WYSIWYG selection when toolbar controls take focus', async() => {
  const { app, page } = await launchDraft('Weekly plan\n')
  try {
    const content = page.locator('.editor-component .mu-paragraph-content', { hasText: 'Weekly plan' })
    await content.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await foldButton(page).click()
    const controls = toolbar(page)
    const size = controls.getByRole('textbox', { name: 'Font size' })
    await expect(size).toBeEnabled()
    await size.fill('23.5')
    await size.press('Enter')
    await controls.getByRole('button', { name: 'Colors' }).click()
    await page.getByRole('button', { name: 'Red (#e64340)' }).click()
    await controls.getByRole('combobox', { name: 'Font family' }).click()
    await fontList(page).getByRole('option', { name: 'Serif', exact: true }).click()

    const blockType = controls.getByRole('combobox', { name: 'Block type' })
    await expect(blockType.locator('option[value="pre"]')).toBeDisabled()
    await blockType.focus()
    await blockType.selectOption('heading 2')
    await expect(page.locator('.editor-component h2')).toContainText('Weekly plan')
    await enterSourceMode(page, app)
    await expect.poll(() => getMarkdownContent(page, app)).toContain(
      '## <span style="color:#e64340;font-size:23.5px;font-family:serif">Weekly plan</span>'
    )
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('keeps a mouse selection visible while choosing a font and restores it on Escape or selection', async() => {
  const original = 'Before chosen after\n'
  const { app, page } = await launchDraft(original)
  try {
    await foldButton(page).click()
    const content = page.locator('.editor-component .mu-paragraph-content', { hasText: 'chosen' })
    const family = toolbar(page).getByRole('combobox', { name: 'Font family' })
    const arrow = toolbar(page).locator('.toolbar-font-family .el-select__suffix')
    const nativeSelection = () => page.evaluate(() => {
      const selection = document.getSelection()
      return [selection?.toString(), selection?.direction]
    })
    const highlightedText = () => page.evaluate(() =>
      Array.from(CSS.highlights.get('format-toolbar-selection') ?? [], range => range.toString()))
    const bounds = await content.evaluate(element => {
      const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
      if (!text?.textContent) throw new Error('Missing paragraph text')
      const start = text.textContent.indexOf('chosen')
      const range = document.createRange()
      range.setStart(text, start)
      range.setEnd(text, start + 'chosen'.length)
      const { left, right, top, bottom } = range.getBoundingClientRect()
      return { left, right, y: (top + bottom) / 2 }
    })
    await page.mouse.move(bounds.right - 0.1, bounds.y)
    await page.mouse.down()
    await page.mouse.move(bounds.left + 0.1, bounds.y, { steps: 10 })
    await page.mouse.up()
    const selected = ['chosen', 'backward']
    await expect.poll(nativeSelection).toEqual(selected)

    await arrow.click()
    await expect(family).toBeFocused()
    await expect(fontList(page)).toBeVisible()
    await expect.poll(highlightedText).toEqual(['chosen'])
    const colors = await content.evaluate(element => [
      getComputedStyle(element, '::selection').backgroundColor,
      getComputedStyle(element, '::highlight(format-toolbar-selection)').backgroundColor
    ])
    expect(colors[1]).toBe(colors[0])
    await family.press('Escape')
    await expect(fontList(page)).toBeHidden()
    await expect(page.locator('.editor-component')).toBeFocused()
    await expect.poll(nativeSelection).toEqual(selected)
    await expect.poll(highlightedText).toEqual([])

    await family.focus()
    await family.press('ArrowDown')
    await family.fill('Mono')
    await expect.poll(highlightedText).toEqual(['chosen'])
    const option = fontList(page).getByRole('option', { name: 'Monospace', exact: true })
    await option.click()
    const styled = content.locator('span[style]')
    await expect(styled).toHaveText('chosen')
    await expect(styled).toHaveCSS('font-family', 'monospace')
    await expect.poll(nativeSelection).toEqual(selected)
    await arrow.click()
    await option.click()
    await expect(page.locator('.editor-component')).toBeFocused()
    await expect.poll(nativeSelection).toEqual(selected)
    await arrow.click()
    await expect(fontList(page)).toBeVisible()
    await content.click({ position: { x: 2, y: 8 } })
    await expect(fontList(page)).toBeHidden()
    await expect.poll(highlightedText).toEqual([])
    await expect.poll(async() => (await nativeSelection())[0]).toBe('')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect(styled).toHaveCount(0)
    await expect(content).toHaveText(original.trimEnd())
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('saves a custom size and a searchable installed font on just the selected text', async() => {
  const original = 'Before chosen after\n'
  const options = { preferences: { language: 'en' }, suppressErrorDialog: true }
  const { app, page, filePath } = await launchWithMarkdown(original, options)
  let font: string
  try {
    font = await page.evaluate(async() => {
      const fonts = (await window.fonts.list()).map(name => name.replace(/^"(.*)"$/, '$1'))
      return fonts.find(name => name.includes(' ')) ?? fonts[0]
    })
    expect(font).toBeTruthy()
    const content = page.locator('.editor-component .mu-paragraph-content', { hasText: 'chosen' })
    await selectWysiwygText(content, 'chosen')
    await foldButton(page).click()
    const family = toolbar(page).getByRole('combobox', { name: 'Font family' })
    await family.fill(font)
    await fontList(page).getByRole('option', { name: font, exact: true }).click()
    const styled = content.locator('span[style]')
    await expect(styled).toHaveText('chosen')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect(styled).toHaveCount(0)
    await selectWysiwygText(content, 'chosen')
    await family.fill(font)
    await fontList(page).getByRole('option', { name: font, exact: true }).click()
    const size = toolbar(page).getByRole('textbox', { name: 'Font size' })
    await size.fill('63.75')
    await size.press('Enter')
    await expect(styled).toHaveText('chosen')
    await expect(styled).toHaveCSS('font-size', '63.75px')
    await clickMenuById(app, 'fileSaveMenuItem')
    await expect.poll(() => readFile(filePath, 'utf8')).toMatch(/Before <span style="font-size:63\.75px;font-family:[^"]+">chosen<\/span> after/)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }

  const reopened = await launchWithDoc(filePath, options)
  try {
    const { page } = reopened
    const content = page.locator('.editor-component .mu-paragraph-content', { hasText: 'chosen' })
    const styled = content.locator('span[style]')
    await expect(styled).toHaveCSS('font-size', '63.75px')
    const familyCss = await page.evaluate(name => {
      const { style } = document.createElement('span')
      style.fontFamily = JSON.stringify(name)
      return style.fontFamily
    }, font)
    await expect(styled).toHaveCSS('font-family', familyCss)
    await selectWysiwygText(content, 'chosen')
    await foldButton(page).click()
    const controls = toolbar(page)
    const size = controls.getByRole('textbox', { name: 'Font size' })
    await expect(size).toHaveValue('63.75px')
    await expect(controls.getByText(font, { exact: true })).toBeVisible()
    await size.fill('-3px')
    await size.press('Enter')
    await expect.poll(() => size.evaluate(input => (input as HTMLInputElement).validity.valid)).toBe(false)
    await expect(styled).toHaveCSS('font-size', '63.75px')
    await size.press('Escape')
    await expect(size).toHaveValue('63.75px')
    await size.fill('')
    await size.press('Enter')
    await expect(styled).toHaveText('chosen')
    await expect(styled).toHaveCSS('font-family', familyCss)
    await expect(styled).not.toHaveAttribute('style', /font-size/)

    await selectWysiwygText(content, 'Before', 0)
    await expect(controls.getByText('Font family · Mixed')).toBeVisible()
    await controls.getByRole('combobox', { name: 'Font family' }).click()
    await fontList(page).getByRole('option', { name: 'Default', exact: true }).click()
    await expect(styled).toHaveCount(0)
    await expect(content).toHaveText(original.trimEnd())
    await expectNoRendererErrors(reopened.app)
  } finally {
    await reopened.app.close()
  }
})

test('uses the heading body for inline commands at a WYSIWYG caret', async() => {
  const original = 'Intro\n\n## Weekly plan ##\n\nTail\n'
  const { app, page } = await launchDraft(original)
  try {
    const content = page.locator('.editor-component h2 .mu-atxheading-content')
    const readMarkdown = () => content.evaluate(element => (element as ContentElement).__MUYA_BLOCK__.muya.getMarkdown())
    const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'
    await selectWysiwygText(content, 'plan', 0)
    await foldButton(page).click()

    const controls = toolbar(page)
    const bold = controls.getByRole('button', { name: 'Bold' })
    await bold.click()
    await expect.poll(readMarkdown).toBe(original.replace('Weekly plan', '**Weekly plan**'))
    await expect(bold).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press(undo)
    await expect.poll(readMarkdown).toBe(original)

    await selectWysiwygText(content, 'plan', 0)
    const presets = controls.getByRole('combobox', { name: 'Font size presets' })
    await presets.focus()
    await presets.selectOption('1.125em')
    await expect.poll(readMarkdown).toBe(original.replace('Weekly plan', '<span style="font-size:1.125em">Weekly plan</span>'))
    await page.keyboard.press(undo)
    await expect.poll(readMarkdown).toBe(original)

    await selectWysiwygText(content, 'plan', 0)
    await controls.getByRole('button', { name: 'Hyperlink' }).click()
    await page.keyboard.insertText('https://example.com')
    await expect.poll(readMarkdown).toBe(original.replace('Weekly plan', '[Weekly plan](https://example.com)'))
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('turns only the selected text into a heading and preserves surrounding bold text', async() => {
  const original = '开头 **甲乙丙丁戊** 结尾\n'
  const { app, page } = await launchDraft(original)
  try {
    const content = page.locator('.editor-component .mu-paragraph-content', { hasText: '甲乙丙丁戊' })
    await content.click()
    await content.evaluate(element => {
      const block = (element as ContentElement).__MUYA_BLOCK__
      const start = block.text.indexOf('丙丁')
      block.setCursor(start + 2, start, true)
    })

    const editor = page.locator('.editor-component')
    const readMarkdown = () => editor.locator('.mu-content').first().evaluate(element =>
      (element as ContentElement).__MUYA_BLOCK__.muya.getMarkdown())
    await foldButton(page).click()
    await toolbar(page).getByRole('combobox', { name: 'Block type' }).selectOption('heading 2')
    await expect(editor.locator('h2')).toContainText('丙丁')
    await expect.poll(readMarkdown).toBe('开头 **甲乙**\n\n## **丙丁**\n\n**戊** 结尾\n')

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect.poll(readMarkdown).toBe(original)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

for (const mode of ['wysiwyg', 'source', 'split']) {
  test(`keeps toolbar controls stable and guards edits during IME composition in ${mode}`, async() => {
    const { app, page } = await launchDraft('hello world\n', mode === 'split' ? { editorLayout: 'split' } : {})
    try {
      if (mode === 'source') await enterSourceMode(page, app)
      const target = mode === 'wysiwyg' ? page.locator('.editor-component .mu-paragraph-content').first()
        : page.locator('.source-code .cm-content')
      await expect(target).toContainText('hello world')
      await foldButton(page).click()
      if (mode === 'wysiwyg') await selectWysiwygText(target, 'hello')
      else await selectSourceText(page, 'hello')
      const bold = toolbar(page).locator('.mark-strong')
      const block = toolbar(page).locator('.top-format-type')
      const read = () => mode === 'wysiwyg'
        ? target.evaluate(el => (el as ContentElement).__MUYA_BLOCK__.muya.getMarkdown())
        : getMarkdownContent(page, app)
      await expect(bold).toBeEnabled()
      await expect(block).toHaveValue('paragraph')
      await target.dispatchEvent('compositionstart', { data: '' })
      await expect(bold).toBeEnabled()
      await bold.click()
      await toolbar(page).locator('.mark-symbols').click()
      await expect(page.locator('.symbol-palette')).toHaveCount(0)
      await target.dispatchEvent('compositionend', { data: '' })
      await expect.poll(async() => (await read()).trim()).toBe('hello world')
      if (mode === 'wysiwyg') await selectWysiwygText(target, 'hello')
      else await selectSourceText(page, 'hello')
      const changes = await block.evaluateHandle(select => {
        let count = 0
        const observer = new MutationObserver(records => { count += records.length })
        observer.observe(select, { attributeFilter: ['disabled'] })
        return () => {
          observer.disconnect()
          return count
        }
      })
      const cdp = await page.context().newCDPSession(page)
      for (const [text, character] of [['ni', '你'], ['hao', '好']]) {
        await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
        await expect(block).toHaveValue('paragraph')
        await cdp.send('Input.insertText', { text: character })
      }
      await cdp.detach()
      await expect(target).toContainText('你好 world')
      expect(await changes.evaluate(stop => stop())).toBe(0)
      if (mode === 'wysiwyg') await selectWysiwygText(target, '你好')
      else await selectSourceText(page, '你好')
      await bold.click()
      await expect.poll(read).toContain('**你好** world')
      await expectNoRendererErrors(app)
    } finally {
      await app.close()
    }
  })
}

test('formats Markdown in source-only mode without opening a preview', async() => {
  const { app, page } = await launchDraft('Weekly plan\n\nTail\n')
  try {
    await enterSourceMode(page, app)
    await expect(page.locator('.document-body')).not.toHaveClass(/split-view/)
    await expect(page.locator('.top-format-center')).toBeHidden()
    await selectSourceText(page, 'Weekly plan')
    await foldButton(page).click()
    const controls = toolbar(page)
    await expect(controls.locator('.top-format-center')).toBeVisible()
    await controls.getByRole('button', { name: 'Bold' }).click()
    await expect.poll(() => getMarkdownContent(page, app)).toBe('**Weekly plan**\n\nTail\n')
    await controls.getByRole('combobox', { name: 'Block type' }).selectOption('heading 2')
    await expect.poll(() => getMarkdownContent(page, app)).toBe('## **Weekly plan**\n\nTail\n')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getMarkdownContent(page, app)).toBe('**Weekly plan**\n\nTail\n')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('keeps the split-view toolbar arrow on the right and applies commands to the source', async() => {
  const initial = '# Intro\n\n\nFormat me\n\nTail\n'
  const { app, page } = await launchDraft(initial, { editorLayout: 'split', splitSourcePosition: 'left' })
  try {
    const fold = foldButton(page)
    const editor = page.locator('.editor-with-tabs')
    const source = page.locator('.source-code')
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    const divider = page.getByRole('separator', { name: 'Resize split panes' })
    const arrowRightInset = async() => {
      const arrowBounds = await fold.boundingBox()
      const editorBounds = await editor.boundingBox()
      if (!arrowBounds || !editorBounds) throw new Error('Split editor or toolbar arrow not visible')
      return editorBounds.x + editorBounds.width - arrowBounds.x - arrowBounds.width
    }
    await expect(preview.getByText('Format me', { exact: true })).toBeVisible()
    await expect.poll(arrowRightInset).toBeCloseTo(8, 0)
    await selectSourceText(page, 'Format me')
    await fold.click()
    await toolbar(page).getByRole('button', { name: 'Bold' }).click()
    await expect(preview.locator('strong', { hasText: 'Format me' })).toBeVisible()
    await expect.poll(() => getMarkdownContent(page, app)).toBe(initial.replace('Format me', '**Format me**'))

    await collapseButton(page).click()
    await sendIpcToRenderer(app, 'mt::user-preference', { splitSourcePosition: 'right' })
    await expect(page.locator('.document-body')).toHaveClass(/source-right/)
    const previousRatio = await divider.getAttribute('aria-valuenow')
    await divider.press('ArrowLeft')
    await expect(divider).not.toHaveAttribute('aria-valuenow', previousRatio ?? '')
    await expect.poll(arrowRightInset).toBeCloseTo(8, 0)
    await fold.click()

    const size = toolbar(page).getByRole('textbox', { name: 'Font size' })
    await size.fill('17.75pt')
    await size.press('Tab')
    await expect(preview.locator('span[style="font-size:17.75pt"]', { hasText: 'Format me' })).toBeVisible()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect.poll(() => getMarkdownContent(page, app)).toBe(initial.replace('Format me', '**Format me**'))
    await expect(preview.locator('strong', { hasText: 'Format me' })).toBeVisible()

    await selectSourceText(page, 'Format me')
    const family = toolbar(page).getByRole('combobox', { name: 'Font family' })
    await family.click()
    await expect(fontList(page)).toBeVisible()
    await expect(source.locator('.CodeMirror-selected')).toBeVisible()
    await family.press('Escape')
    await expect(source.locator('.CodeMirror .cm-content')).toBeFocused()
    await expect(source.locator('.CodeMirror-selected')).toBeVisible()
    const blockType = toolbar(page).getByRole('combobox', { name: 'Block type' })
    await blockType.selectOption('heading 2')
    await expect(preview.locator('h2', { hasText: 'Format me' })).toBeVisible()
    await expect.poll(() => getMarkdownContent(page, app)).toBe(initial.replace('Format me', '## **Format me**'))
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('formats a source caret’s cell and an explicit substring in split view', async() => {
  const original = '| Full cell | Another cell |\n| --- | --- |\n| First | Second |\n'
  const { app, page } = await launchDraft(original, { editorLayout: 'split' })
  try {
    const readMarkdown = () => getMarkdownContent(page, app)
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    const cell = preview.locator('.mu-table-cell-content', { hasText: 'Full cell' })
    await expect(cell).toBeVisible()
    await selectSourceText(page, 'Full cell', { start: 5, end: 5 })
    await foldButton(page).click()
    const italic = toolbar(page).getByRole('button', { name: 'Italic' })
    await italic.click()
    await expect(cell.locator('em')).toHaveText('Full cell')
    await expect.poll(readMarkdown).toMatch(/^\| \*Full cell\* *\| Another cell \|/)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect.poll(readMarkdown).toBe(original)

    await selectSourceText(page, 'Full cell', { start: 5, end: 9 })
    await italic.click()
    await expect.poll(readMarkdown).toMatch(/^\| Full \*cell\* *\| Another cell \|/)
    await expect(preview.locator('.mu-table-cell-content').first().locator('em')).toHaveText('cell')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('formats a complete source block inside a partially loaded split document', async() => {
  const markdown = '# First section\n\nLocal target\n\n' + 'Long document paragraph.\n\n'.repeat(6000)
  const { app, page } = await launchDraft(markdown, { editorLayout: 'split' })
  try {
    await expect(page.locator('.document-body')).toHaveClass(/large-file-document/)
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    await expect(preview.getByText('Local target', { exact: true })).toBeVisible()
    await selectSourceText(page, 'Local target')
    await foldButton(page).click()
    await toolbar(page).getByRole('button', { name: 'Italic' }).click()
    await expect(preview.locator('em', { hasText: 'Local target' })).toBeVisible()
    await expect.poll(() => getMarkdownContent(page, app)).toContain('*Local target*')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('applies headings to the selected range in split view and undoes the source edit together', async() => {
  const original = 'Intro\n\n\nBefore [red blue green](/target) after.\n\nRelated [warm center cool][palette] details.\n\n' +
    'Tail alpha\n\nMiddle\n\nomega end.\n\n[palette]: /reference\n'
  const { app, page } = await launchDraft(original, { editorLayout: 'split' })
  try {
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    const headingType = toolbar(page).getByRole('combobox', { name: 'Block type' })
    const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'
    await expect(preview.getByText('Before', { exact: false }).first()).toBeVisible()
    await selectSourceText(page, 'blue')
    await foldButton(page).click()
    await headingType.selectOption('heading 2')
    await expect(preview.locator('h2').getByRole('link', { name: 'blue', exact: true })).toBeVisible()
    await expect.poll(() => getMarkdownContent(page, app)).toBe(original.replace(
      'Before [red blue green](/target) after.',
      'Before [red](/target)\n\n## [blue](/target)\n\n[green](/target) after.'
    ))
    await page.keyboard.press(undo)
    await expect.poll(() => getMarkdownContent(page, app)).toBe(original)

    await selectSourceText(page, 'center')
    await headingType.selectOption('heading 2')
    await expect(preview.locator('h2').getByRole('link', { name: 'center', exact: true })).toBeVisible()
    await expect.poll(() => getMarkdownContent(page, app)).toBe(original.replace(
      'Related [warm center cool][palette] details.',
      'Related [warm][palette]\n\n## [center][palette]\n\n[cool][palette] details.'
    ))
    await page.keyboard.press(undo)
    await expect.poll(() => getMarkdownContent(page, app)).toBe(original)

    await selectSourceText(page, 'alpha\n\nMiddle\n\nomega')
    await headingType.selectOption('heading 3')
    await expect(preview.locator('h3')).toContainText(['alpha', 'Middle', 'omega'])
    await expect.poll(() => getMarkdownContent(page, app)).toBe(original.replace(
      'Tail alpha\n\nMiddle\n\nomega end.',
      'Tail\n\n### alpha\n\n### Middle\n\n### omega\n\nend.'
    ))
    await page.keyboard.press(undo)
    await expect.poll(() => getMarkdownContent(page, app)).toBe(original)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})
