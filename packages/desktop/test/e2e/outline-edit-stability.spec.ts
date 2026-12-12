import { expect, test } from '@playwright/test'
import type * as CodeMirror from '@/codeMirror'
import type { Page } from 'playwright'
import type { EditorState } from '../../src/renderer/src/store/editor'
import { enterSourceMode, launchElectron, sendIpcToRenderer, showOutline } from './helpers'

type OutlineStore = Pick<EditorState, 'toc' | 'listToc' | 'bufferedOutline'>

const outlineStore = (page: Page) => page.locator('#app[data-v-app]').evaluateHandle(element => {
  const root = element as HTMLElement & {
    __vue_app__?: { config: { globalProperties: { $pinia: { _s: Map<string, OutlineStore> } } } }
  }
  const store = root.__vue_app__?.config.globalProperties.$pinia._s.get('editor')
  if (!store) throw new Error('Editor store is unavailable')
  return store
})

const outlineLabels = (page: Page) => page.locator('#sidebar-panel-outline .el-tree-node__label')

async function launchDraft(markdown: string) {
  const launched = await launchElectron([], {
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showSideBar: true }
  })
  await sendIpcToRenderer(launched.app, 'mt::new-untitled-tab', true, markdown)
  await showOutline(launched.app, launched.page)
  return launched
}

test('body edits and undo keep the outline while source navigation tracks moved headings', async() => {
  const { app, page } = await launchDraft('# First\n\nBody text\n\n## Child\n\n# Second\n')
  try {
    const labels = outlineLabels(page)
    await expect(labels).toHaveText(['First', 'Child', 'Second'])
    await page.locator('.side-bar-toc .el-tree-node__content').filter({ hasText: 'First' })
      .locator('.el-tree-node__expand-icon').click()
    await expect(labels.filter({ hasText: 'Child' })).toBeHidden()
    const store = await outlineStore(page)
    const renderedTree = await store.getProperty('toc')
    const paragraph = page.locator('.mu-container p').filter({ hasText: 'Body text' })
    await paragraph.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' xyz', { delay: 40 })
    await expect(paragraph).toContainText('Body text xyz')

    await paragraph.evaluate(element => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', ' pasted')
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })
    await expect(paragraph).toContainText('pasted')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(paragraph).not.toContainText('pasted')
    expect(await store.evaluate((state, tree) => state.toc === tree, renderedTree)).toBe(true)
    await expect(labels.filter({ hasText: 'Child' })).toBeHidden()
    await expect(page.locator('.side-bar-toc .is-current > .el-tree-node__content .el-tree-node__label'))
      .toHaveText('First')

    await enterSourceMode(page, app)
    const cm = page.locator('.source-code .CodeMirror')
    const source = await cm.evaluateHandle(element => {
      const editor = (element as HTMLElement & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!editor) throw new Error('Source editor is unavailable')
      return editor
    })
    await expect.poll(() => source.evaluate(editor => editor.getValue())).toContain('# Second')
    await expect.poll(() => store.evaluate(state => state.listToc[0]?.slug)).toMatch(/^source-/)
    const sourceTree = await store.getProperty('toc')
    await source.evaluate(editor => {
      editor.replaceRange('\n\nExtra body line', { line: 2, ch: editor.getLine(2).length })
    })
    await labels.filter({ hasText: 'Second' }).click()
    await expect.poll(() => source.evaluate(editor => editor.getLine(editor.getCursor().line))).toBe('# Second')
    expect(await store.evaluate((state, tree) => state.toc === tree, sourceTree)).toBe(true)

    await source.evaluate(editor => {
      const { line } = editor.getCursor()
      editor.replaceRange('# Renamed', { line, ch: 0 }, { line, ch: editor.getLine(line).length })
    })
    await expect(labels.filter({ hasText: 'Renamed' })).toBeVisible()
    await expect(labels.filter({ hasText: 'Second' })).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('paged outline stays visible while positions are refreshed after a body edit', async() => {
  const markdown = '# First\n\nBody text\n\n# Nearby\n\n' +
    'Text between distant headings.\n\n'.repeat(4600) + '# Distant\n'
  const { app, page } = await launchDraft(markdown)
  try {
    const labels = outlineLabels(page)
    const progress = page.locator('#sidebar-panel-outline .outline-progress')
    await expect(labels).toHaveText(['First', 'Nearby', 'Distant'])
    await expect(progress).toHaveCount(0)
    const store = await outlineStore(page)
    const nearby = await store.evaluate(state => state.bufferedOutline?.items.find(item => item.content === 'Nearby'))
    if (!nearby) throw new Error('Nearby heading is missing from the index')
    const progressAppeared = await page.locator('#sidebar-panel-outline').evaluateHandle(panel => {
      const state = { shown: false }
      const observer = new MutationObserver(records => {
        for (const { addedNodes } of records) {
          for (const node of addedNodes) {
            if (node instanceof Element && node.matches('.outline-progress')) state.shown = true
          }
        }
      })
      observer.observe(panel, { childList: true, subtree: true })
      return state
    })
    const paragraph = page.locator('.mu-container p').filter({ hasText: 'Body text' })
    await paragraph.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' xyz', { delay: 40 })
    await expect(paragraph).toContainText('Body text xyz')
    await expect.poll(() => store.evaluate(state => state.bufferedOutline?.items.find(item => item.content === 'Nearby')))
      .toMatchObject({ slug: nearby.slug, position: { offset: nearby.position.offset + 4 } })
    await expect(labels).toHaveText(['First', 'Nearby', 'Distant'])
    expect(await progressAppeared.evaluate(state => state.shown)).toBe(false)
    await labels.filter({ hasText: 'Nearby' }).click()
    await expect(page.locator('.mu-container h1').filter({ hasText: 'Nearby' })).toBeInViewport()
  } finally {
    await app.close()
  }
})
