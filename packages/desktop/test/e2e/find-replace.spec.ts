import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import type { Editor } from '../../src/renderer/src/codeMirror'
import {
  launchWithMarkdown,
  sendIpcToRenderer,
  focusEditor,
  getMarkdownContent,
  setSourceMarkdown,
  enterSourceMode,
  exitSourceMode,
  expectNoRendererErrors
} from './helpers'

test.describe('Find bar', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown(
      '# Find test\n\nThe quick brown fox jumps over the lazy dog. needleAlpha and needleBeta.\n'
    )
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('Find action reveals .search-bar', async() => {
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    const searchBar = page.locator('.search-bar')
    await expect(searchBar).toBeVisible({ timeout: 5000 })
  })

  test('Replace action shows the search bar in replace mode', async() => {
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'replace')
    const searchBar = page.locator('.search-bar')
    await expect(searchBar).toBeVisible({ timeout: 5000 })
  })

  test('Escape hides the search bar', async() => {
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    const searchBar = page.locator('.search-bar')
    await expect(searchBar).toBeVisible({ timeout: 5000 })
    await page.keyboard.press('Escape')
    await expect(searchBar).toBeHidden({ timeout: 5000 })
  })
})

// ---------------------------------------------------------------------------
// Coverage backfill (checklist items 152, 153, 180, 181, 183, 184, 185, 186,
// 187, 189, 191, 194). Each test exercises the DESKTOP find-bar Vue component
// (packages/desktop/src/renderer/src/components/search/index.vue) wired to the
// @muyajs/core engine through the renderer bus + `mt::editor-edit-action` IPC.
// The engine-side search/replace/matchString behaviors are already unit-tested
// in packages/muya; these specs only lock the desktop UI + IPC wiring.
// ---------------------------------------------------------------------------

const SEARCH_BAR = '.search-bar'
const FIND_INPUT = '.search-bar .search input'
const REPLACE_INPUT = '.search-bar .replace .input-wrapper input'
const RESULT_COUNTER = '.search-bar .search-result'
// Replace-all = RefreshRight button (`replace(false)`), the `.right` button in
// the replace row. Replace-single = Switch button (`replace(true)`), the one
// without `.right`.
const REPLACE_ALL_BTN = '.search-bar .replace .button-group .button.right'
const REPLACE_SINGLE_BTN = '.search-bar .replace .button-group .button:not(.right)'

const isTabDirty = (page: Page): Promise<boolean> =>
  page.evaluate(() => !!document.querySelector('.editor-tabs li.unsaved'))

// Fire a native click on the first element matching `selector` directly in the
// page context. The replace buttons are wrapped in Element Plus `el-tooltip`s
// whose poppers can linger across tests and intercept a pointer-based
// `locator.click()`; dispatching the event on the resolved element invokes the
// Vue `@click` handler regardless of any overlay, which is exactly the wiring
// these specs mean to exercise.
const clickByEval = async(page: Page, selector: string): Promise<void> => {
  const clicked = await page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement | null
    if (!el) return false
    el.click()
    return true
  }, selector)
  if (!clicked) throw new Error('clickByEval: no element matched ' + selector)
}

const undo = (app: ElectronApplication): Promise<void> =>
  sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')

const counterText = (page: Page): Promise<string> =>
  page.locator(RESULT_COUNTER).innerText()

// Read the live WYSIWYG editor text (what the engine has rendered into the
// contenteditable). Verifying replace results this way avoids the source-mode
// round-trip in getMarkdownContent, which re-parses + rebuilds the document on
// exit and can clobber an engine text mutation that has not yet synced to the
// JSON state — a flake that only surfaces when a prior test left pending async
// in the shared app.
const editorText = (page: Page): Promise<string> =>
  page.evaluate(() => document.querySelector('.editor-component')?.textContent ?? '')

const countOccurrences = (haystack: string, needle: string): number =>
  haystack.split(needle).length - 1

// Escape removes find highlights while retaining the query for later navigation.
const closeFindBar = async(page: Page): Promise<void> => {
  const bar = page.locator(SEARCH_BAR)
  if (await bar.isVisible()) {
    await page.keyboard.press('Escape')
    await expect(bar).toBeHidden({ timeout: 5000 })
  }
  await expect.poll(() => page.locator('.mu-highlight').count()).toBe(0)
  await expect.poll(() => page.locator('.mu-selection').count()).toBe(0)
}

// Save the seeded text so later edits are checked against a real disk baseline.
const seedDocClean = async(
  app: ElectronApplication,
  page: Page,
  markdown: string
): Promise<void> => {
  await closeFindBar(page)
  await setSourceMarkdown(page, app, markdown)
  await page.waitForTimeout(400)
  await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
  await expect.poll(() => isTabDirty(page)).toBe(false)
}

const openFind = async(app: ElectronApplication, page: Page): Promise<void> => {
  await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
  await expect(page.locator(SEARCH_BAR)).toBeVisible({ timeout: 5000 })
}

const openReplace = async(app: ElectronApplication, page: Page): Promise<void> => {
  await sendIpcToRenderer(app, 'mt::editor-edit-action', 'replace')
  await expect(page.locator(SEARCH_BAR)).toBeVisible({ timeout: 5000 })
  await expect(page.locator('.search-bar .replace')).toBeVisible({ timeout: 5000 })
}

test.describe('Find bar — realtime counter and highlights (item 180)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('apple banana apple cherry apple\n')
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('typed query shows "1 / 3" and one active + two inactive highlights', async() => {
    await openFind(app, page)
    await page.locator(FIND_INPUT).fill('apple')

    // Absorb the 150ms debounce before reading the counter.
    await expect.poll(() => counterText(page)).toContain('1 / 3')

    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)
    await expect.poll(() => page.locator('.mu-selection').count()).toBe(2)
  })
})

test.describe('Find bar — find next / previous navigation (items 152, 181)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('apple one apple two apple three\n')
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('findNext cycles 1/3 -> 2/3 -> 3/3 -> wraps to 1/3, keeping one active highlight', async() => {
    await openFind(app, page)
    await page.locator(FIND_INPUT).fill('apple')
    await expect.poll(() => counterText(page)).toContain('1 / 3')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'findNext')
    await expect.poll(() => counterText(page)).toContain('2 / 3')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'findNext')
    await expect.poll(() => counterText(page)).toContain('3 / 3')

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'findNext')
    await expect.poll(() => counterText(page)).toContain('1 / 3')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)
  })

  test('findPrev from 1/3 wraps backward to 3/3 then steps back to 2/3', async() => {
    // Continues from the previous test's 1/3 state.
    await expect.poll(() => counterText(page)).toContain('1 / 3')

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'findPrev')
    await expect.poll(() => counterText(page)).toContain('3 / 3')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)

    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'findPrev')
    await expect.poll(() => counterText(page)).toContain('2 / 3')
  })
})

test.describe('Find bar — option toggles re-run the search (items 185, 186, 187)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('placeholder\n', { preferences: { language: 'en' } })
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('case-sensitive toggle drops the match count and reports its pressed state', async() => {
    await seedDocClean(app, page, 'Apple and apple are different.\n')
    await openFind(app, page)
    await page.locator(FIND_INPUT).fill('apple')
    await expect.poll(() => counterText(page)).toContain('/ 2')

    const toggle = page.locator('.search-bar .is-case-sensitive')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => counterText(page)).toContain('/ 1')

    // Reset the toggle for subsequent tests in this shared app.
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await closeFindBar(page)
  })

  test('whole-word toggle excludes the substring match and reports its pressed state', async() => {
    await seedDocClean(app, page, 'a cat in a category\n')
    await openFind(app, page)
    await page.locator(FIND_INPUT).fill('cat')
    await expect.poll(() => counterText(page)).toContain('/ 2')

    const toggle = page.locator('.search-bar .is-whole-word')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => counterText(page)).toContain('/ 1')

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await closeFindBar(page)
  })

  test('regex toggle: invalid + empty-match show error UI, valid pattern highlights', async() => {
    await seedDocClean(app, page, 'apple apricot banana\n')
    await openFind(app, page)

    const regexToggle = page.locator('.search-bar .is-regex')
    await regexToggle.click()
    await expect(regexToggle).toHaveAttribute('aria-pressed', 'true')

    const errorMsg = page.locator('.search-bar .error-msg')

    // The error cases are exercised first, from a fresh find bar with no prior
    // valid search, so 0 highlights cleanly proves "no search ran". (searchFn
    // returns early on an error WITHOUT clearing the previous highlights, so a
    // prior valid match would otherwise linger — that is intentional product
    // behavior, not a bug.)

    await page.locator(FIND_INPUT).fill('(')
    await expect(errorMsg).toBeVisible({ timeout: 5000 })
    await expect(errorMsg).toContainText('Invalid regular expression')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(0)

    await page.locator(FIND_INPUT).fill('a*')
    await expect(errorMsg).toBeVisible({ timeout: 5000 })
    await expect(errorMsg).toContainText('Regular expression matches empty string')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(0)

    await page.locator(FIND_INPUT).fill('ap(ple|ricot)')
    await expect.poll(() => counterText(page)).toContain('/ 2')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)
    await expect.poll(() => page.locator('.mu-selection').count()).toBe(1)
    await expect(errorMsg).toHaveCount(0)

    await page.locator(FIND_INPUT).fill('')
    await regexToggle.click()
    await expect(regexToggle).toHaveAttribute('aria-pressed', 'false')
    await closeFindBar(page)
  })
})

test.describe('Find bar — replace single / all dirty the tab (items 153, 183, 184)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('placeholder\n', { preferences: { language: 'en' } })
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('replace-single changes exactly one occurrence and flags the tab unsaved (item 183)', async() => {
    await seedDocClean(app, page, 'foo foo foo\n')
    await openReplace(app, page)
    await page.locator(FIND_INPUT).fill('foo')
    await expect.poll(() => counterText(page)).toContain('/ 3')
    await page.locator(REPLACE_INPUT).fill('bar')

    await clickByEval(page, REPLACE_SINGLE_BTN)

    await expect
      .poll(async() => {
        const text = await editorText(page)
        return { bar: countOccurrences(text, 'bar'), foo: countOccurrences(text, 'foo') }
      })
      .toEqual({ bar: 1, foo: 2 })

    await expect.poll(() => isTabDirty(page)).toBe(true)
    await closeFindBar(page)
  })

  test('replace-all replaces every occurrence and flags the tab unsaved (item 184)', async() => {
    await seedDocClean(app, page, 'cat cat cat\n')
    await openReplace(app, page)
    await page.locator(FIND_INPUT).fill('cat')
    await expect.poll(() => counterText(page)).toContain('/ 3')
    await page.locator(REPLACE_INPUT).fill('dog')

    await clickByEval(page, REPLACE_ALL_BTN)

    await expect
      .poll(async() => {
        const text = await editorText(page)
        return { dog: countOccurrences(text, 'dog'), cat: countOccurrences(text, 'cat') }
      })
      .toEqual({ dog: 3, cat: 0 })
    await expect.poll(() => isTabDirty(page)).toBe(true)

    await page.locator(FIND_INPUT).fill('cat')
    await expect.poll(() => counterText(page)).toContain('/ 0')
    await closeFindBar(page)
  })

  test('replace-all across multiple blocks + undo restores every occurrence (items 153, 184)', async() => {
    await seedDocClean(app, page, '# alpha heading\n\nalpha paragraph\n\n- alpha item\n')
    await openReplace(app, page)
    await page.locator(FIND_INPUT).fill('alpha')
    await expect.poll(() => counterText(page)).toContain('/ 3')
    await page.locator(REPLACE_INPUT).fill('omega')

    await clickByEval(page, REPLACE_ALL_BTN)

    await expect
      .poll(async() => {
        const text = await editorText(page)
        return { omega: countOccurrences(text, 'omega'), alpha: countOccurrences(text, 'alpha') }
      })
      .toEqual({ omega: 3, alpha: 0 })
    await expect.poll(() => isTabDirty(page)).toBe(true)

    // Close the bar before undoing so the engine cursor is back in the document
    // (the find bar holds focus while open) and the undo applies cleanly.
    await closeFindBar(page)

    await undo(app)
    await expect
      .poll(async() => {
        const text = await editorText(page)
        return { omega: countOccurrences(text, 'omega'), alpha: countOccurrences(text, 'alpha') }
      })
      .toEqual({ omega: 0, alpha: 3 })
    await expect.poll(() => isTabDirty(page)).toBe(false)
  })
})

test.describe('Find bar — left arrow toggles replace mode (item 191)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('toggle target\n')
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('left-arrow shows the replace row, then hides it again', async() => {
    await openFind(app, page)
    const replaceRow = page.locator('.search-bar .replace')
    await expect(replaceRow).toHaveCount(0)

    await page.locator('.search-bar .left-arrow').click()
    await expect(replaceRow).toBeVisible({ timeout: 5000 })
    await expect(page.locator(REPLACE_ALL_BTN)).toBeVisible()
    await expect(page.locator(REPLACE_SINGLE_BTN)).toBeVisible()

    await page.locator('.search-bar .left-arrow').click()
    await expect(replaceRow).toHaveCount(0)
    await closeFindBar(page)
  })
})

test.describe('Find bar — Escape clears highlights and keeps the selection (item 189)', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown(
      'The quick needleAlpha brown fox and needleBeta jumps.\n'
    )
    app = launched.app
    page = launched.page
    await focusEditor(page)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('Escape after a query clears every highlight and keeps the selected match', async() => {
    await openFind(app, page)
    await page.locator(FIND_INPUT).fill('needleAlpha')
    // The bar seeds the query from the editor selection, and that seeded query
    // can itself yield a single match, so the counter alone does not prove the
    // typed query was applied. Wait for the highlight to be the typed one
    // before Escape, otherwise the selection still refers to the seeded match.
    await expect
      .poll(async() => {
        const highlights = page.locator('.mu-highlight')
        return (await highlights.count()) === 1 ? highlights.first().innerText() : ''
      })
      .toBe('needleAlpha')
    await expect.poll(() => counterText(page)).toContain('1 / 1')
    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(1)

    await page.keyboard.press('Escape')
    await expect(page.locator(SEARCH_BAR)).toBeHidden({ timeout: 5000 })

    await expect.poll(() => page.locator('.mu-highlight').count()).toBe(0)
    await expect.poll(() => page.locator('.mu-selection').count()).toBe(0)

    // (b) The editor cursor is restored onto the last active match: the engine's
    // selectHighlight path calls block.setCursor(start, end), leaving the DOM
    // selection spanning the matched word so the user can keep typing there.
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ''))
      .toBe('needleAlpha')
  })
})

test.describe('Find bar in source mode', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeEach(async() => {
    const launched = await launchWithMarkdown(
      '# Heading\n\n**Alpha** and **alpha**\n',
      { suppressErrorDialog: true, windowLayout: { showTabBar: true } }
    )
    app = launched.app
    page = launched.page
    await enterSourceMode(page, app)
  })

  test.afterEach(async() => {
    if (app) await app.close()
  })

  test('the native Find shortcut searches Markdown syntax and Escape restores focus', async() => {
    await page.locator('.source-code .CodeMirror').evaluate(element => {
      const cm = (element as HTMLElement & { CodeMirror: Editor }).CodeMirror
      cm.setSelection({ line: 0, ch: 2 }, { line: 0, ch: 9 })
    })
    const window = await app.browserWindow(page)
    await window.evaluate(win => {
      const modifiers: Array<'meta' | 'control'> = [process.platform === 'darwin' ? 'meta' : 'control']
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers })
    })
    const input = page.locator(FIND_INPUT)
    const counter = page.locator(RESULT_COUNTER)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Heading')
    await input.fill('**Alpha**')
    await expect(counter).toHaveText('1 / 2')
    await expect(page.locator('.source-code .cm-searchMatch-selected').first()).toBeVisible()
    await input.press('Enter')
    await expect(counter).toHaveText('2 / 2')
    await input.press('Shift+Enter')
    await expect(counter).toHaveText('1 / 2')
    await page.locator('.search-bar .is-case-sensitive').click()
    await expect(counter).toHaveText('1 / 1')
    await input.press('Escape')
    await expect(input).toBeHidden()
    await expect(page.locator('.source-code .cm-content')).toBeFocused()
    await expect(page.locator('.source-code .cm-searchMatch')).toHaveCount(0)
    await exitSourceMode(page, app)
    await openFind(app, page)
    await input.fill('Heading')
    await expect(counter).toHaveText('1 / 1')
    await expectNoRendererErrors(app)
  })

  test('searches the active tab and scrolls to an offscreen result', async() => {
    await openFind(app, page)
    await page.locator(FIND_INPUT).fill('Alpha')
    const counter = page.locator(RESULT_COUNTER)
    await expect(counter).toHaveText('1 / 2')
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, 'filler\n\n'.repeat(120) + 'Alpha tail')
    await expect(counter).toHaveText('1 / 1')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'findNext')
    await expect(page.locator('.source-code .cm-searchMatch-selected')).toBeInViewport()
    await page.locator('.tabs-container > li').first().click()
    await expect(page.locator(FIND_INPUT)).toHaveValue('Alpha')
    await expect(page.locator('.source-code')).toContainText('Heading')
    await expect(counter).toHaveText('1 / 2')
    await expectNoRendererErrors(app)
  })

  test('regex replace all is a single undoable source edit', async() => {
    await openReplace(app, page)
    await page.locator('.search-bar .is-regex').click()
    await page.locator(FIND_INPUT).fill('(A)lpha')
    await expect(page.locator(RESULT_COUNTER)).toHaveText('1 / 2')
    await page.locator(REPLACE_INPUT).fill('$1bc')
    await page.locator(REPLACE_ALL_BTN).click()
    await expect(page.locator(RESULT_COUNTER)).toHaveText('0 / 0')
    expect(await getMarkdownContent(page, app)).toContain('**Abc** and **abc**')
    await page.keyboard.press('Escape')
    await undo(app)
    await expect.poll(() => getMarkdownContent(page, app)).toContain('**Alpha** and **alpha**')
    await expectNoRendererErrors(app)
  })
})
