import { expect, test } from '@playwright/test'
import type * as CodeMirror from '@/codeMirror'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { launchElectron, launchWithMarkdown, openProjectFolder, sendIpcToRenderer, waitForEditor, waitForMenuReady } from './helpers'

test('large split documents render a source viewport and retain preview blocks during edits', async() => {
  const markdown = Array.from({ length: 650 }, (_, i) =>
    `## Section ${i}\n\nBody ${i} with a consistent paragraph width for comparing both scroll positions.`
  ).join('\n\n')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', autoSave: false, editorLayout: 'split' }
  })
  try {
    const source = page.locator('.source-code .CodeMirror')
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    const rendered = preview.locator('h2').filter({ hasText: 'Section 320' })
    await expect(preview.locator('h2').filter({ hasText: 'Section 0' })).toBeVisible()
    const rail = page.locator('.large-file-scrollbar')
    await rail.evaluate((element, fraction) => {
      element.scrollTop = fraction * (element.scrollHeight - element.clientHeight)
    }, markdown.indexOf('## Section 320') / markdown.length)
    const scrollToHeading = () => rendered.evaluate(async el => {
      const viewport = el.closest('.split-preview')
      if (!viewport) throw new Error('No preview viewport')
      // A long jump can change estimated heights when the destination's blocks enter the viewport.
      let stableFrames = 0
      for (let frame = 0; frame < 16; frame++) {
        const offset = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top
        if (Math.abs(offset) < 2) {
          if (++stableFrames === 2) return
        } else {
          stableFrames = 0
          viewport.scrollTop += offset
        }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      }
      throw new Error('The heading did not settle at the top of the preview')
    })
    await expect(rendered).toBeAttached()
    await expect(page.locator('.editor-component > .mu-container > *')).toHaveCount(1)
    await expect.poll(() => source.locator('.CodeMirror-line').count()).toBeLessThan(200)
    await scrollToHeading()
    await rendered.evaluate(el => el.setAttribute('data-test-retained', 'true'))
    await expect(source.locator('.CodeMirror-line').filter({ hasText: '## Section 320' })).toBeAttached()

    await source.evaluate(el => {
      const cm = (el as Element & { CodeMirror?: CodeMirror.Editor }).CodeMirror
      if (!cm) throw new Error('No source editor')
      const line = cm.getValue().split('\n').indexOf('## Section 320')
      if (line < 0) throw new Error('Expected the section in the active source window')
      cm.replaceRange('## Inserted heading\n\n', { line, ch: 0 })
    })
    await expect(preview.locator('h2').filter({ hasText: 'Inserted heading' })).toBeAttached()
    await expect(rendered).toHaveAttribute('data-test-retained', 'true')
    await scrollToHeading()

    const sourceTop = await source.evaluate(el => el.querySelector('.CodeMirror-scroll')?.scrollTop ?? 0)
    expect(sourceTop).toBeGreaterThan(0)
    const previewPosition = await rendered.evaluate(el => {
      const viewport = el.closest('.split-preview')
      if (!viewport) throw new Error('No preview viewport')
      return { top: viewport.scrollTop, headingOffset: el.getBoundingClientRect().top - viewport.getBoundingClientRect().top }
    })
    expect(previewPosition.top).toBeGreaterThan(0)
    const originalId = await page.locator('.document-body').getAttribute('data-document-id')
    if (!originalId) throw new Error('Expected the original document ID')
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '# Short tab\n')
    await expect(preview.getByRole('heading', { name: 'Short tab' })).toBeVisible()
    await expect(source.locator('.CodeMirror-line').filter({ hasText: '# Short tab' })).toBeVisible()
    const firstVisiblePreview = await page.locator('.tabs-container > li').first().evaluate(async(tab, id) => {
      if (!(tab instanceof HTMLElement)) throw new Error('Expected the original tab')
      tab.click()
      for (let frame = 0; frame < 60; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const body = document.querySelector('.document-body')
        const viewport = body?.querySelector<HTMLElement>('.split-preview')
        if (body?.getAttribute('data-document-id') === id && viewport?.closest('[aria-busy="false"]')) {
          const heading = [...viewport.querySelectorAll('h2')].find(heading => heading.textContent?.includes('Section 320'))
          return {
            top: viewport.scrollTop,
            headingOffset: heading ? heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top : null
          }
        }
      }
      throw new Error('The preview did not become visible')
    }, originalId)
    expect(firstVisiblePreview.top).toBeGreaterThan(0)
    expect(firstVisiblePreview.headingOffset).not.toBeNull()
    expect(Math.abs((firstVisiblePreview.headingOffset ?? Infinity) - previewPosition.headingOffset)).toBeLessThan(10)
    await expect(rendered).toBeAttached()
    await expect.poll(() => source.evaluate(el => el.querySelector('.CodeMirror-scroll')?.scrollTop ?? 0)).toBeGreaterThan(sourceTop - 100)

    await sendIpcToRenderer(app, 'mt::user-preference', { editorLayout: 'wysiwyg' })
    const inserted = page.locator('.editor-component h2').filter({ hasText: 'Inserted heading' })
    await expect(inserted).toBeAttached()
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(inserted).toHaveCount(0)
    await expect(page.locator('.editor-component h2').filter({ hasText: 'Section 320' })).toBeAttached()
  } finally {
    await app.close()
  }
})

for (const from of ['tab bar', 'opened files']) {
  test(`pressing in the ${from} prepares a large document before click and displays it on the first frame`, async() => {
    const { app, page, filePath } = await launchWithMarkdown('# Original\n', {
      windowLayout: { showTabBar: true }
    })
    try {
      await waitForMenuReady(app)
      if (from === 'opened files') await openProjectFolder(app, page, path.dirname(filePath), filePath)
      const tabs = page.locator('.tabs-container > li')
      await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, 'Neighbor')
      await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, '## Press target\n\nParagraph for the viewport.\n\n'.repeat(1600))
      await expect(tabs).toHaveCount(3)
      const id = await tabs.last().getAttribute('data-id')
      const target = from === 'tab bar' ? tabs.last() : page.locator(`.opened-files-list .opened-file[data-id="${id}"]`)
      await expect(target).toBeVisible()
      await target.evaluate(element => {
        Reflect.set(globalThis, '__AUTUMNMARK_TAB_PERF__', true)
        // Isolate the press from the optional 30 ms hover path even on a busy runner.
        element.addEventListener('pointerenter', event => event.stopImmediatePropagation(), { capture: true })
        element.addEventListener('click', () => requestAnimationFrame(() => {
          const body = document.querySelector<HTMLElement>('.document-body')
          Reflect.set(globalThis, 'firstTabFrame', {
            id: body?.dataset.documentId,
            selected: element.getAttribute('aria-current'),
            ready: !body?.inert && !document.querySelector('.document-loading') &&
              body?.querySelector('.editor-component h2')?.textContent?.includes('Press target')
          })
        }), { once: true })
      })
      await target.hover()
      const mark = 'mt:tab-prewarm:' + id
      expect(await page.evaluate(mark => performance.getEntriesByName(mark).length, mark)).toBe(0)
      await page.mouse.down()
      await page.waitForFunction(mark => performance.getEntriesByName(mark).length > 0, mark)
      await expect(tabs.first()).toHaveAttribute('aria-current', 'true')
      await expect(page.locator('.editor-component h1')).toContainText('Original')
      await expect(page.locator('.document-loading')).toHaveCount(0)
      await page.mouse.up()
      await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, 'firstTabFrame')))
        .toEqual({ id, selected: 'true', ready: true })
    } finally {
      await app.close()
    }
  })
}

test('a fully prewarmed large tab shows its body on the first frame', async() => {
  const { app, page } = await launchWithMarkdown('# Current tab\n', {
    windowLayout: { showTabBar: true }
  })
  try {
    await waitForMenuReady(app)
    const tabs = page.locator('.tabs-container > li')
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, '# Adjacent tab\n')
    await expect(tabs).toHaveCount(2)
    const section = '## Prewarmed content\n\n```typescript\nconst sample = "A long document used to check tab activation";\n```\n\n'
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, section.repeat(320))
    await expect(tabs).toHaveCount(3)
    await expect(tabs.first()).toHaveAttribute('aria-current', 'true')
    const target = tabs.last()
    const id = await target.getAttribute('data-id')
    if (!id) throw new Error('Expected a large tab ID')

    await page.evaluate(() => {
      (globalThis as { __AUTUMNMARK_TAB_PERF__?: boolean }).__AUTUMNMARK_TAB_PERF__ = true
    })
    await target.hover()
    await page.waitForFunction(id => performance.getEntriesByName(`mt:tab-prewarm:${id}`, 'mark').length > 0, id)
    await expect.poll(() => page.evaluate(() =>
      performance.getEntriesByName('mt:markdown-worker:parse', 'measure').length)).toBeGreaterThan(0)

    const firstFrame = await target.evaluate(async tab => {
      if (!(tab instanceof HTMLElement)) throw new Error('Expected an HTML tab')
      tab.click()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      return {
        selected: tab.getAttribute('aria-current'),
        documentId: document.querySelector('.document-body')?.getAttribute('data-document-id'),
        hasContent: document.querySelector('.editor-component h2')?.textContent?.includes('Prewarmed content'),
        headingCount: document.querySelectorAll('.editor-component h2').length,
        loading: !!document.querySelector('.document-loading')
      }
    })
    expect(firstFrame).toMatchObject({ selected: 'true', documentId: id, hasContent: true, loading: false })
    expect(firstFrame.headingCount).toBeLessThan(20)
  } finally {
    await app.close()
  }
})

test('opening an already listed file cancels a hover prewarm still reading pages', async() => {
  const directory = mkdtempSync(path.join(tmpdir(), 'autumnmark-prewarm-cancel-'))
  const files = ['first', 'second'].map(name => {
    const pathname = path.join(directory, name + '.md')
    writeFileSync(pathname, '# Body of ' + name + '\n\n' + 'A paragraph for the partial document window.\n\n'.repeat(8000))
    return pathname
  })
  const { app, page } = await launchElectron(files, {
    preferences: { language: 'en', autoSave: false, openFilesInNewWindow: false },
    windowLayout: { showTabBar: true }
  })
  try {
    const tabs = page.locator('.tabs-container > li')
    await expect(tabs).toHaveCount(2)
    const heading = page.locator('.editor-component h1')
    await expect(heading).toBeVisible()
    const active = await heading.textContent()
    const name = active?.includes('first') ? 'second' : 'first'
    const pathname = path.join(directory, name + '.md')
    const tab = tabs.filter({ hasText: name + '.md' })
    const id = await tab.getAttribute('data-id')
    await app.evaluate(({ ipcMain }, documentId) => {
      type Handler = (...args: unknown[]) => Promise<unknown>
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
      const gates = { reads: 0, contexts: 0, hoverDone: false, releaseHover: undefined as undefined | (() => void) }
      Reflect.set(globalThis, 'tabReadGates', gates)
      const read = handlers.get('mt::large-file::window')
      const context = handlers.get('mt::large-file::context')
      if (!read || !context) throw new Error('Missing viewport request handlers')
      handlers.set('mt::large-file::window', async(...args) => {
        if (args[1] !== documentId || ++gates.reads !== 1) return read(...args)
        await new Promise<void>(resolve => { gates.releaseHover = resolve })
        const result = await read(...args)
        gates.hoverDone = true
        return result
      })
      handlers.set('mt::large-file::context', (...args) => {
        if (args[1] === documentId) gates.contexts++
        return context(...args)
      })
    }, id)
    await tab.hover()
    await expect.poll(() => app.evaluate(() => !!Reflect.get(globalThis, 'tabReadGates').releaseHover)).toBe(true)
    await sendIpcToRenderer(app, 'mt::switch-tab-by-file_path', pathname)
    await expect(heading).toContainText('Body of ' + name)
    await app.evaluate(() => Reflect.get(globalThis, 'tabReadGates').releaseHover())
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'tabReadGates').hoverDone)).toBe(true)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await app.evaluate(() => Reflect.get(globalThis, 'tabReadGates').contexts)).toBe(1)
    await expect(page.locator('.document-loading')).toBeHidden()
  } finally {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('split tabs prewarm the preview and activate both panes together', async() => {
  const { app, page } = await launchWithMarkdown('# Current tab\n', {
    preferences: { language: 'en', editorLayout: 'split' },
    windowLayout: { showTabBar: true }
  })
  try {
    const tabs = page.locator('.tabs-container > li')
    const original = tabs.first()
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    await expect(preview.getByRole('heading', { name: 'Current tab' })).toBeVisible()
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, '# Adjacent tab\n')
    await expect(tabs).toHaveCount(2)

    const section = `## Large split tab\n\n${'Paragraph with **formatting** for both panes. '.repeat(9)}\n\n`
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', false, section.repeat(180))
    await expect(tabs).toHaveCount(3)
    const target = tabs.last()
    const id = await target.getAttribute('data-id')
    if (!id) throw new Error('Expected a large tab ID')

    const cancelled = await target.evaluate(async tab => {
      const current = document.querySelector<HTMLElement>('.tabs-container > li[aria-current]')
      if (!(tab instanceof HTMLElement) || !current) throw new Error('Expected both tabs')
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      tab.click()
      await frame()
      const loading = !!document.querySelector('.document-loading')
      const outgoing = document.querySelector('.document-body')?.getAttribute('data-document-id')
      current.click()
      await frame()
      return { loading, stayedOnOriginal: outgoing === current.dataset.id }
    })
    expect(cancelled).toEqual({ loading: true, stayedOnOriginal: true })
    await expect(original).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('.document-loading')).toHaveCount(0)

    await page.evaluate(() => {
      (globalThis as { __AUTUMNMARK_TAB_PERF__?: boolean }).__AUTUMNMARK_TAB_PERF__ = true
    })
    await target.hover()
    await page.waitForFunction(id => performance.getEntriesByName(`mt:tab-prewarm:${id}`, 'mark').length > 0, id)
    const firstFrame = await target.evaluate(async tab => {
      if (!(tab instanceof HTMLElement)) throw new Error('Expected an HTML tab')
      tab.click()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      return {
        documentId: document.querySelector('.document-body')?.getAttribute('data-document-id'),
        source: document.querySelector('.source-virtual .CodeMirror-line')?.textContent?.trim(),
        preview: document.querySelector('.split-preview-pane[aria-busy="false"] h2')?.textContent?.includes('Large split tab'),
        loading: !!document.querySelector('.document-loading')
      }
    })
    expect(firstFrame).toEqual({ documentId: id, source: '## Large split tab', preview: true, loading: false })

    await sendIpcToRenderer(app, 'mt::switch-tab-by-index', 0)
    await expect(preview.getByRole('heading', { name: 'Current tab' })).toBeVisible()
    await preview.locator('.mu-container').evaluate((element, tabId) => {
      const block = element as HTMLElement & { __MUYA_BLOCK__?: { muya: { evictDocument(id: string): void } } }
      if (!block.__MUYA_BLOCK__) throw new Error('Expected the preview engine')
      block.__MUYA_BLOCK__.muya.evictDocument(tabId)
    }, id)
    const sourceInput = page.locator('.source-code .cm-content')
    await sourceInput.focus()
    await sendIpcToRenderer(app, 'mt::switch-tab-by-index', 2)
    await expect(page.locator('.split-preview-pane')).toHaveAttribute('aria-busy', 'false')
    const headings = preview.getByRole('heading', { name: 'Large split tab' })
    await expect(headings.first()).toBeVisible()
    expect(await headings.count()).toBeLessThan(20)
    await expect(sourceInput).toBeFocused()
  } finally {
    await app.close()
  }
})

test('returning to a viewport across a page boundary restores the same blocks in the first frame', async() => {
  const short = test.info().outputPath('short.md')
  const long = test.info().outputPath('long.md')
  writeFileSync(short, '# Short document\n')
  // 每段恰好 64 字节，半程跳转落在物理页边界，段号用来区分相邻页面。
  const paragraphs = Array.from({ length: 65536 }, (_, i) =>
    `Paragraph ${String(i).padStart(5, '0')} with **bold text** and a [link](#section).`.padEnd(62, '.') + '\n\n')
  writeFileSync(long, '# Long document\n\n' + paragraphs.join(''))
  const { app, page } = await launchElectron([long, short], {
    preferences: { autoSave: false, language: 'en', openFilesInNewWindow: false },
    windowLayout: { showTabBar: true }
  })
  try {
    const tabs = page.locator('.tabs-container > li')
    const target = tabs.filter({ hasText: 'long.md' })
    await target.click()
    await expect(page.locator('.editor-component h1')).toContainText('Long document')
    const bar = page.locator('.large-file-scrollbar')
    await bar.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2 })
    await expect(page.locator('.editor-component h1')).toHaveCount(0)
    const control = page.locator('.large-file-scroll-control')
    await expect(control).toHaveAttribute('aria-valuenow', '50')
    const selector = '.editor-component .mu-container > p'
    const before = await page.locator(selector).first().evaluate(block => ({
      text: block.textContent, top: block.getBoundingClientRect().top
    }))
    await tabs.filter({ hasText: 'short.md' }).click()
    await expect(page.locator('.editor-component h1')).toContainText('Short document')
    const frame = await target.evaluate(async(element, selector) => {
      if (!(element instanceof HTMLElement)) throw new Error('Expected a tab')
      element.click()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const body = document.querySelector<HTMLElement>('.document-body')
      const block = body?.querySelector(selector)
      return {
        ready: !!body && body.dataset.documentId === element.dataset.id && !body.inert && !document.querySelector('.document-loading'),
        text: block?.textContent, top: block?.getBoundingClientRect().top
      }
    }, selector)
    expect(frame.ready).toBe(true)
    expect(frame.text).toBe(before.text)
    expect(Math.abs((frame.top ?? Infinity) - before.top)).toBeLessThan(2)
    await expect(control).toHaveAttribute('aria-valuenow', '50')
  } finally {
    await app.close()
  }
})

test('large table tabs show loading when needed and restore scroll on same-frame returns (#5860)', async() => {
  const directory = mkdtempSync(path.join(tmpdir(), 'marktext-large-tabs-'))
  const largePath = path.join(directory, 'large.md')
  const smallPath = path.join(directory, 'small.md')
  const section = [
    '## Section',
    '',
    '| Name | Description |',
    '| --- | --- |',
    ...Array.from({ length: 20 }, (_, i) => `| Row ${i} | ${'Long **formatted** cell with 中文 text. '.repeat(4)} |`),
    ''
  ].join('\n')
  writeFileSync(largePath, Array.from({ length: 55 }, (_, index) =>
    section.replace('## Section', `## Section ${index}`)).join('\n'))
  writeFileSync(smallPath, 'Small document\n\n'.repeat(1000))
  const { app, page } = await launchElectron([smallPath, largePath], { windowLayout: { showTabBar: true },
    preferences: { openFilesInNewWindow: false, language: 'en' }
  })
  try {
    await waitForEditor(page)
    await waitForMenuReady(app)
    const tabs = page.locator('.tabs-container > li')
    await expect(tabs).toHaveCount(2)
    const largeTab = tabs.filter({ hasText: 'large.md' })
    const smallTab = tabs.filter({ hasText: 'small.md' })
    const documentBody = page.locator('.document-body')
    const largeId = await largeTab.getAttribute('data-id')
    const smallId = await smallTab.getAttribute('data-id')
    if (!largeId || !smallId) throw new Error('Expected IDs for both tabs')

    await expect(documentBody).toHaveAttribute('data-document-id', smallId)
    const interrupted = await page.evaluate(async({ largeId, smallId }) => {
      const tab = document.querySelector<HTMLElement>(`.tabs-container > li[data-id="${largeId}"]`)
      const small = document.querySelector<HTMLElement>(`.tabs-container > li[data-id="${smallId}"]`)
      const body = document.querySelector('.document-body')
      if (!tab || !small || !body) throw new Error('Expected both tabs and the editor')
      const root = document.querySelector('#app') as Element & {
        __vue_app__?: {
          config: { globalProperties: { $pinia: { _s: Map<string, { tabs: { id: string; markdown: string }[] }> } } }
        }
      }
      const file = root.__vue_app__?.config.globalProperties.$pinia._s.get('editor')?.tabs.find(file => file.id === largeId)
      if (!file) throw new Error('Expected the large file')
      // Invalidate any speculative result so both frames exercise the on-demand path.
      file.markdown += '\n<!-- tab switch fixture revision -->\n'
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const isLoading = () => !!document.querySelector('.document-loading')

      tab.click()
      await frame()
      const firstFrame = {
        selected: tab.getAttribute('aria-current'),
        documentId: body.getAttribute('data-document-id'),
        loading: document.querySelector('.document-loading')?.textContent?.trim(),
        editorInert: body.hasAttribute('inert')
      }

      await frame()
      const wasBuilding = isLoading() && !body.querySelector('table')
      small.click()
      await frame()
      return {
        firstFrame,
        wasBuilding,
        after: { documentId: body.getAttribute('data-document-id'), loading: isLoading() }
      }
    }, { largeId, smallId })
    expect(interrupted.firstFrame).toEqual({
      selected: 'true',
      documentId: smallId,
      loading: 'Opening large.md…',
      editorInert: true
    })
    expect(interrupted.wasBuilding).toBe(true)
    expect(interrupted.after).toEqual({ documentId: smallId, loading: false })

    const viewport = page.locator('.editor-component.mu-editor')
    const tables = viewport.locator('table')
    await largeTab.click()
    await expect(tables.first()).toBeInViewport()
    expect(await tables.count()).toBeLessThan(8)
    await expect(page.locator('.document-loading')).toHaveCount(0)

    const rail = page.locator('.large-file-scrollbar')
    await rail.evaluate(element => {
      element.scrollTop = 0.4 * (element.scrollHeight - element.clientHeight)
    })
    await expect(viewport.locator('h2').filter({ hasText: 'Section 0' })).toHaveCount(0)
    const readingPosition = () => viewport.evaluate(element => {
      const viewportTop = element.getBoundingClientRect().top
      const headings = [...element.querySelectorAll('h2')]
      const heading = headings.find(heading => heading.getBoundingClientRect().bottom > viewportTop) ?? headings[0]
      if (!heading) return null
      return { name: heading.textContent, offset: heading.getBoundingClientRect().top - viewportTop }
    })
    await expect.poll(readingPosition).not.toBeNull()
    const position = await readingPosition()
    if (!position) throw new Error('Expected a heading near the reading position')

    await smallTab.click()
    await expect(documentBody).toHaveAttribute('data-document-id', smallId)
    await expect(viewport).toContainText('Small document')
    const firstFrame = await largeTab.evaluate(async tab => {
      if (!(tab instanceof HTMLElement)) throw new Error('Expected an HTML tab')
      tab.click()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      return {
        documentId: document.querySelector('.document-body')?.getAttribute('data-document-id'),
        tables: document.querySelectorAll('.editor-component table').length,
        loading: !!document.querySelector('.document-loading')
      }
    })
    expect(firstFrame).toMatchObject({ documentId: largeId, loading: false })
    expect(firstFrame.tables).toBeGreaterThan(0)
    expect(firstFrame.tables).toBeLessThan(8)
    await expect.poll(readingPosition).toMatchObject({ name: position.name })
    await expect.poll(async() => Math.abs(((await readingPosition())?.offset ?? Infinity) - position.offset)).toBeLessThan(35)

  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    rmSync(directory, { recursive: true, force: true })
  }
})
