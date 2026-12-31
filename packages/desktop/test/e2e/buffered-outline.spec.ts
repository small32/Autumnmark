import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type * as CodeMirror from '@/codeMirror'
import { clickMenuById, launchWithMarkdown, sendIpcToRenderer, showOutline } from './helpers'

test('switching tabs preserves the buffered index for subsequent edits', async() => {
  const markdown = '# Start\n\nBody text.\n\n## Nearby\n\n' +
    'Paragraphs between headings keep the document buffered.\n\n'.repeat(50000) + '# Distant\n'
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showTabBar: true }
  })
  try {
    await showOutline(app, page)
    const sidebar = page.locator('#sidebar-panel-outline')
    const labels = sidebar.locator('.el-tree-node__label')
    const tabs = page.locator('.tabs-container > li')
    const activeTab = tabs.and(page.locator('[aria-current="true"]'))
    const id = await activeTab.getAttribute('data-id')
    if (!id) throw new Error('Missing buffered tab')
    const bufferedTab = tabs.and(page.locator(`[data-id="${id}"]`))
    await expect(labels).toHaveText(['Start', 'Nearby', 'Distant'])
    await expect(sidebar.locator('.outline-progress')).toHaveCount(0)
    await app.evaluate(({ ipcMain }, id) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::pages'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing outline page reader')
      const pages: unknown[] = []
      Reflect.set(globalThis, 'tabOutlinePages', pages)
      handlers.set(channel, (...args) => {
        if (args[1] === id) pages.push(args[2])
        return read(...args)
      })
    }, id)
    const readPages = () => app.evaluate(() => Reflect.get(globalThis, 'tabOutlinePages'))

    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '# Other tab\n')
    await expect(labels).toHaveText(['Other tab'])
    const otherId = await activeTab.getAttribute('data-id')
    if (!otherId) throw new Error('Missing second tab')
    await bufferedTab.click()
    await expect(labels).toHaveText(['Start', 'Nearby', 'Distant'])
    await expect(labels.first()).toHaveAttribute('draggable', 'true')
    expect(await readPages()).toEqual([])

    const nearby = await labels.nth(1).evaluateHandle(element => element)
    const body = page.locator('.editor-component p').filter({ hasText: 'Body text.' })
    await body.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' Edited.')
    await expect(body).toHaveText('Body text. Edited.')
    await expect.poll(readPages).toEqual([0, 8])
    await expect(labels.first()).toHaveAttribute('draggable', 'true')
    await expect(labels).toHaveText(['Start', 'Nearby', 'Distant'])
    expect(await labels.nth(1).evaluate((element, before) => element === before, nearby)).toBe(true)

    await tabs.and(page.locator(`[data-id="${otherId}"]`)).click()
    await expect(labels).toHaveText(['Other tab'])
    await bufferedTab.click()
    await expect(labels).toHaveText(['Start', 'Nearby', 'Distant'])
    await expect(labels.first()).toHaveAttribute('draggable', 'true')
    expect(await readPages()).toEqual([0, 8])
    await labels.last().click()
    await expect(page.locator('.editor-component h1').filter({ hasText: 'Distant' })).toBeInViewport()
  } finally {
    await app.close()
  }
})

test('the buffered outline retains both ends and navigates in all editor layouts', async() => {
  const markdown = '# First outline heading\r\n\r\n' +
    'Text between distant headings.\r\n\r\n'.repeat(14000) +
    '```md\r\n# Inside a fence\r\n```\r\n\r\nLast outline heading\r\n====================\r\n'
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showSideBar: true }
  })
  try {
    await showOutline(app, page)
    const labels = page.locator('#sidebar-panel-outline .el-tree-node__label')
    const editor = page.locator('.editor-component[data-large-file]')
    const source = page.locator('.source-code .CodeMirror')
    await expect(labels).toHaveText(['First outline heading', 'Last outline heading'])
    await labels.last().click()
    await expect(editor.getByRole('heading', { name: 'Last outline heading' })).toBeInViewport()
    await expect(labels).toHaveText(['First outline heading', 'Last outline heading'])

    await clickMenuById(app, 'sourceCodeModeMenuItem')
    await expect(source).toBeVisible()
    await labels.first().click()
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'First outline heading' })).toBeInViewport()

    await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'split' })
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    await expect(preview).toBeVisible()
    await labels.last().click()
    await expect(preview.getByRole('heading', { name: 'Last outline heading' })).toBeInViewport()
    await expect(labels).toHaveText(['First outline heading', 'Last outline heading'])
    await source.evaluate(element => {
      const cm = (element as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
      const title = 'Last outline heading'
      const index = cm.getValue().indexOf(title)
      if (index < 0) throw new Error('Expected the source window to contain the final heading')
      cm.replaceRange('Edited outline heading', cm.posFromIndex(index), cm.posFromIndex(index + title.length))
    })
    await expect(labels).toHaveText(['First outline heading', 'Edited outline heading'])
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(labels).toHaveText(['First outline heading', 'Last outline heading'])
  } finally {
    await app.close()
  }
})

test('a local title edit reuses the indexed suffix and keeps distant headings navigable', async() => {
  const markdown = '# Start\n\nBody text.\n\n## Nearby\n\n' +
    'Paragraphs between headings keep the document buffered.\n\n'.repeat(50000) + '# Distant\n'
  const { app, page } = await launchWithMarkdown(markdown, { preferences: { language: 'en', autoSave: false } })
  try {
    await showOutline(app, page)
    const labels = page.locator('#sidebar-panel-outline .el-tree-node__label')
    await expect(labels).toHaveText(['Start', 'Nearby', 'Distant'])
    const root = page.getByRole('treeitem', { name: 'Start', exact: true })
    const originalRow = await root.evaluateHandle(element => element)
    const toggle = root.locator('.virtual-outline-toggle')
    const arrow = toggle.locator('svg')
    await expect(arrow).toHaveCSS('width', '12px')
    await expect(arrow).toHaveCSS('height', '12px')
    await toggle.click({ position: { x: 2, y: 2 } })
    await expect(arrow).toHaveCSS('width', '12px')
    await expect(labels).toHaveText(['Start', 'Distant'])
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::pages'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing outline page reader')
      const pages: unknown[] = []
      Reflect.set(globalThis, 'outlineEditPages', pages)
      handlers.set(channel, (...args) => {
        pages.push(args[2])
        return read(...args)
      })
    })
    const heading = page.locator('.editor-component h1').filter({ hasText: 'Start' })
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edited')
    await expect(labels).toHaveText(['Start edited', 'Distant'])
    const renamed = page.getByRole('treeitem', { name: 'Start edited', exact: true })
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'outlineEditPages'))).toEqual([0, 8])
    await expect(labels.first()).toHaveAttribute('draggable', 'true')
    expect(await renamed.evaluate((element, before) => element === before, originalRow)).toBe(true)
    await labels.last().click()
    await expect(page.locator('.editor-component h1').filter({ hasText: 'Distant' })).toBeInViewport()
  } finally {
    await app.close()
  }
})

for (const { title, resumePage, name } of [
  { title: 'Center', name: 'saving reuses the outline when the page boundaries stay the same' },
  { title: 'Expanded middle heading', resumePage: 16, name: 'saving keeps the outline mounted while reindexing shifted pages' }
]) {
  test(name, async() => {
    const spacer = 'Paragraph text to keep the outline buffered.\n\n'.repeat(28000)
    const markdown = '# Start\n\n' + spacer + '## Middle\n\n' + spacer + '# Distant\n'
    const { app, page, filePath } = await launchWithMarkdown(markdown, { preferences: { language: 'en', autoSave: false } })
    try {
      await showOutline(app, page)
      const labels = page.locator('#sidebar-panel-outline .el-tree-node__label')
      await expect(labels).toHaveText(['Start', 'Middle', 'Distant'])
      await clickMenuById(app, 'sourceCodeModeMenuItem')
      const source = page.locator('.source-code .CodeMirror')
      await labels.nth(1).click()
      await expect(source.locator('.CodeMirror-line').filter({ hasText: '## Middle' })).toBeInViewport()
      await source.evaluate((element, title) => {
        const cm = (element as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
        const index = cm.getValue().indexOf('Middle')
        if (index < 0) throw new Error('Expected the middle heading in the source window')
        cm.replaceRange(title, cm.posFromIndex(index), cm.posFromIndex(index + 'Middle'.length))
      }, title)
      await expect(labels.nth(1)).toHaveText(title)
      await expect(labels.nth(1)).toHaveAttribute('draggable', 'true')
      const before = await labels.nth(1).evaluateHandle(element => element)

      await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
        const channel = 'mt::large-file::pages'
        const read = handlers.get(channel)
        if (!read) throw new Error('Missing outline page reader')
        const scan = { pages: [] as unknown[], release: () => {} }
        const pause = new Promise<void>(resolve => { scan.release = resolve })
        Reflect.set(globalThis, 'savedOutlineScan', scan)
        handlers.set(channel, async(...args) => {
          scan.pages.push(args[2])
          await pause
          return read(...args)
        })
      })
      const readPages = () => app.evaluate(() => Reflect.get(globalThis, 'savedOutlineScan').pages)
      await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
      await expect.poll(async() => (await readFile(filePath, 'utf8')).includes(`## ${title}\n`)).toBe(true)
      await expect(page.locator('.tabs-container > li[aria-current="true"]')).not.toHaveClass(/unsaved/)
      if (resumePage !== undefined) await expect.poll(readPages).toEqual([resumePage])
      await expect(labels).toHaveText(['Start', title, 'Distant'])
      expect(await labels.nth(1).evaluate((element, before) => element === before, before)).toBe(true)

      await labels.last().click()
      await app.evaluate(() => Reflect.get(globalThis, 'savedOutlineScan').release())
      await expect(source.locator('.CodeMirror-line').filter({ hasText: '# Distant' })).toBeInViewport()
      await expect(labels.last()).toHaveAttribute('draggable', 'true')
      if (resumePage === undefined) expect(await readPages()).toEqual([])
    } finally {
      await app.evaluate(() => Reflect.get(globalThis, 'savedOutlineScan')?.release()).catch(() => {})
      await app.close()
    }
  })
}

test('edited titles stay current while the buffered outline scan is blocked', async() => {
  const markdown = '# Start\r\n\r\nOrdinary body text.\r\n\r\nNearby\r\n======\r\n\r\n[^note]: A footnote.\r\n\r\n' +
    'Text between distant headings.\r\n\r\n'.repeat(50000) + '# Distant\r\n'
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showSideBar: true }
  })
  try {
    await showOutline(app, page)
    const labels = page.locator('#sidebar-panel-outline .el-tree-node__label')
    await expect(labels).toHaveText(['Start', 'Nearby', 'Distant'])
    await expect(page.locator('#sidebar-panel-outline .outline-progress')).toHaveCount(0)
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
      const channel = 'mt::large-file::pages'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing outline page reader')
      const scan = { blocked: 0, release: () => {} }
      const pause = new Promise<void>(resolve => { scan.release = resolve })
      Reflect.set(globalThis, 'pausedOutlineScan', scan)
      handlers.set(channel, async(...args) => {
        scan.blocked++
        await pause
        return read(...args)
      })
    })

    const editor = page.locator('.editor-component')
    const start = editor.locator('.mu-container h1').filter({ hasText: 'Start' })
    await start.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' edited')
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'pausedOutlineScan').blocked)).toBeGreaterThan(0)
    await expect(labels).toHaveText(['Start edited', 'Nearby', 'Distant'])
    await page.getByRole('treeitem', { name: 'Start edited', exact: true }).click()
    await expect(start.filter({ hasText: 'Start edited' })).toBeInViewport()

    await clickMenuById(app, 'sourceCodeModeMenuItem')
    const source = page.locator('.source-code .CodeMirror')
    await expect(source).toBeVisible()
    await source.evaluate(element => {
      const cm = (element as HTMLElement & { CodeMirror: CodeMirror.Editor }).CodeMirror
      const text = 'Ordinary body text.'
      const body = cm.getValue().indexOf(text)
      if (body < 0) throw new Error('Expected the body in the source window')
      cm.replaceRange(' Changed.', cm.posFromIndex(body + text.length))
      const start = cm.getValue().indexOf('Nearby')
      if (start < 0) throw new Error('Expected the Setext title in the source window')
      cm.replaceRange(' new', cm.posFromIndex(start + 'Nearby'.length))
    })
    await expect(labels).toHaveText(['Start edited', 'Nearby new', 'Distant'])
    const nearby = page.getByRole('treeitem', { name: 'Nearby new', exact: true })
    await nearby.click()
    await expect(source.locator('.CodeMirror-line').filter({ hasText: 'Nearby new' })).toBeInViewport()
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(labels).toHaveText(['Start edited', 'Nearby', 'Distant'])

    await app.evaluate(() => Reflect.get(globalThis, 'pausedOutlineScan').release())
    await expect(labels).toHaveText(['Start edited', 'Nearby', 'Distant'])
    await expect(labels.first()).toHaveAttribute('draggable', 'true')
    await labels.last().click()
    await expect(source.locator('.CodeMirror-line').filter({ hasText: /^# Distant$/ })).toBeInViewport()
  } finally {
    await app.evaluate(() => Reflect.get(globalThis, 'pausedOutlineScan')?.release()).catch(() => {})
    await app.close()
  }
})

test('a dense buffered outline mounts only a bounded number of rows', async() => {
  test.setTimeout(60000)
  const count = 100000
  const long = 'A long heading '.repeat(8).trim()
  const markdown = '# Collection\n\n' + Array.from({ length: count }, (_, index) =>
    `## ${index === count - 2 ? long : `Heading ${index + 1}`}\n`).join('')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showSideBar: true }
  })
  try {
    await showOutline(app, page)
    const sidebar = page.locator('#sidebar-panel-outline')
    const tree = sidebar.getByRole('tree')
    await expect(tree).toBeVisible()
    await expect(sidebar.locator('.outline-progress')).toHaveCount(0, { timeout: 35000 })
    expect(await tree.getByRole('treeitem').count()).toBeLessThan(100)
    await tree.press('End')
    await expect(tree.getByRole('treeitem', { name: `Heading ${count}`, exact: true })).toBeInViewport()
    expect(await tree.getByRole('treeitem').count()).toBeLessThan(100)
    await tree.press('Enter')
    await expect(page.locator('.editor-component h2').filter({ hasText: `Heading ${count}` })).toBeInViewport()
    await sendIpcToRenderer(app, 'mt::user-preference', { wordWrapInToc: true })
    const wrapped = tree.getByRole('treeitem', { name: long, exact: true })
    await expect.poll(async() => (await wrapped.boundingBox())?.height ?? 0).toBeGreaterThan(50)
    await tree.press('End')
    await expect(tree.getByRole('treeitem', { name: `Heading ${count}`, exact: true })).toBeInViewport()
    await page.getByRole('button', { name: 'Collapse all' }).click()
    await expect(tree.getByRole('treeitem')).toHaveCount(1)
    await page.getByRole('button', { name: 'Expand all' }).click()
    await tree.press('Home')
    await expect(tree.getByRole('treeitem', { name: 'Collection', exact: true })).toBeInViewport()
  } finally {
    await app.close()
  }
})

test('buffered section drag reorders sections with known boundaries and can be undone', async() => {
  const markdown = '# First\n\nFirst paragraph.\n\n# Second\n\nSecond paragraph.\n\n# Third\n\n' +
    'Later paragraphs keep the document buffered.\n\n'.repeat(1200)
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', autoSave: false },
    windowLayout: { showSideBar: true }
  })
  try {
    await showOutline(app, page)
    const sidebar = page.locator('#sidebar-panel-outline')
    const labels = sidebar.locator('.el-tree-node__label')
    await expect(labels).toHaveText(['First', 'Second', 'Third'])
    await expect(sidebar.locator('.outline-progress')).toHaveCount(0)
    await labels.first().dragTo(labels.nth(1), { targetPosition: { x: 10, y: 15 } })
    await expect(labels).toHaveText(['Second', 'First', 'Third'])
    await expect(page.locator('.editor-component h1').first()).toContainText('Second')
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(labels).toHaveText(['First', 'Second', 'Third'])
  } finally {
    await app.close()
  }
})
