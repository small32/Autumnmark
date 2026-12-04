import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchWithMarkdown, clickMenuById, setSourceMarkdown } from './helpers'

test('Pine Ink is the default light theme and renders its paper and heading colors', async() => {
  const markdown = [
    'Introduction', '# Title', '## Section', '### Subsection', '#### Detail', '##### Note',
    '###### Colophon', '# Another title', 'Setext title\n============'
  ].join('\n\n')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', followSystemTheme: false }
  })
  try {
    const preferences = await page.evaluate(() => window.electron.ipcRenderer.invoke('mt::preferences::get'))
    expect(preferences).toMatchObject({ theme: 'pine-ink', lightModeTheme: 'pine-ink', darkModeTheme: 'violet-diary', localThemes: [] })
    const theme = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('pine-ink')?.label)
    expect(theme).toBe('松风明月')
    const background = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--editorBgColor').trim())
    await expect.poll(background).toBe('#faf7ef')
    const editor = page.locator('.mu-container')
    const titles = editor.locator('h1')
    await expect(titles).toHaveCount(3)
    for (const title of await titles.all()) {
      await expect(title).toHaveCSS('color', 'rgb(255, 245, 220)')
      await expect(title).toHaveCSS('background-image', /radial-gradient/)
      await expect(title).toHaveCSS('border-radius', '13px')
      await expect.poll(() => title.evaluate(el => getComputedStyle(el, '::after').backgroundImage))
        .toMatch(/repeating-radial-gradient/)
    }
    const section = editor.locator('h2')
    await expect(section).toHaveCSS('color', 'rgb(33, 62, 50)')
    await expect(section).toHaveCSS('background-image', /radial-gradient/)
    await expect.poll(() => section.evaluate(el => getComputedStyle(el, '::before').backgroundImage))
      .toMatch(/linear-gradient/)
    const subsection = editor.locator('h3')
    await expect(subsection).toHaveCSS('color', 'rgb(33, 69, 55)')
    await expect.poll(() => subsection.evaluate(el => getComputedStyle(el, '::before').borderTopColor))
      .toBe('rgb(171, 121, 65)')
    await expect(editor.locator('h4')).toHaveCSS('color', 'rgb(38, 76, 61)')
    await expect(editor.locator('h5')).toHaveCSS('color', 'rgb(57, 87, 74)')
    await expect(editor.locator('h6')).toHaveCSS('color', 'rgb(107, 88, 65)')
    await expect(editor.locator('h6')).toHaveCSS('font-weight', '600')
    const openingSettings = app.waitForEvent('window')
    await clickMenuById(app, 'openThemeSettings')
    const settings = await openingSettings
    await expect(settings.locator('.theme-card').first().getByRole('heading', { name: '松风明月', exact: true })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('the split source pane keeps its theme background and syntax colors', async() => {
  const { app, page } = await launchWithMarkdown('# Heading\n\nPlain text\n', {
    preferences: { language: 'en', editorLayout: 'split', theme: 'pine-ink', followSystemTheme: false }
  })
  try {
    const source = page.locator('.split-view .source-code')
    const previewPane = page.locator('.split-preview-pane')
    const text = source.locator('.CodeMirror-line').filter({ hasText: 'Plain text' })
    await expect(source).toHaveCSS('background-color', 'rgb(250, 247, 239)')
    await expect(text).toHaveCSS('color', 'rgb(48, 60, 53)')
    await expect(source.locator('.cm-header')).toHaveCSS('color', 'rgb(37, 93, 79)')
    await expect(source.locator('.CodeMirror-cursor').first()).toHaveCSS('border-left-color', 'rgb(48, 60, 53)')
    await expect(previewPane).toHaveCSS('background-color', 'rgb(250, 247, 239)')

    await clickMenuById(app, 'light')
    await expect(source).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await expect(text).toHaveCSS('color', 'rgb(77, 77, 77)')

    await clickMenuById(app, 'graphite')
    await expect(source).toHaveCSS('background-color', 'rgb(247, 247, 247)')
    await expect(text).toHaveCSS('color', 'rgb(0, 0, 0)')

    await clickMenuById(app, 'violet-diary')
    await expect(source).toHaveCSS('background-color', 'rgb(34, 30, 46)')
    await expect(previewPane).toHaveCSS('background-color', 'rgb(34, 30, 46)')
    await expect(text).toHaveCSS('color', 'rgb(244, 241, 237)')
  } finally {
    await app.close()
  }
})

test('Violet Diary is a built-in dark theme with distinct section and subsection headings', async() => {
  const markdown = '# 山间手记\n\n## 雾起之前\n\n### 溪边小径\n\n归途随记\n----'
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { language: 'en', followSystemTheme: false }
  })
  try {
    const menuLabel = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('violet-diary')?.label)
    expect(menuLabel).toBe('暮紫日记')
    await clickMenuById(app, 'violet-diary')
    await expect(page.locator('body')).toHaveClass(/(^|\s)dark(\s|$)/)
    const editor = page.locator('.mu-container')
    const section = editor.locator('h2.mu-atx-heading')
    await expect(section).toHaveCSS('font-size', '27px')
    await expect(section).toHaveCSS('background-image', /radial-gradient/)
    await expect(editor.locator('h2.mu-setext-heading')).toHaveCSS('font-size', '27px')
    const subsection = editor.locator('h3')
    await expect(subsection).toHaveCSS('font-size', '20px')
    await expect.poll(() => subsection.evaluate(el => getComputedStyle(el, '::before').borderTopColor))
      .toBe('rgb(218, 174, 213)')
    const preferences = await page.evaluate(() => window.electron.ipcRenderer.invoke('mt::preferences::get'))
    expect(preferences).toMatchObject({ theme: 'violet-diary', localThemes: [] })
    const openingSettings = app.waitForEvent('window')
    await clickMenuById(app, 'openThemeSettings')
    const settings = await openingSettings
    await expect(settings.locator('.theme-card.is-active').getByRole('heading', { name: '暮紫日记', exact: true })).toBeVisible()

    await clickMenuById(app, 'rose-pine-moon')
    await expect(section).toHaveCSS('background-image', 'none')
  } finally {
    await app.close()
  }
})

test('Violet Diary retains a saved custom theme with a distinct name in the menu and settings', async() => {
  const local = {
    version: 1 as const,
    id: 'local:rose-pine-moon:12345678-1234-4567-8234-123456789012',
    name: '暮紫日记',
    base: 'rose-pine-moon',
    values: { accent: '#efabc8' },
    css: ':root { --editorColor: #e5dbea; }'
  }
  const { app, page } = await launchWithMarkdown('# Violet Diary', {
    preferences: { language: 'en', theme: local.id, darkModeTheme: local.id, followSystemTheme: false, localThemes: [local] }
  })
  try {
    const menu = await app.evaluate(({ Menu }, localId) => {
      const menu = Menu.getApplicationMenu()
      return {
        builtin: menu?.getMenuItemById('violet-diary')?.label,
        custom: menu?.getMenuItemById(localId)?.label
      }
    }, local.id)
    expect(menu).toEqual({ builtin: '暮紫日记', custom: '暮紫日记 · Custom' })
    const preferences = await page.evaluate(() => window.electron.ipcRenderer.invoke('mt::preferences::get'))
    expect(preferences).toMatchObject({ theme: local.id, darkModeTheme: local.id, localThemes: [local] })

    const openingSettings = app.waitForEvent('window')
    await clickMenuById(app, 'openThemeSettings')
    const settings = await openingSettings
    const cards = settings.locator('.theme-card')
    await expect(cards.getByRole('heading', { name: '暮紫日记', exact: true })).toHaveCount(1)
    await expect(cards.filter({ has: settings.getByRole('heading', { name: '暮紫日记 · Custom', exact: true }) }))
      .toHaveClass(/is-active/)
    await expect(settings.locator('.theme-slot strong')).toHaveText('暮紫日记 · Custom')
  } finally {
    await app.close()
  }
})

test('GitBook Teal styles prose and keeps the table and code typography', async() => {
  const markdown = [
    '# Title', '## Section', 'Some **emphasis**', '> Quote', '- [x] Task',
    '| Column |\n| --- |\n| **Cell** |', '```js\nconst n = 1\n```'
  ].join('\n\n')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { theme: 'light', followSystemTheme: false }
  })
  try {
    const editor = page.locator('.mu-container')
    await expect(editor.locator('h1')).toHaveCSS('text-align', 'center')
    await expect(editor.locator('h2')).toHaveCSS('background-color', 'rgb(17, 151, 125)')
    await expect(editor.locator('.mu-paragraph strong')).toHaveCSS('color', 'rgb(17, 151, 125)')
    await expect(editor.locator('blockquote')).toHaveCSS('background-color', 'rgb(245, 247, 249)')
    await expect(editor.locator('td strong')).toHaveCSS('color', 'rgb(77, 77, 77)')
    await expect(editor.locator('td strong')).toHaveCSS('font-family', /Open Sans/)
    await expect(editor.locator('.mu-code-block')).toHaveCSS('font-family', /DejaVu Sans Mono/)
    await expect.poll(() => editor.locator('.mu-checkbox-checked').evaluate(
      el => getComputedStyle(el, '::before').backgroundColor
    )).toBe('rgb(21, 172, 142)')
    await clickMenuById(app, 'graphite')
    await expect(editor.locator('h1')).not.toHaveCSS('text-align', 'center')
  } finally {
    await app.close()
  }
})

test.describe('Theme switching', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown('# Theme test\n\nHello theme world.\n')
    app = launched.app
    page = launched.page
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('Switch to a dark theme adds body.dark', async() => {
    await clickMenuById(app, 'dracula')
    await expect(page.locator('body')).toHaveClass(/(^|\s)dark(\s|$)/)
  })

  test('Switch to a light theme removes body.dark', async() => {
    await clickMenuById(app, 'light')
    await page.waitForFunction(() => !document.body.classList.contains('dark'), null, {
      timeout: 5000
    })
    expect(await page.evaluate(() => document.body.classList.contains('dark'))).toBe(false)
  })

  test('Switch back to dark theme re-applies body.dark', async() => {
    await clickMenuById(app, 'nord')
    await expect(page.locator('body')).toHaveClass(/(^|\s)dark(\s|$)/)
  })

  // Item 282 — Prism code-block syntax highlighting token colors follow the
  // active theme. The @muyajs/core engine runs prism.highlightElement over the
  // code block content (codeBlockContent/index.ts), emitting standard Prism
  // token classes (span.token.keyword, span.token.number, …). Each theme ships
  // a matching Prism CSS (assets/themes/prismjs/<theme>.theme.css) that colors
  // those tokens. We assert the keyword token color is themed (non-default) and
  // differs between a dark theme (dracula) and the light baseline. Real pixel
  // fidelity stays manual; this just proves the wiring is live and theme-aware.
  test('Prism code-block token color follows the active theme', async() => {
    await setSourceMarkdown(page, app, '```js\nconst answer = 42\n```\n')

    // The language grammar loads asynchronously, so the token spans only
    // appear once prism.highlightElement has run. Poll until a keyword token
    // (rendered for `const`) shows up inside the editor's code block.
    await page.waitForFunction(
      () => !!document.querySelector('.editor-component span.token.keyword'),
      null,
      { timeout: 15000 }
    )

    const readKeywordColor = async(): Promise<string> => {
      return await page.evaluate(() => {
        const el = document.querySelector(
          '.editor-component span.token.keyword'
        ) as HTMLElement | null
        return el ? getComputedStyle(el).color : ''
      })
    }

    await clickMenuById(app, 'dracula')
    await expect(page.locator('body')).toHaveClass(/(^|\s)dark(\s|$)/)
    let darkColor = ''
    await expect
      .poll(
        async() => {
          darkColor = await readKeywordColor()
          return darkColor
        },
        { timeout: 10000 }
      )
      .not.toBe('rgb(0, 0, 0)')
    expect(darkColor).not.toBe('')

    await clickMenuById(app, 'light')
    await page.waitForFunction(() => !document.body.classList.contains('dark'), null, {
      timeout: 5000
    })
    let lightColor = ''
    await expect
      .poll(
        async() => {
          lightColor = await readKeywordColor()
          return lightColor
        },
        { timeout: 10000 }
      )
      .not.toBe('rgb(0, 0, 0)')
    expect(lightColor).not.toBe('')

    expect(lightColor).not.toBe(darkColor)
  })
})
