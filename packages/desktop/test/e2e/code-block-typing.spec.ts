import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { ElectronApplication, Page } from 'playwright'
import {
  launchWithMarkdown,
  getMarkdownContent,
  setSourceMarkdown,
  placeCaretInEditor,
  sendIpcToRenderer
} from './helpers'

// Item 95 — the live REAL-keyboard path that converts a paragraph into a
// fenced code block with an applied language.
//
// The muya e2e (packages/muya/e2e/tests/typing/code-block.spec.ts)
// deliberately avoids typing the language token after the opening fence,
// because the CodeBlockLanguageSelector popup (`.mu-list-picker`, registered
// in the desktop renderer via editor.vue's `Muya.use(CodeBlockLanguageSelector)`)
// intercepts subsequent keys. That muya spec verifies lang through the
// setContent path instead. This desktop spec covers the missing real-keyboard
// path against the BUILT Electron app.
//
// How the live keyboard flow actually applies the language (verified against
// the engine source):
//   - Typing '```js' into a paragraph emits `content-change`; the language
//     selector searches 'js', shows `.mu-list-picker`, and sets its activeItem
//     to the top fuse match (the `js` alias of `javascript`).
//   - Pressing Enter while the picker is showing routes through
//     baseScrollFloat's keydown handler (selectItem(activeItem)) — NOT the
//     paragraph's `_enterConvert` — so the chosen language ('js') is applied
//     and the paragraph is replaced by a fenced code-block.
// Source of truth: packages/muya/src/ui/codeBlockLanguageSelector/index.ts,
// packages/muya/src/ui/baseScrollFloat/index.ts,
// packages/muya/src/block/content/paragraphContent/index.ts (_enterConvert).

test.describe('Code block typing — real-keyboard fenced conversion (item 95)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('seed paragraph\n')
    app = launched.app
    page = launched.page
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test.beforeEach(async() => {
    // Reset to a single empty paragraph and drop the caret into it so the
    // engine's activeContentBlock points at the paragraph we type into.
    await setSourceMarkdown(page, app, '\n')
    await placeCaretInEditor(page)
  })

  test('typing ```js + Enter creates a fenced code block with language js', async() => {
    await page.click('.editor-component', { timeout: 5000 })
    // Type the full opening fence WITH the language token, then Enter. Typing
    // the language token before Enter is what lets the picker capture 'js' and
    // apply it on selection.
    await page.keyboard.type('```js', { delay: 30 })
    // Let the `content-change` -> fuse search -> picker render settle so the
    // picker's activeItem is set before Enter routes through it.
    await page.waitForTimeout(300)
    await page.keyboard.press('Enter')

    const fenced = page.locator('.editor-component pre.mu-code-block.mu-fenced-code').first()
    await expect(fenced).toBeVisible({ timeout: 5000 })

    const langInput = fenced.locator('.mu-language-input').first()
    await expect(langInput).toHaveText('js')

    await expect(fenced.locator('.mu-codeblock-content').first()).toBeAttached()

    await expect.poll(() => getMarkdownContent(page, app)).toContain('```js')
  })
})

test('manually changing an existing code block to uppercase C highlights it without accepting a suggestion', async() => {
  const { app, page, filePath } = await launchWithMarkdown('~~~text\nint main(void) { return 0; }\n~~~\n', {
    preferences: { autoSave: false }
  })
  try {
    const block = page.locator('.editor-component .mu-fenced-code')
    const content = block.locator('.mu-codeblock-content')
    const language = block.locator('.mu-language-input')
    await content.click()
    await expect(content.locator('.token')).toHaveCount(0)
    await language.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await page.keyboard.insertText('C')
    await content.click({ position: { x: 4, y: 6 } })
    await expect(language).toHaveText('C')
    await expect(content.locator('.token.keyword').filter({ hasText: /^int$/ })).toBeVisible()
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(() => readFileSync(filePath, 'utf8')).toContain('~~~C\nint main(void) { return 0; }')
  } finally {
    await app.close()
  }
})

test('deleting code at the document tail preserves the fences when saved', async() => {
  const { app, page, filePath } = await launchWithMarkdown('First paragraph\n\nFinal paragraph\n', {
    preferences: { autoSave: false }
  })
  const editor = page.locator('.editor-wrapper:not(.source) .mu-editor')
  try {
    await editor.locator('.mu-paragraph-content').last().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('```')
    await page.keyboard.press('Enter')
    const code = editor.locator('pre.mu-fenced-code .mu-codeblock-content')
    await expect(code).toBeVisible()
    await page.keyboard.type('first line')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second line')
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Backspace')
    await expect(code).toHaveJSProperty('textContent', 'first line\n')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Home')
    await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace')
    await expect(code).toHaveJSProperty('textContent', 'first line\n')
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(() => readFileSync(filePath, 'utf8')).toMatch(/```\nfirst line\n\n```\n$/)
  } finally {
    await app.close()
  }
})
