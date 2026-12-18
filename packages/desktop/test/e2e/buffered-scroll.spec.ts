import { expect, test } from '@playwright/test'
import type { Locator } from 'playwright'
import { launchWithMarkdown } from './helpers'

const preferences = { language: 'en', editorLayout: 'wysiwyg', autoSave: false, autoGuessEncoding: false }

async function monitorScroll(editor: Locator, selector: string) {
  return editor.evaluateHandle((element, selector) => {
    const source = selector === '.cm-line'
    const root = element.querySelector(source ? '.cm-content' : '.mu-container')
    const first = root?.querySelector(selector)
    const second = source ? first?.nextElementSibling?.nextElementSibling : first?.nextElementSibling
    if (!root || !first || !second) throw new Error('Expected consecutive numbered rows')
    const origin = first.getBoundingClientRect().top
    const pitch = second.getBoundingClientRect().top - origin
    const view = element.getBoundingClientRect()
    const intervals: number[] = []
    let wheelPixels = 0
    let distance = 0
    let blankFrames = 0
    let previous = performance.now()
    let frame = 0
    const wheel = (event: Event) => {
      if (event instanceof WheelEvent) wheelPixels += event.deltaY
    }
    element.addEventListener('wheel', wheel, { passive: true })
    const sample = () => {
      const now = performance.now()
      intervals.push(now - previous)
      previous = now
      const row = source ? Array.from(root.querySelectorAll(selector)).find(line => {
        const rect = line.getBoundingClientRect()
        return rect.top < view.bottom && rect.bottom > view.top && line.textContent?.includes('Row ')
      }) : root.querySelector(selector)
      const match = /Row (\d+)/.exec(row?.textContent ?? '')
      const last = root.lastElementChild
      if (!row || !match || !last || row.getBoundingClientRect().top > view.top + view.height / 3 ||
          !source && last.getBoundingClientRect().bottom < view.bottom - view.height / 3) {
        blankFrames++
      } else {
        // scrollTop is local to each slice. The numbered rows recover the displacement across swaps.
        distance = Number(match[1]) * pitch + origin - row.getBoundingClientRect().top
      }
      frame = requestAnimationFrame(sample)
    }
    sample()
    return () => {
      cancelAnimationFrame(frame)
      element.removeEventListener('wheel', wheel)
      intervals.sort((a, b) => a - b)
      return {
        wheelPixels, distance, blankFrames, frames: intervals.length,
        p95: Math.round(intervals[Math.floor(intervals.length * 0.95)]), longest: Math.round(intervals.at(-1) ?? 0)
      }
    }
  }, selector)
}

test('outer wheel scrolls past a collapsed code fence in a buffered document', async() => {
  const lines = Array.from({ length: 2400 }, (_, i) => `DEMO_CONFIG_ITEM_${String(i + 1).padStart(4, '0')} = value_${i + 1}`)
  const markdown = '# Before code\n\n```text\n' + lines.join('\n') + '\n```\n\n# After code\n\n' +
    'Paragraph after the compact code block.\n\n'.repeat(10)
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: { ...preferences, compactMode: true, compactCodeMaxLines: 12 }
  })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    await expect(editor.locator('.mu-code.mu-compact-limited:not(.mu-compact-expanded)')).toBeVisible()
    const after = editor.locator('h1').filter({ hasText: 'After code' })
    await expect(after).toHaveCount(0)
    await editor.hover({ position: { x: 24, y: 120 } })
    await page.mouse.wheel(0, 240)
    await expect(after).toBeInViewport()
    // The remaining paragraphs fit in one viewport, so further wheels must not reopen the fence.
    for (let i = 1; i < 8; i++) {
      await page.mouse.wheel(0, 240)
      await page.waitForTimeout(300)
      await expect(after).toBeInViewport()
    }
  } finally {
    await app.close()
  }
})

for (const pane of ['source', 'preview']) {
  test(`the split ${pane} keeps visible text and tracks fast wheel input during document swaps`, async() => {
    const markdown = Array.from({ length: 5400 }, (_, i) => 'Row ' + i + ' simple text.\n\n').join('')
    const { app, page } = await launchWithMarkdown(markdown, { preferences: { ...preferences, editorLayout: 'split' } })
    try {
      const source = page.locator('.source-code .cm-scroller')
      const preview = page.locator('.split-preview')
      await expect(preview.locator('p').first()).toContainText('Row 0 ')
      await expect(source.locator('.cm-line').first()).toContainText('Row 0 ')
      const editor = pane === 'source' ? source : preview
      await editor.hover()
      const step = await editor.evaluate(el => Math.round(el.clientHeight * 0.8))
      const sourceMonitor = await monitorScroll(source, '.cm-line')
      const previewMonitor = await monitorScroll(preview, 'p')
      for (let i = 0; i < 48; i++) await page.mouse.wheel(0, step)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const sourceStats = await sourceMonitor.evaluate(stop => stop())
      const previewStats = await previewMonitor.evaluate(stop => stop())
      const leader = pane === 'source' ? sourceStats : previewStats
      console.info(pane, { sourceStats, previewStats })
      expect(sourceStats.blankFrames).toBe(0)
      expect(previewStats.blankFrames).toBe(0)
      expect(leader.longest).toBeLessThan(500)
      expect(leader.wheelPixels).toBeGreaterThan(45 * step)
      expect(Math.abs(leader.distance - leader.wheelPixels)).toBeLessThan(step)
    } finally {
      await app.close()
    }
  })
}

for (const kind of ['paragraph', 'list', 'table'] as const) {
  test(`fast wheel bursts and reversals preserve distance across buffered ${kind} slices`, async() => {
    const rows = Array.from({ length: 4800 }, (_, i) => {
      const label = 'Row ' + i + ' 这是一段用于跨页滚动测试的文字'
      if (kind === 'table') return '| ' + label + ' | value |\n'
      if (kind === 'list') return '- ' + label + '\n'
      return label + '\n\n'
    })
    const markdown = (kind === 'table' ? '| Name | Data |\n| --- | --- |\n' : '') + rows.join('')
    const { app, page } = await launchWithMarkdown(markdown, { preferences })
    try {
      const editor = page.locator('.editor-component[data-virtual-document]')
      const selector = kind === 'table' ? 'table tr:nth-child(2)' : kind === 'list' ? 'li' : 'p'
      await expect(editor.locator(selector).first()).toContainText('Row 0 ')
      await editor.hover()
      const step = await editor.evaluate(el => Math.round(el.clientHeight * 1.08))
      const monitor = await monitorScroll(editor, selector)
      for (const count of [72, -16, 12]) {
        for (let i = 0; i < Math.abs(count); i++) await page.mouse.wheel(0, Math.sign(count) * step)
      }
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const stats = await monitor.evaluate(stop => stop())
      console.info(kind, stats)
      expect(stats.blankFrames).toBe(0)
      expect(stats.longest).toBeLessThan(500)
      expect(stats.wheelPixels).toBeGreaterThan(60 * step)
      expect(Math.abs(stats.wheelPixels - stats.distance)).toBeLessThan(step * 0.45)
    } finally {
      await app.close()
    }
  })
}

test('a slow adjacent page read stays in flight while local slices keep moving', async() => {
  const markdown = Array.from({ length: 7200 }, (_, i) => 'Row ' + i + ' with a short paragraph of text.\n\n').join('')
  const { app, page } = await launchWithMarkdown(markdown, { preferences })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    await expect(editor.locator('p').first()).toContainText('Row 0 ')
    await app.evaluate(({ ipcMain }) => {
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, (...args: unknown[]) => Promise<unknown>>
      const channel = 'mt::large-file::window'
      const read = handlers.get(channel)
      if (!read) throw new Error('Missing disk window reader')
      const gate = new Promise<void>(resolve => Reflect.set(globalThis, 'resumeRead', resolve))
      Reflect.set(globalThis, 'adjacentReads', 0)
      handlers.set(channel, async(...args) => {
        if (args[2] === 1) {
          Reflect.set(globalThis, 'adjacentReads', Reflect.get(globalThis, 'adjacentReads') + 1)
          await gate
        }
        return read(...args)
      })
    })
    const reads = () => app.evaluate(() => Reflect.get(globalThis, 'adjacentReads'))
    await editor.hover()
    await page.mouse.wheel(0, 180)
    await expect.poll(reads).toBe(1)
    const monitor = await monitorScroll(editor, 'p')
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 520)
    await expect.poll(() => editor.locator('p').first().textContent()).toMatch(/Row [1-9]\d{2,} /)
    const stats = await monitor.evaluate(stop => stop())
    expect(stats.blankFrames).toBe(0)
    expect(stats.distance).toBeGreaterThan(14000)
    expect(await reads()).toBe(1)
    await app.evaluate(() => Reflect.get(globalThis, 'resumeRead')())
  } finally {
    await app.close()
  }
})

test('hidden destinations cannot strand the wheel in a short rendered fragment of a long paragraph', async() => {
  const markdown = Array.from({ length: 4800 }, (_, i) =>
    '**tag' + i + '** [ref' + i + '](https://example.org/guide/chapter/reading/material/section/' + i + ')'
  ).join(' ')
  const { app, page } = await launchWithMarkdown(markdown, { preferences })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    const tags = editor.locator('strong')
    await expect(tags.first()).toHaveText('tag0')
    const index = () => tags.first().evaluate(el => Number(el.textContent?.match(/\d+/)?.[0]))
    await editor.hover()
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 480)
    await expect.poll(index).toBeGreaterThan(100)
    const after = await index()
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -480)
    await expect.poll(index).toBeLessThan(after)
    const link = editor.locator('.mu-link').first()
    await expect(link).toHaveText(/ref\d+/)
    await expect(link).toHaveAttribute('data-raw', /^\[ref(\d+)\]\(https:\/\/example\.org\/guide\/chapter\/reading\/material\/section\/\1\)$/)
  } finally {
    await app.close()
  }
})

test('overscrolling the last buffered slice keeps its final line visible', async() => {
  const markdown = 'An ordinary paragraph with several words.\n\n'.repeat(1150) + '# Final line\n'
  const { app, page } = await launchWithMarkdown(markdown, { preferences })
  try {
    const editor = page.locator('.editor-component[data-virtual-document]')
    await page.locator('.large-file-scrollbar').evaluate(bar => { bar.scrollTop = bar.scrollHeight })
    const last = editor.getByRole('heading', { name: 'Final line' })
    await expect(last).toBeInViewport()
    await editor.hover()
    await page.mouse.wheel(0, 2400)
    await editor.evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect(last).toBeInViewport()
  } finally {
    await app.close()
  }
})
