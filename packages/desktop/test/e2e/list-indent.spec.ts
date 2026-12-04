import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { readFile } from 'node:fs/promises'
import { clickMenuById, launchWithMarkdown } from './helpers'

const expectSavedMarkdown = async(app: ElectronApplication, filePath: string, markdown: string): Promise<void> => {
  await clickMenuById(app, 'fileSaveMenuItem')
  await expect.poll(async() => (await readFile(filePath, 'utf8')).replace(/\r\n/g, '\n').trimEnd()).toBe(markdown)
}

const placeCaretAtContentStart = async(page: Page, index: number): Promise<void> => {
  await page.evaluate((idx) => {
    const root = document.querySelector('.editor-component') as HTMLElement | null
    if (!root) return
    root.focus()
    const spans = root.querySelectorAll('span.mu-paragraph-content')
    const target = spans[idx]
    if (!target) return
    const range = document.createRange()
    range.selectNodeContents(target)
    range.collapse(true)
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    // Muya updates its active block on click/keyup; selectionchange alone is insufficient.
    root.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    )
  }, index)
  await page.waitForTimeout(150)
}

const selectItemText = async(page: Page, first: string, last = first): Promise<void> => {
  await page.locator('.editor-component').evaluate((root, { first, last }) => {
    root.focus()
    const spans = Array.from(root.querySelectorAll('.mu-paragraph-content'))
    const start = spans.find(span => span.textContent === first)
    const end = spans.find(span => span.textContent === last)
    const selection = window.getSelection()
    if (!start || !end || !selection) throw new Error('Could not select the list item text')

    const range = document.createRange()
    range.setStart(start, 0)
    range.setEnd(end, end.childNodes.length)
    selection.removeAllRanges()
    selection.addRange(range)
  }, { first, last })
}

// Count how many top-level list items exist (li that are NOT inside a nested
// list) vs. items that live inside a nested list (ul/ol that is itself a
// descendant of an li).
const listShape = async(page: Page): Promise<{ topLevelItems: number; nestedItems: number }> => {
  return await page.evaluate(() => {
    const root = document.querySelector('.editor-component')
    if (!root) return { topLevelItems: 0, nestedItems: 0 }
    const allItems = Array.from(root.querySelectorAll('li'))
    let topLevelItems = 0
    let nestedItems = 0
    for (const li of allItems) {
      // A nested item is one whose nearest ancestor list (ul/ol) is itself
      // inside another li.
      const parentList = li.parentElement
      const inNested = !!parentList && !!parentList.closest('li')
      if (inNested) nestedItems++
      else topLevelItems++
    }
    return { topLevelItems, nestedItems }
  })
}

test.describe('List Tab/Shift-Tab nesting (items 30, 42)', () => {
  let app: ElectronApplication
  let page: Page
  let filePath: string

  test.afterEach(async() => {
    if (app) await app.close()
  })

  test('Tab nests the second bullet item under the first; Shift-Tab flattens it', async() => {
    ({ app, page, filePath } = await launchWithMarkdown('- item one\n- item two\n'))
    await page.waitForFunction(
      () => {
        const root = document.querySelector('.editor-component')
        return !!root && root.querySelectorAll('ul li').length >= 2
      },
      null,
      { timeout: 5000 }
    )

    await expect.poll(() => listShape(page)).toEqual({ topLevelItems: 2, nestedItems: 0 })
    expect(await page.locator('.editor-component ul li ul li').count()).toBe(0)

    // Put the caret in the SECOND list item (index 1 of the content spans),
    // then press Tab. The engine indents item two into a nested ul inside the
    // first li.
    await placeCaretAtContentStart(page, 1)
    await page.keyboard.press('Tab')

    await page.waitForSelector('.editor-component ul li ul li', {
      state: 'attached',
      timeout: 5000
    })
    await expect.poll(() => listShape(page)).toEqual({ topLevelItems: 1, nestedItems: 1 })

    // The serialized markdown shows item two nested under item one. With the
    // default `listIndentation: 1` (number mode, count 1) the child list sits at
    // the parent's content column, i.e. the `- ` marker width (2 spaces).
    await expectSavedMarkdown(app, filePath, '- item one\n  - item two')

    await placeCaretAtContentStart(page, 1)
    await page.keyboard.press('Shift+Tab')

    await page.waitForFunction(
      () => {
        const root = document.querySelector('.editor-component')
        return !!root && root.querySelectorAll('ul li ul li').length === 0
      },
      null,
      { timeout: 5000 }
    )
    await expect.poll(() => listShape(page)).toEqual({ topLevelItems: 2, nestedItems: 0 })

    await expectSavedMarkdown(app, filePath, '- item one\n- item two')
  })

  test('Tab leaves the first item flat when there is no preceding item', async() => {
    ({ app, page } = await launchWithMarkdown('- only first\n- only second\n'))
    await page.waitForFunction(
      () => {
        const root = document.querySelector('.editor-component')
        return !!root && root.querySelectorAll('ul li').length >= 2
      },
      null,
      { timeout: 5000 }
    )

    await placeCaretAtContentStart(page, 0)
    await page.keyboard.press('Tab')
    await page.waitForTimeout(300)

    expect(await page.locator('.editor-component ul li ul li').count()).toBe(0)
    await expect.poll(() => listShape(page)).toEqual({ topLevelItems: 2, nestedItems: 0 })
  })

  test('Ordered list nests on Tab with the marker-width indent (3 spaces)', async() => {
    ({ app, page, filePath } = await launchWithMarkdown('1. alpha\n2. beta\n'))
    await page.waitForFunction(
      () => {
        const root = document.querySelector('.editor-component')
        return !!root && root.querySelectorAll('ol li').length >= 2
      },
      null,
      { timeout: 5000 }
    )

    await placeCaretAtContentStart(page, 1)
    await page.keyboard.press('Tab')

    await page.waitForSelector('.editor-component ol li ol li', {
      state: 'attached',
      timeout: 5000
    })
    await expect.poll(() => listShape(page)).toEqual({ topLevelItems: 1, nestedItems: 1 })

    // Ordered marker `1. ` is 3 chars wide, so the nested item indents by 3
    // spaces and the nested list restarts its numbering at 1.
    await expectSavedMarkdown(app, filePath, '1. alpha\n   1. beta')
  })
})

test.describe('Issue #6 list indentation', () => {
  let app: ElectronApplication
  let page: Page
  let filePath: string

  test.beforeEach(async() => {
    ({ app, page, filePath } = await launchWithMarkdown(''))
    await page.locator('.editor-component .mu-paragraph-content').click()
  })

  test.afterEach(async() => {
    if (app) await app.close()
  })

  for (const { kind, count } of [
    { kind: 'bullet', count: 1 },
    { kind: 'bullet', count: 2 },
    { kind: 'ordered', count: 2 }
  ]) {
    test(`Tab nests ${count} ${kind} list items under the preceding list item`, async() => {
      const ordered = kind === 'ordered'
      const items = ['first item', 'second item']
      const list = ordered ? 'ol' : 'ul'
      const parentList = ordered ? 'ul' : 'ol'
      const container = page.locator('.editor-component .mu-container')
      const topLevelItems = container.locator(`:scope > ${list} > li`)

      await page.keyboard.type(ordered ? '- bullet parent' : '1. ordered parent')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.keyboard.type(`${ordered ? '2.' : '-'} ${items[0]}`)
      await page.keyboard.press('Enter')
      await page.keyboard.type(items[1])
      await expect(topLevelItems).toHaveText(items)

      await selectItemText(page, items[0], items[count - 1])
      await page.keyboard.press('Tab')

      const sublist = container.locator(`:scope > ${parentList} > li > ${list}`)
      await expect(sublist.locator(':scope > li')).toHaveText(items.slice(0, count))
      await expect(topLevelItems).toHaveCount(items.length - count)
      if (ordered) await expect(sublist).toHaveAttribute('start', '1')
    })
  }

  test('a new ordered sublist starts at 1 under a list that starts at 2', async() => {
    await page.keyboard.type('2. parent')
    await page.keyboard.press('Enter')
    await page.keyboard.type('child')
    await expect(page.locator('.editor-component ol[start="2"] > li')).toHaveText(['parent', 'child'])

    await selectItemText(page, 'child')
    await page.keyboard.press('Tab')

    const sublist = page.locator('.editor-component ol[start="2"] > li > ol')
    await expect(sublist).toHaveAttribute('start', '1')
    await expect(sublist.locator('li')).toHaveText('child')
    await expectSavedMarkdown(app, filePath, '2. parent\n   1. child')
  })
})
