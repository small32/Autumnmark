import { expect, test } from '@playwright/test'
import { open } from 'node:fs/promises'
import { launchElectron } from './helpers'

const sizes = { start: 4096, small: 6144, large: 256 * 1024 ** 2, giant: 1024 ** 3 }

test('a gigabyte tab restores the same first screen as a small file without waiting for hover', async() => {
  test.skip(!process.env.TEST_GREP?.includes('gigabyte'), 'Opt in to writing 1.25 GiB of Markdown')
  test.setTimeout(180_000)
  const paragraph = '普通段落，内容与其他文档相同。Text with **bold** words and a [link](#section) followed by plain content.\n\n'
  const chunk = Buffer.from(('## Section\n\n' + paragraph.repeat(32)).repeat(256))
  const files: string[] = []
  for (const [name, size] of Object.entries(sizes)) {
    const file = test.info().outputPath(name + '.md')
    const handle = await open(file, 'wx')
    try {
      const heading = Buffer.from('# 测试 ' + name + '\n\n')
      await handle.writeFile(heading)
      let remaining = size - heading.length
      while (remaining >= chunk.length) {
        await handle.writeFile(chunk)
        remaining -= chunk.length
      }
      // 只在段落边界截断，避免切开 UTF-8 字符。
      const tail = Buffer.alloc(remaining, ' ')
      chunk.copy(tail, 0, 0, Math.max(0, chunk.lastIndexOf('\n\n', remaining - 1)))
      await handle.writeFile(tail)
    } finally {
      await handle.close()
    }
    files.push(file)
  }
  const { app, page } = await launchElectron(files, {
    preferences: { language: 'en', autoSave: false, openFilesInNewWindow: false },
    windowLayout: { showTabBar: true }
  })
  try {
    const tabs = page.locator('.tabs-container > li')
    await expect(tabs).toHaveCount(files.length, { timeout: 60_000 })
    const tab = (name: string) => tabs.filter({ hasText: name + '.md' })
    const names = ['small', 'large', 'giant']
    for (const name of [...names, 'start']) {
      await tab(name).click()
      await expect(page.locator('.editor-component h1')).toContainText(name)
    }

    const timings = new Map<string, number[]>()
    for (let visit = 0; visit < 10; visit++) {
      for (const name of names) {
        const frame = await tab(name).evaluate(async(element, name) => {
          if (!(element instanceof HTMLElement)) throw new Error('Expected an HTML tab')
          const start = performance.now()
          element.click()
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          const body = document.querySelector<HTMLElement>('.document-body')
          const title = body?.querySelector('.editor-component h1')
          const visible = title?.textContent?.includes(name) && title.getBoundingClientRect().height > 0
          return {
            ready: !!body && body.dataset.documentId === element.dataset.id && !body.inert &&
              !document.querySelector('.document-loading') && visible,
            elapsed: performance.now() - start
          }
        }, name)
        expect(frame.ready, name).toBe(true)
        const samples = timings.get(name) ?? []
        samples.push(frame.elapsed)
        timings.set(name, samples)
        await tab('start').click()
        await expect(page.locator('.editor-component h1')).toContainText('start')
      }
    }
    for (const [name, samples] of timings) {
      samples.sort((a, b) => a - b)
      console.info(name, { medianMs: (samples[4] + samples[5]) / 2, p90Ms: samples[8] })
    }
  } finally {
    await app.close()
  }
})
