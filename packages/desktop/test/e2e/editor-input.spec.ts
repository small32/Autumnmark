import { expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import type * as CodeMirror from '@/codeMirror'
import { readFile } from 'node:fs/promises'
import {
  clickMenuById,
  launchElectron,
  launchWithMarkdown,
  getMarkdownContent,
  enterSourceMode,
  exitSourceMode,
  typeIntoEditor,
  placeCaretInEditor,
  setSourceMarkdown,
  sendIpcToRenderer,
  expectNoRendererErrors
} from './helpers'

test.describe('Editor input and source-mode roundtrip', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('# Hello\n\nStarting paragraph.\n')
    app = launched.app
    page = launched.page
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('Initial markdown is loaded into the editor', async() => {
    const markdown = await getMarkdownContent(page, app)
    expect(markdown).toContain('# Hello')
    expect(markdown).toContain('Starting paragraph.')
  })

  test('Toggling source mode preserves content', async() => {
    await enterSourceMode(page, app)
    const md = await page.evaluate(() => {
      const cm = document.querySelector('.source-code .CodeMirror') as
        | (Element & { CodeMirror: { getValue(): string } })
        | null
      return cm ? cm.CodeMirror.getValue() : ''
    })
    expect(md).toContain('# Hello')
    await exitSourceMode(page, app)
    const stillThere = await page.locator('.editor-component').isVisible()
    expect(stillThere).toBe(true)
  })

  test('Typing into the editor appends content', async() => {
    await typeIntoEditor(page, ' typed-token')
    await expect.poll(async() => await getMarkdownContent(page, app)).toContain('typed-token')
  })
})

test('an input box uses the prose font and lets the caret move out after typing', async() => {
  const markdown = 'Your answer\n\n```text\nExample code\n```\n\n```input\n```\n'
  const { app, page } = await launchWithMarkdown(markdown, { preferences: { autoSave: false } })
  try {
    const box = page.locator('[data-input-box]')
    const prose = page.locator('.mu-paragraph-content').first()
    await expect(box).toBeVisible()
    await expect(page.locator('pre.mu-code-block')).toHaveCount(1)
    await expect(box).toHaveCSS('font-family', await prose.evaluate(el => getComputedStyle(el).fontFamily))
    await expect(box).toHaveAttribute('aria-placeholder', /.+/)

    await box.click()
    await page.keyboard.insertText('First line')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('Second line')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.insertText('Outside')
    await expect.poll(() => getMarkdownContent(page, app))
      .toContain('```input\nFirst line\nSecond line\n```\n\nOutside')
  } finally {
    await app.close()
  }
})

test('split source opens the slash menu and inserts the chosen block into the preview', async() => {
  const { app, page } = await launchWithMarkdown('# Original\n\n', {
    preferences: { language: 'en', editorLayout: 'split', splitSourcePosition: 'right' },
    suppressErrorDialog: true
  })
  const source = page.locator('.source-code .CodeMirror')
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  const menu = page.locator('.mu-float-wrapper:has(> .mu-quick-insert)').last()
  const tablePicker = page.locator('.mu-float-wrapper:has(> .mu-table-picker)').last()

  try {
    await expect(preview.getByRole('heading', { name: 'Original' })).toBeVisible()
    await source.evaluate(el => {
      const cm = (el as Element & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!cm) throw new Error('Source editor was not initialized')
      cm.focus()
      cm.setCursor(cm.lastLine(), 0)
    })
    await page.keyboard.type('/')
    await expect(menu).toHaveCSS('opacity', '1')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCSS('opacity', '0')
    await page.keyboard.type('heading')
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(menu.locator('.item.active')).toHaveAttribute('data-label', 'atx-heading 1')
    await page.keyboard.press('ArrowDown')
    await expect(menu.locator('.item.active')).toHaveAttribute('data-label', 'atx-heading 2')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Inserted heading')
    await expect(preview.getByRole('heading', { name: 'Inserted heading', level: 2 })).toBeVisible()
    await expect(menu).toHaveCSS('opacity', '0')

    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/table')
    await expect(menu).toHaveCSS('opacity', '1')
    await menu.locator('[data-label="table"]').click()
    await expect(tablePicker).toHaveCSS('opacity', '1')
    await tablePicker.locator('.mu-table-picker-cell[data-row="2"][data-column="1"]').click()
    await expect(preview.locator('table tr')).toHaveCount(3)
    await expect(preview.locator('table tr').first().locator('td')).toHaveCount(2)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(preview.getByText('/table', { exact: true })).toBeVisible()

    await source.evaluate(el => {
      const cm = (el as Element & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!cm) throw new Error('Source editor was not initialized')
      cm.setValue('```\n\n```')
      cm.focus()
      cm.setCursor(1, 0)
    })
    await page.keyboard.type('/heading')
    await expect(preview.locator('pre').first()).toContainText('/heading')
    await expect(menu).toHaveCSS('opacity', '0')
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('split source selects the table slash command after Chinese IME confirmation', async() => {
  const { app, page } = await launchWithMarkdown('# Original\n\n', {
    preferences: { language: 'zh-CN', editorLayout: 'split', showTopFormatToolbar: true },
    suppressErrorDialog: true
  })
  const source = page.locator('.source-code .CodeMirror')
  const menu = page.locator('.mu-float-wrapper:has(> .mu-quick-insert)').last()
  const tablePicker = page.locator('.mu-float-wrapper:has(> .mu-table-picker)').last()

  try {
    await page.locator('.top-format-fold').click()
    const blockType = page.locator('.top-format-type')
    await source.evaluate(el => {
      const cm = (el as Element & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!cm) throw new Error('Source editor was not initialized')
      cm.focus()
      cm.setCursor(cm.lastLine(), 0)
    })
    await page.keyboard.type('/')
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(blockType).toHaveValue('paragraph')

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: '表格', selectionStart: 2, selectionEnd: 2 })
    await expect(source.locator('.cm-content')).toContainText('表格')
    await expect(menu).toHaveCSS('opacity', '0')
    await expect(blockType).toHaveValue('paragraph')
    await cdp.send('Input.insertText', { text: '表格' })
    await cdp.detach()

    const activeCommand = menu.locator('.item.active')
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(activeCommand).toHaveAttribute('data-label', 'table')
    await expect(activeCommand).toHaveText('表格')
    await page.keyboard.press('Enter')
    await expect(tablePicker).toHaveCSS('opacity', '1')
    await tablePicker.locator('.mu-table-picker-cell[data-row="2"][data-column="1"]').click()
    const table = page.locator('.split-preview table')
    await expect(table.locator('tr')).toHaveCount(3)
    await expect(table.locator('tr').first().locator('td')).toHaveCount(2)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

for (const { label, newline, trailingParagraphs } of [
  { label: 'LF', newline: '\n', trailingParagraphs: 0 },
  { label: 'CRLF', newline: '\r\n', trailingParagraphs: 0 },
  { label: 'a partially rendered document', newline: '\n', trailingParagraphs: 8000 }
]) {
  test(`saving ${label} preserves the caret and empty paragraphs`, async() => {
    const tail = `Other paragraph${newline}` + `${newline}A paragraph beyond the first screen.${newline}`.repeat(trailingParagraphs)
    const { app, page, filePath } = await launchWithMarkdown(`Alpha beta${newline}${newline}${tail}`, {
      preferences: { autoSave: false },
      windowLayout: { tabBarMode: 'visible' }
    })
    try {
      const editor = page.locator('.editor-component')
      const paragraphs = editor.locator('.mu-paragraph-content')
      const tab = page.locator('.editor-tabs li').filter({ hasText: 'note.md' })
      await expect(paragraphs.nth(1)).toHaveText('Other paragraph')
      if (trailingParagraphs) await expect(editor).toHaveAttribute('data-virtual-document', '')
      await placeCaretInEditor(page)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.keyboard.insertText('Middle text')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowLeft')
      await expect(tab).toHaveClass(/unsaved/)

      const save = async(middle: string) => {
        await clickMenuById(app, 'fileSaveMenuItem')
        const expected = ['Alpha beta', '', '', '', middle, '', tail].join(newline)
        await expect.poll(() => readFile(filePath, 'utf8')).toBe(expected)
        await expect(tab).not.toHaveClass(/unsaved/)
        await expect(editor).toHaveAttribute('contenteditable', 'true')
        await expect(paragraphs.nth(1)).toHaveText('')
        await expect(paragraphs.nth(2)).toHaveText(middle)
        await expect(paragraphs.nth(3)).toHaveText('Other paragraph')
      }

      await save('Middle text')
      await page.keyboard.insertText('!')
      await save('Middle te!xt')
    } finally {
      await app.close()
    }
  })
}

for (const suffix of ['', '已有正文']) {
  test(`composing after closed bold uses the paragraph style ${suffix ? 'before existing text' : 'at paragraph end'}`, async() => {
    const bold = '**加粗部分**'
    const { app, page } = await launchWithMarkdown(`${bold}${suffix}\n`, { preferences: { autoSave: false } })
    try {
      const paragraph = page.locator('.mu-paragraph-content')
      await paragraph.click()
      if (suffix) {
        await paragraph.getByText(suffix, { exact: true }).evaluate(node => {
          const text = node.firstChild
          if (!text) throw new Error('Expected the plain text after bold')
          document.getSelection()?.collapse(text, 0)
        })
      } else {
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
      }

      const cdp = await page.context().newCDPSession(page)
      const composing = '不加粗'
      await cdp.send('Input.imeSetComposition', { text: composing, selectionStart: 3, selectionEnd: 3 })
      const composingStyle = () => paragraph.evaluate((node, value) => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          if (!text.textContent?.includes(value) || !text.parentElement) continue
          const parent = getComputedStyle(text.parentElement)
          const base = getComputedStyle(node)
          return { color: parent.color === base.color, size: parent.fontSize === base.fontSize, weight: parent.fontWeight === base.fontWeight }
        }
        return null
      }, composing)
      const plain = { color: true, size: true, weight: true }
      await expect.poll(composingStyle).toEqual(plain)
      await cdp.send('Input.insertText', { text: composing })
      await cdp.detach()

      await expect(paragraph.locator('strong')).toHaveText('加粗部分')
      await expect.poll(composingStyle).toEqual(plain)
      expect((await getMarkdownContent(page, app)).trimEnd()).toBe(`${bold}${composing}${suffix}`)
    } finally {
      await app.close()
    }
  })
}

test('a completed keystroke repaints the active bold text once', async() => {
  const { app, page } = await launchWithMarkdown('**alpha** suffix\n', { preferences: { autoSave: false } })
  try {
    const paragraph = page.locator('.mu-paragraph-content')
    const bold = paragraph.locator('strong')
    await bold.click()
    await expect(paragraph.locator('.mu-gray.mu-remove')).toHaveCount(2)
    await bold.evaluate(node => {
      const text = node.querySelector('.mu-plain-text')?.firstChild
      if (!text) throw new Error('Expected bold text at the caret')
      document.getSelection()?.collapse(text, 2)
    })
    await paragraph.evaluate(node => {
      let count = 0
      const observer = new MutationObserver(records => {
        count += records.filter(record => record.removedNodes.length > 0 && record.addedNodes.length > 0).length
      })
      observer.observe(node, { childList: true })
      Reflect.set(window, 'afterBoldKeystroke', () => { observer.disconnect(); return count })
    })

    await page.keyboard.press('x')
    await expect(bold).toHaveText('alxpha')
    const repaints = await page.evaluate(() => Reflect.get(window, 'afterBoldKeystroke')())
    expect(repaints).toBe(1)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
    await expect(paragraph.locator('.mu-gray.mu-remove')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

for (const editorLayout of ['wysiwyg', 'split'] as const) {
  test(`Tab inserts a literal tab at the source caret in ${editorLayout === 'split' ? 'split' : 'source'} mode`, async() => {
    const initial = 'Start\n\n```text\nalphaomega\n```\n'
    const expected = initial.replace('alphaomega', 'alpha\tomega')
    const { app, page, filePath } = await launchWithMarkdown(initial, {
      preferences: { autoSave: false, editorLayout }
    })
    try {
      if (editorLayout === 'wysiwyg') await enterSourceMode(page, app)
      const source = page.locator('.source-code .CodeMirror')
      await expect(source.locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
      await source.evaluate(el => {
        const { CodeMirror: cm } = el as HTMLElement & { CodeMirror?: CodeMirror.Editor }
        if (!cm) throw new Error('Source editor was not initialized')
        cm.focus()
        cm.setCursor(3, 5)
      })
      await page.keyboard.press('Tab')
      await expect.poll(() => source.evaluate(el => {
        const { CodeMirror: cm } = el as HTMLElement & { CodeMirror?: CodeMirror.Editor }
        return cm?.getValue()
      })).toBe(expected)
      await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
      await expect.poll(() => readFile(filePath, 'utf8')).toBe(expected)
    } finally {
      await app.close()
    }
  })
}

for (const source of [false, true]) {
  test(`Undo and redo keep a visible edit in place in ${source ? 'source' : 'rich text'} mode`, async() => {
    const markdown = Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1}.`).join('\n\n') + '\n'
    const { app, page } = await launchElectron([], { preferences: { autoSave: false } })
    try {
      await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, markdown)
      await expect(page.locator('.mu-paragraph-content').filter({ hasText: /^Paragraph 13\./ })).toBeVisible()
      if (source) await enterSourceMode(page, app)
      const paragraph = page.locator(source ? '.CodeMirror-line' : '.mu-paragraph-content')
        .filter({ hasText: /^Paragraph 13\./ })
      await paragraph.click()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
      await page.keyboard.insertText(' edited')
      await expect(paragraph).toHaveText('Paragraph 13. edited')

      const getInset = (target: Locator, center = false) => target.evaluate((element, center) => {
        const viewport = element.closest<HTMLElement>('.editor-component, .CodeMirror-scroll')
        if (!viewport) throw new Error('Expected a scrollable editor')
        if (center) {
          const inset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
          viewport.scrollTop += inset - viewport.clientHeight / 2
        }
        return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      }, center)
      const inset = await getInset(paragraph, true)
      expect(inset).toBeGreaterThan(100)

      await page.keyboard.press('ControlOrMeta+z')
      await expect(paragraph).toHaveText('Paragraph 13.')
      expect(Math.abs(await getInset(paragraph) - inset)).toBeLessThanOrEqual(1)

      await page.keyboard.press(process.platform === 'win32' ? 'Control+y' : 'ControlOrMeta+Shift+z')
      await expect(paragraph).toHaveText('Paragraph 13. edited')
      expect(Math.abs(await getInset(paragraph) - inset)).toBeLessThanOrEqual(1)

      await page.keyboard.press('ControlOrMeta+End')
      await expect(page.getByText('Paragraph 40.', { exact: true })).toBeInViewport()
      await expect(paragraph).not.toBeInViewport()
      await page.keyboard.press('ControlOrMeta+z')
      await expect(paragraph).toHaveText('Paragraph 13.')
      await expect(paragraph).toBeInViewport()

      if (!source) {
        await paragraph.click()
        await sendIpcToRenderer(app, 'mt::editor-paragraph-action', { type: 'heading 1' })
        await expect(page.locator('.editor-component h1', { hasText: 'Paragraph 13.' })).toBeVisible()
        const preceding = page.locator('.mu-paragraph-content', { hasText: /^Paragraph 12\.$/ })
        const precedingInset = await getInset(preceding, true)
        await page.keyboard.press('ControlOrMeta+z')
        await expect(paragraph).toHaveText('Paragraph 13.')
        expect(Math.abs(await getInset(preceding) - precedingInset)).toBeLessThanOrEqual(1)
      }
    } finally {
      await app.close()
    }
  })
}

// ---------------------------------------------------------------------------
const WORD_COUNT_TEXT = '.document-status .word-count'

const counterText = (page: Page): Promise<string> =>
  page.locator(WORD_COUNT_TEXT).innerText()

const counterValue = async(page: Page): Promise<number> => {
  const text = await counterText(page)
  const match = text.trim().match(/(\d+)\s*$/)
  return match ? Number(match[1]) : NaN
}

// Mirror of the engine's wordCount algorithm
// (packages/muya/src/utils/index.ts) so the test can derive the EXPECTED
// title-bar value from the exact markdown that is actually loaded — the engine
// algorithm itself is already unit-covered in
// packages/muya/src/utils/__tests__/wordCount.spec.ts; this is only used to
// pin the desktop title-bar's value/mode wiring to the live document.
const expectedCount = (markdown: string): { word: number; paragraph: number; character: number; all: number } => {
  const paragraph = markdown.split(/\n{2,}/).filter((line) => line).length
  const removedChinese = markdown.replace(/[一-龥]/g, '')
  const tokens = removedChinese.split(/\s+/).filter((t) => t)
  const chineseWordLength = markdown.length - removedChinese.length
  const word = chineseWordLength + tokens.length
  const character = tokens.reduce((acc, t) => acc + t.length, 0) + chineseWordLength
  const all = markdown.length
  return { word, paragraph, character, all }
}

test.describe('Title-bar word counter (item 24)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('# Counter\n\nOne two three.\n', {
      preferences: { language: 'en' }
    })
    app = launched.app
    page = launched.page
    await placeCaretInEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('the counter is mounted and starts in word mode', async() => {
    const counter = page.locator(WORD_COUNT_TEXT)
    await expect(counter).toBeVisible({ timeout: 5000 })
    await expect.poll(() => counterText(page)).toMatch(/^Words\s+/)
  })

  test('typing ASCII words + CJK characters raises the word count to the engine value', async() => {
    const before = await counterValue(page)

    // Place the caret at the end of the "One two three." paragraph and append a
    // mix of ASCII words and CJK characters. Each CJK char counts as its own
    // word, so the count must climb (in particular the two CJK chars 你 好 each
    // add a word).
    await placeCaretInEditor(page)
    await typeIntoEditor(page, ' four five 你好')

    // The counter updates async after the json-change round-trip; it must have
    // strictly increased over the pre-typing baseline.
    await expect.poll(() => counterValue(page), { timeout: 5000 }).toBeGreaterThan(before)

    // The displayed value matches the engine's wordCount over the exact markdown
    // that is now loaded (verifies the title-bar tracks the live document, and
    // that the CJK chars each counted as a word).
    const markdown = await getMarkdownContent(page, app)
    await expect
      .poll(() => counterValue(page), { timeout: 5000 })
      .toBe(expectedCount(markdown).word)
  })

  test('shows both word and paragraph totals in the floating statistics', async() => {
    await setSourceMarkdown(page, app, 'alpha beta\n\ngamma 字数\n')
    const markdown = await getMarkdownContent(page, app)
    const expected = expectedCount(markdown)
    await expect.poll(() => counterValue(page)).toBe(expected.word)
    await expect(page.locator('.document-statistics-trigger')).toContainText('Paragraphs ' + expected.paragraph)
  })
})

// A title input inside Muya also satisfies hasFocus(), so the menu must resolve the field first.
test('Edit > Select All replaces just the inline content tab title', async() => {
  const source = '<!-- tabs -->\n\n## | Windows\n\nPanel body.\n\n<!-- /tabs -->\n'
  const { app, page } = await launchWithMarkdown(source)
  try {
    await expect(page.locator('.mu-content-tabs-source')).toHaveAttribute('aria-pressed', 'false')
    await page.locator('.mu-paragraph-content', { hasText: 'Panel body.' }).click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home')
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('tab', { name: 'Windows' })).toBeFocused()
    await page.keyboard.press('Enter')
    const input = page.locator('.mu-content-tabs-list input')
    await expect(input).toBeFocused()
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'selectAll')
    await expect.poll(() => input.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
    )).toBe('Windows')
    await page.keyboard.insertText('桌面端')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('tab', { name: '桌面端' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.insertText('新')
    expect((await getMarkdownContent(page, app)).trim()).toBe(
      source.replace('Windows', '桌面端').replace('Panel body.', '新Panel body.').trim()
    )
  } finally {
    await app.close()
  }
})

test.describe('Edit > Select All (item 169)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown(
      'First paragraph alpha.\n\nMiddle paragraph beta.\n\nLast paragraph gamma.\n',
      { preferences: { selectAllBehavior: 'progressive' } }
    )
    app = launched.app
    page = launched.page
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('Ctrl+A selects the opened document while focus is on the page body', async() => {
    await expect(page.locator('.editor-component p').last()).toHaveText('Last paragraph gamma.')
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      document.getSelection()?.removeAllRanges()
    })
    await expect(page.locator('body')).toBeFocused()

    const window = await app.browserWindow(page)
    await window.evaluate((win, modifiers) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers })
    }, [process.platform === 'darwin' ? 'meta' : 'control'])

    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString()))
      .toMatch(/First paragraph alpha\.[\s\S]*Last paragraph gamma\./)
  })

  test('Select All escalates the selection to the whole WYSIWYG document', async() => {
    // Start from a collapsed caret inside the first block. The engine's
    // selectAll escalates (caret -> whole block -> whole document), and the
    // application menu invokes it repeatedly, so we invoke until the selection
    // spans every block (text from the first AND the last paragraph present).
    await placeCaretInEditor(page)

    const wholeDoc = async(): Promise<boolean> => {
      await sendIpcToRenderer(app, 'mt::editor-edit-action', 'selectAll')
      await page.waitForTimeout(120)
      const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
      return (
        selected.includes('First paragraph alpha.') &&
        selected.includes('Last paragraph gamma.')
      )
    }

    await expect.poll(wholeDoc, { timeout: 5000 }).toBe(true)

    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
    expect(selected).toContain('First paragraph alpha.')
    expect(selected).toContain('Middle paragraph beta.')
    expect(selected).toContain('Last paragraph gamma.')
  })

  test('Select All while focus is in the search input leaves the editor selection alone', async() => {
    await placeCaretInEditor(page)
    await expect
      .poll(async() => {
        await sendIpcToRenderer(app, 'mt::editor-edit-action', 'selectAll')
        await page.waitForTimeout(120)
        return page.evaluate(() => window.getSelection()?.toString() ?? '')
      }, { timeout: 5000 })
      .toContain('Last paragraph gamma.')

    // The menu targets the search field even when the document still has a selection.
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    const findInput = page.locator('.search-bar .search input')
    await expect(findInput).toBeVisible({ timeout: 5000 })
    await findInput.fill('beta')
    await findInput.focus()
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.nodeName ?? ''))
      .toBe('INPUT')

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'selectAll')
    await page.waitForTimeout(200)

    // The input's own field selection is what got selected (its full value),
    // and the editor document selection was not touched (focus is in the input,
    // so window.getSelection reflects the input, not the contenteditable).
    const inputSelection = await page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement | null
      if (!el || el.nodeName !== 'INPUT') return null
      return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
    })
    expect(inputSelection).toBe('beta')

    await page.keyboard.press('Escape')
    await expect(page.locator('.search-bar')).toBeHidden({ timeout: 5000 })
  })
})
