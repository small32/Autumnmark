import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { expectNoRendererErrors, launchWithMarkdown, sendIpcToRenderer, type LaunchWithMarkdownResult } from './helpers'

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const basePreferences = {
  language: 'en',
  editorLayout: 'wysiwyg' as const,
  autoSave: false,
  autoGuessEncoding: false,
  compactMode: true,
  compactCodeMaxLines: 12
}

async function installClipboardSpy(app: LaunchWithMarkdownResult['app']) {
  await app.evaluate(({ clipboard }) => {
    Reflect.set(globalThis, 'issue78ClipboardWrites', [] as string[])
    clipboard.writeText = async(text: string) => {
      const list = Reflect.get(globalThis, 'issue78ClipboardWrites') as string[]
      list.push(text)
    }
  })
}

async function readClipboardWrites(app: LaunchWithMarkdownResult['app']): Promise<string[]> {
  return app.evaluate(() => [...(Reflect.get(globalThis, 'issue78ClipboardWrites') as string[])])
}

async function clearClipboardWrites(app: LaunchWithMarkdownResult['app']) {
  await app.evaluate(() => { Reflect.set(globalThis, 'issue78ClipboardWrites', [] as string[]) })
}

// 切换到源码模式会重建视口，无法验证连续输入后的原始光标状态。
async function readActiveMarkdown(page: LaunchWithMarkdownResult['page']): Promise<string> {
  return page.evaluate(() => {
    const root = document.querySelector('#app') as HTMLElement & {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, {
        currentFile: { markdown: string }
        flushActiveEditor(): void
      }> } } } }
    }
    const store = root.__vue_app__.config.globalProperties.$pinia._s.get('editor')
    if (!store) throw new Error('Expected active editor store')
    store.flushActiveEditor()
    return store.currentFile.markdown
  })
}

async function saveAndReadFile(
  app: LaunchWithMarkdownResult['app'], filePath: string, expected: string
): Promise<void> {
  await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
  await expect.poll(() => readFile(filePath, 'utf8'), { timeout: 10000 }).toBe(expected)
}

test('copy button copies complete SQL across collapsed, expanded, edited and adjacent clipped blocks', async() => {
  const sqlLines = Array.from({ length: 3000 }, (_, i) => `SELECT ${i + 1};`)
  const fullSql = sqlLines.join('\n')
  const shortSql = 'SELECT 9999;'
  const markdown = [
    '# Before',
    '',
    '~~~sql',
    shortSql,
    '~~~',
    '',
    '~~~sql',
    fullSql,
    '~~~',
    '',
    '# After',
    ''
  ].join('\n')

  const { app, page } = await launchWithMarkdown(markdown, { preferences: basePreferences })
  try {
    await installClipboardSpy(app)
    const editor = page.locator('.editor-component[data-virtual-document]')
    const blocks = editor.locator('.mu-code-block')
    await expect(blocks).toHaveCount(2)

    const shortBlock = blocks.nth(0)
    const longBlock = blocks.nth(1)
    const mountedLength = await longBlock.locator('.mu-codeblock-content').evaluate(el => (el.textContent ?? '').length)
    expect(mountedLength).toBeLessThan(fullSql.length / 2)

    await shortBlock.locator('.mu-code-copy').click()
    await expect.poll(() => readClipboardWrites(app)).toEqual([shortSql])

    await clearClipboardWrites(app)
    await longBlock.locator('.mu-code-copy').click()
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1)).toBe(fullSql)

    await clearClipboardWrites(app)
    await longBlock.locator('.mu-compact-toggle').click()
    await expect(longBlock.locator('.mu-code')).toHaveClass(/mu-compact-expanded/)
    await longBlock.locator('.mu-code-copy').click()
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1)).toBe(fullSql)

    await clearClipboardWrites(app)
    const content = longBlock.locator('.mu-codeblock-content')
    await content.click({ position: { x: 4, y: 6 } })
    await page.keyboard.press('Home')
    await page.keyboard.type('-- edited')
    await page.keyboard.press('Enter')
    await longBlock.locator('.mu-code-copy').click()
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1)).toBe(`-- edited\n${fullSql}`)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('copy button copies complete multi-page blockquoted indented SQL and works in split preview', async() => {
  // 内部三反引号不是四反引号围栏的结束标记。
  const rows = Array.from({ length: 4200 }, (_, i) =>
    i === 10
      ? '``` -- literal inner backticks'
      : `SELECT ${i + 1}, '${'x'.repeat(42)}' AS payload_${i + 1};`
  )
  const expectedSql = rows.join('\n')
  const quotedFence = ['>   ````sql', ...rows.map(row => `>   ${row}`), '>   ````'].join('\n')
  const markdown = `# Start\n\n${quotedFence}\n\n# End\n`

  const { app, page } = await launchWithMarkdown(markdown, { preferences: basePreferences })
  try {
    await installClipboardSpy(app)
    const editor = page.locator('.editor-component[data-virtual-document]')
    const block = editor.locator('.mu-code-block').first()
    await expect(block).toBeVisible()
    const mountedLength = await block.locator('.mu-codeblock-content').evaluate(el => (el.textContent ?? '').length)
    expect(mountedLength).toBeLessThan(expectedSql.length / 10)

    await block.locator('.mu-code-copy').click()
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1), { timeout: 10000 }).toBe(expectedSql)
  } finally {
    await app.close()
  }

  const splitRows = Array.from({ length: 3000 }, (_, i) => `SELECT ${i + 1};`)
  const splitSql = splitRows.join('\n')
  const splitMarkdown = `# Before\n\n~~~sql\n${splitSql}\n~~~\n\n# After\n`
  const split = await launchWithMarkdown(splitMarkdown, {
    preferences: { ...basePreferences, editorLayout: 'split' }
  })
  try {
    await installClipboardSpy(split.app)
    const preview = split.page.locator('.split-preview')
    const previewBlock = preview.locator('.mu-code-block').first()
    await expect(previewBlock).toBeVisible()
    const mountedLength = await previewBlock.locator('.mu-codeblock-content').evaluate(el => (el.textContent ?? '').length)
    expect(mountedLength).toBeLessThan(splitSql.length / 2)

    await previewBlock.locator('.mu-code-copy').click()
    await expect.poll(async() => (await readClipboardWrites(split.app)).at(-1), { timeout: 10000 }).toBe(splitSql)
    await expectNoRendererErrors(split.app)
  } finally {
    await split.app.close()
  }
})

test('progressive Ctrl+A selects complete clipped SQL, escalates to whole document on 2nd press, and preserves fences on edit', async() => {
  const sqlLines = Array.from({ length: 3000 }, (_, i) => `SELECT ${i + 1};`)
  const fullSql = sqlLines.join('\n')
  const markdown = `# Before\n\n~~~sql\n${fullSql}\n~~~\n\n# After\n`

  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    await installClipboardSpy(app)
    const editor = page.locator('.editor-component[data-virtual-document]')
    const content = editor.locator('.mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })

    await page.keyboard.press(`${modifier}+a`)
    await page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1), { timeout: 10000 }).toBe(fullSql)

    await clearClipboardWrites(app)
    await page.keyboard.press(`${modifier}+a`)
    await page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1), { timeout: 10000 }).toBe(markdown)

    await page.keyboard.press('Escape')
    await content.click({ position: { x: 8, y: 8 } })
    await page.keyboard.press(`${modifier}+a`)
    await page.keyboard.insertText("SELECT 'replaced';")
    // 内容缩短到一屏后，编辑器会移除 data-virtual-document。
    const liveEditor = page.locator('.editor-component')
    await expect(liveEditor.locator('.mu-code-block .mu-codeblock-content').first()).toHaveText("SELECT 'replaced';")
    await expect(liveEditor.getByRole('heading', { name: 'Before' })).toBeVisible()
    await expect(liveEditor.getByRole('heading', { name: 'After' })).toBeVisible()
  } finally {
    await app.close()
  }

  const multiRows = Array.from({ length: 4200 }, (_, i) => `SELECT ${i + 1}, '${'y'.repeat(42)}' AS col_${i + 1};`)
  const multiExpected = multiRows.join('\n')
  const multiDoc = `# Top\n\n>   ~~~~sql\n${multiRows.map(row => `>   ${row}`).join('\n')}\n>   ~~~~\n\n# Bottom\n`
  const multiProg = await launchWithMarkdown(multiDoc, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    await installClipboardSpy(multiProg.app)
    const editor = multiProg.page.locator('.editor-component')
    const content = editor.locator('.mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await multiProg.page.keyboard.press(`${modifier}+a`)
    await multiProg.page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(multiProg.app)).at(-1), { timeout: 10000 }).toBe(multiExpected)

    await multiProg.page.keyboard.press('Backspace')
    await expect(editor.locator('blockquote .mu-code-block .mu-codeblock-content').first()).toHaveText('')
    await expect(editor.getByRole('heading', { name: 'Top' })).toBeVisible()
    // 保存前中间的空页尚未合并，末尾标题仍在最后一页。
    await multiProg.page.keyboard.press(`${modifier}+End`)
    await expect(editor.getByRole('heading', { name: 'Bottom' })).toBeVisible()
    await clearClipboardWrites(multiProg.app)
    await editor.getByRole('heading', { name: 'Bottom' }).click()
    await multiProg.page.keyboard.press(`${modifier}+a`)
    await multiProg.page.keyboard.press(`${modifier}+a`)
    await multiProg.page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(multiProg.app)).at(-1), { timeout: 10000 })
      .toBe('# Top\n\n>   ~~~~sql\n> \n>   ~~~~\n\n# Bottom\n')
  } finally {
    await multiProg.app.close()
  }

  const docMode = await launchWithMarkdown(markdown, {
    preferences: { ...basePreferences, selectAllBehavior: 'document' }
  })
  try {
    await installClipboardSpy(docMode.app)
    const content = docMode.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await docMode.page.keyboard.press(`${modifier}+a`)
    await docMode.page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(docMode.app)).at(-1), { timeout: 10000 }).toBe(markdown)
  } finally {
    await docMode.app.close()
  }
})

test('collapsed clipped SQL scrolls cleanly past neighbors, crosses multi-page fences directly, and preserves expand->middle->collapse flow', async() => {
  const beforeParas = Array.from({ length: 19 }, (_, i) => `Before paragraph ${i + 1}.`).join('\n\n')
  const afterParas = Array.from({ length: 19 }, (_, i) => `After paragraph ${i + 1}.`).join('\n\n')
  const sql3000 = Array.from({ length: 3000 }, (_, i) => `SELECT ${i + 1};`).join('\n')
  const docWithNeighbors = `# Before\n\n${beforeParas}\n\n~~~sql\n${sql3000}\n~~~\n\n# After\n\n${afterParas}\n`

  const caseA = await launchWithMarkdown(docWithNeighbors, { preferences: basePreferences })
  try {
    const editor = caseA.page.locator('.editor-component[data-virtual-document]')
    const afterHeading = editor.getByRole('heading', { name: 'After' })
    const beforeHeading = editor.getByRole('heading', { name: 'Before' })
    const codeViewport = editor.locator('.mu-code.mu-compact-limited').first()
    await expect(beforeHeading).toBeVisible()

    await editor.hover({ position: { x: 24, y: 230 } })
    await expect.poll(async() => {
      if (await afterHeading.isVisible()) return true
      await caseA.page.mouse.wheel(0, 420)
      return false
    }, { intervals: [80], timeout: 10000 }).toBe(true)

    // 外侧小幅回滚不应停在只有折叠代码中段、前后标题均不可达的切片。
    await caseA.page.mouse.wheel(0, -126)
    await caseA.page.waitForTimeout(200)
    const hasEitherNeighbor = (await afterHeading.count()) > 0 || (await beforeHeading.count()) > 0
    expect(hasEitherNeighbor).toBe(true)

    await expect.poll(async() => {
      if (await beforeHeading.isVisible()) return true
      await caseA.page.mouse.wheel(0, -420)
      return false
    }, { intervals: [80], timeout: 10000 }).toBe(true)

    await codeViewport.scrollIntoViewIfNeeded()
    await expect(codeViewport).toBeVisible()
    const outerBefore = await editor.evaluate(el => el.scrollTop)
    await codeViewport.hover()
    await caseA.page.mouse.wheel(0, 120)
    await expect.poll(() => codeViewport.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect(await editor.evaluate(el => el.scrollTop)).toBe(outerBefore)
  } finally {
    await caseA.app.close()
  }

  const simple3000 = `# Before\n\n~~~sql\n${sql3000}\n~~~\n\n# After\n`
  const caseB = await launchWithMarkdown(simple3000, { preferences: basePreferences })
  try {
    const editor = caseB.page.locator('.editor-component[data-virtual-document]')
    const block = editor.locator('.mu-code-block').first()
    const code = block.locator('.mu-code')
    const toggle = block.locator('.mu-compact-toggle')
    const beforeHeading = editor.getByRole('heading', { name: 'Before' })
    const afterHeading = editor.getByRole('heading', { name: 'After' })
    await expect(beforeHeading).toBeVisible()

    await toggle.click()
    await expect(code).toHaveClass(/mu-compact-expanded/)
    await editor.hover({ position: { x: 24, y: 230 } })
    await caseB.page.mouse.wheel(0, 530)
    await caseB.page.waitForTimeout(150)
    await caseB.page.mouse.wheel(0, 530)
    await caseB.page.waitForTimeout(200)
    await expect(code).toHaveClass(/mu-compact-expanded/)

    await toggle.click()
    await expect(code).not.toHaveClass(/mu-compact-expanded/)
    await editor.hover({ position: { x: 24, y: 120 } })
    await caseB.page.mouse.wheel(0, 240)
    await expect(afterHeading).toBeVisible({ timeout: 5000 })

    await caseB.page.mouse.wheel(0, -240)
    await expect(beforeHeading).toBeVisible({ timeout: 5000 })
  } finally {
    await caseB.app.close()
  }

  const sql31000 = Array.from({ length: 31000 }, (_, i) => `SELECT ${i + 1};`).join('\n')
  const multiPageDoc = `# Before\n\n~~~sql\n${sql31000}\n~~~\n\n# After\n`
  const caseC = await launchWithMarkdown(multiPageDoc, { preferences: basePreferences })
  try {
    const editor = caseC.page.locator('.editor-component[data-virtual-document]')
    const beforeHeading = editor.getByRole('heading', { name: 'Before' })
    const afterHeading = editor.getByRole('heading', { name: 'After' })
    await expect(beforeHeading).toBeVisible()

    await editor.hover({ position: { x: 24, y: 230 } })
    await caseC.page.mouse.wheel(0, 230)
    await expect(afterHeading).toBeVisible({ timeout: 8000 })

    await caseC.page.mouse.wheel(0, -230)
    await expect(beforeHeading).toBeVisible({ timeout: 8000 })
  } finally {
    await caseC.app.close()
  }
})

test('progressive Ctrl+A keeps caret inside code block on continuous/fast typing, delete-then-type, and multi-page edits', async() => {
  const sqlLines = Array.from({ length: 3000 }, (_, i) => `SELECT ${i + 1};`)
  const fullSql = sqlLines.join('\n')
  const markdown = `# Before\n\n~~~sql\n${fullSql}\n~~~\n\n# After\n`

  const slow = await launchWithMarkdown(markdown, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    const content = slow.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await slow.page.keyboard.press(`${modifier}+a`)
    await slow.page.keyboard.type('SELECT 654;', { delay: 100 })
    const expected = '# Before\n\n~~~sql\nSELECT 654;\n~~~\n\n# After\n'
    await expect.poll(() => readActiveMarkdown(slow.page), { timeout: 5000 }).toBe(expected)
    await saveAndReadFile(slow.app, slow.filePath, expected)
  } finally {
    await slow.app.close()
  }

  const fast = await launchWithMarkdown(markdown, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    const content = fast.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await fast.page.keyboard.press(`${modifier}+a`)
    await fast.page.keyboard.type('SELECT 987;')
    await expect.poll(() => readActiveMarkdown(fast.page), { timeout: 5000 })
      .toBe('# Before\n\n~~~sql\nSELECT 987;\n~~~\n\n# After\n')
  } finally {
    await fast.app.close()
  }

  const delThenType = await launchWithMarkdown(markdown, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    const content = delThenType.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await delThenType.page.keyboard.press(`${modifier}+a`)
    await delThenType.page.keyboard.press('Backspace')
    await delThenType.page.keyboard.type('SELECT 42;', { delay: 40 })
    await expect.poll(() => readActiveMarkdown(delThenType.page), { timeout: 5000 })
      .toBe('# Before\n\n~~~sql\nSELECT 42;\n~~~\n\n# After\n')
  } finally {
    await delThenType.app.close()
  }

  const multiRows = Array.from({ length: 4200 }, (_, i) => `SELECT ${i + 1}, '${'z'.repeat(42)}' AS col_${i + 1};`)
  const multiDoc = `# Top\n\n>   ~~~~sql\n${multiRows.map(row => `>   ${row}`).join('\n')}\n>   ~~~~\n\n# Bottom\n`
  const multiFast = await launchWithMarkdown(multiDoc, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    const content = multiFast.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await multiFast.page.keyboard.press(`${modifier}+a`)
    await multiFast.page.keyboard.type('SELECT 77;')
    await expect(multiFast.page.locator('.editor-component .mu-code-block .mu-codeblock-content').first())
      .toContainText('SELECT 77;', { timeout: 10000 })
    await saveAndReadFile(multiFast.app, multiFast.filePath, '# Top\n\n>   ~~~~sql\n>   SELECT 77;\n>   ~~~~\n\n# Bottom\n')
  } finally {
    await multiFast.app.close()
  }
})

test('pasting into a clipped quote preserves indentation, literal fences and following prose', async() => {
  const original = '>~~~md\n' + '>old line\n'.repeat(4000) + '>~~~\n\n# After\n'
  const { app, page, filePath } = await launchWithMarkdown(original, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    await installClipboardSpy(app)
    const block = page.locator('.editor-component[data-virtual-document] .mu-code-block').first()
    const content = block.locator('.mu-codeblock-content')
    await content.click({ position: { x: 8, y: 8 } })
    await page.keyboard.press(`${modifier}+a`)
    const pasted = 'if x:\n    pass\n~~~\nend'
    await content.evaluate((el, text) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, pasted)
    await expect.poll(() => readActiveMarkdown(page)).toMatch(/^>~~~~md\n[\s\S]*\n>~~~~\n\n# After\n$/)
    const restored = page.locator('.editor-component .mu-code-block')
    await expect(restored.locator('.mu-codeblock-content')).toHaveJSProperty('textContent', pasted)
    await restored.locator('.mu-code-copy').click({ timeout: 5000 })
    await expect.poll(async() => (await readClipboardWrites(app)).at(-1)).toBe(pasted)
    await saveAndReadFile(app, filePath, await readActiveMarkdown(page))
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('long closing fences, IME composition in quoted fences, and Shift+Home/End range extension work accurately', async() => {
  const sqlLines = Array.from({ length: 3000 }, (_, i) => `SELECT ${i + 1};`)
  const fullSql = sqlLines.join('\n')

  // 结束标记后的空格跨过 4096 字符的读取边界。
  const longCloser = `~~~${' '.repeat(4110)}`
  const longCloserDoc = `# Before\n\n~~~sql\n${fullSql}\n${longCloser}\n\n# After\n`
  const longCase = await launchWithMarkdown(longCloserDoc, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    await installClipboardSpy(longCase.app)
    const editor = longCase.page.locator('.editor-component[data-virtual-document]')
    const block = editor.locator('.mu-code-block').first()
    const content = block.locator('.mu-codeblock-content')
    await expect(content).toBeVisible()

    await block.locator('.mu-code-copy').click()
    await expect.poll(async() => (await readClipboardWrites(longCase.app)).at(-1), { timeout: 10000 }).toBe(fullSql)

    await clearClipboardWrites(longCase.app)
    await content.click({ position: { x: 8, y: 8 } })
    await longCase.page.keyboard.press(`${modifier}+a`)
    await longCase.page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(longCase.app)).at(-1), { timeout: 10000 }).toBe(fullSql)

    await longCase.page.keyboard.type('SELECT 1;')
    await expect.poll(() => readActiveMarkdown(longCase.page), { timeout: 5000 })
      .toBe(`# Before\n\n~~~sql\nSELECT 1;\n${longCloser}\n\n# After\n`)
  } finally {
    await longCase.app.close()
  }

  const quotedDoc = `# Before\n\n>   ~~~sql\n${sqlLines.map(line => `>   ${line}`).join('\n')}\n>   ~~~\n\n# After\n`
  const imeCase = await launchWithMarkdown(quotedDoc, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    const content = imeCase.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })
    await imeCase.page.keyboard.press(`${modifier}+a`)
    const cdp = await imeCase.page.context().newCDPSession(imeCase.page)
    await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
    await cdp.send('Input.insertText', { text: '中文' })
    await expect.poll(() => readActiveMarkdown(imeCase.page), { timeout: 5000 })
      .toBe('# Before\n\n>   ~~~sql\n>   中文\n>   ~~~\n\n# After\n')
    await expect(imeCase.page.locator('.editor-component .mu-codeblock-content').first()).toContainText('中文')
    await imeCase.page.keyboard.type('!')
    const expectedIme = '# Before\n\n>   ~~~sql\n>   中文!\n>   ~~~\n\n# After\n'
    await expect.poll(() => readActiveMarkdown(imeCase.page), { timeout: 5000 }).toBe(expectedIme)
    await saveAndReadFile(imeCase.app, imeCase.filePath, expectedIme)
    await expectNoRendererErrors(imeCase.app)
  } finally {
    await imeCase.app.close()
  }

  const plainDoc = `# Before\n\n~~~sql\n${fullSql}\n~~~\n\n# After\n`
  const extendCase = await launchWithMarkdown(plainDoc, {
    preferences: { ...basePreferences, selectAllBehavior: 'progressive' }
  })
  try {
    await installClipboardSpy(extendCase.app)
    const content = extendCase.page.locator('.editor-component[data-virtual-document] .mu-code-block .mu-codeblock-content').first()
    await expect(content).toBeVisible()
    await content.click({ position: { x: 8, y: 8 } })

    await extendCase.page.keyboard.press(`${modifier}+a`)
    await extendCase.page.keyboard.press(`${modifier}+Shift+End`)
    await extendCase.page.waitForTimeout(450)
    await extendCase.page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(extendCase.app)).at(-1), { timeout: 10000 })
      .toBe(`${fullSql}\n~~~\n\n# After\n`)

    await clearClipboardWrites(extendCase.app)
    await extendCase.page.keyboard.press(`${modifier}+Shift+Home`)
    await extendCase.page.waitForTimeout(450)
    await extendCase.page.keyboard.press(`${modifier}+c`)
    await expect.poll(async() => (await readClipboardWrites(extendCase.app)).at(-1), { timeout: 10000 })
      .toBe('# Before\n\n~~~sql\n')
  } finally {
    await extendCase.app.close()
  }
})
