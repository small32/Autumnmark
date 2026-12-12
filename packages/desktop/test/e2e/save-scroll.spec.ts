import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { launchWithMarkdown } from './helpers'

test('saving at the bottom keeps the editor layout stable while input is locked', async() => {
  const markdown = 'Earlier paragraph.\n\n'.repeat(4000) + '# Example\n\nA paragraph above the sample.\n\n' +
    '~~~js\nconst value = 42\n~~~\n\n~~~text\nSample text\n~~~\n\n' +
    'A paragraph below the samples.\n\n'.repeat(8) + 'End of document.\n'
  const { app, page, filePath } = await launchWithMarkdown(markdown, {
    preferences: { autoSave: false, language: 'en' }
  })

  try {
    await page.setViewportSize({ width: 1200, height: 570 })
    const editor = page.locator('.editor-component')
    const scrollbar = page.locator('.large-file-scrollbar')
    await scrollbar.evaluate(bar => { bar.scrollTop = bar.scrollHeight })
    const tail = editor.getByText(/^End of document\./)
    await expect(editor.locator('.mu-code-block')).toHaveCount(2)
    await expect(editor.getByText('End of document.', { exact: true })).toBeAttached()
    for (const edit of [false, true]) {
      await editor.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
      await expect(tail).toBeInViewport()
      if (edit) {
        await page.keyboard.insertText(' Saved.')
        await expect(editor.getByText('End of document. Saved.', { exact: true })).toBeVisible()
      }

      await scrollbar.evaluate(bar => { bar.scrollTop = bar.scrollHeight })
      await expect(tail).toBeInViewport()
      await expect.poll(() => scrollbar.evaluate(bar =>
        Math.abs(bar.scrollHeight - bar.clientHeight - bar.scrollTop)
      )).toBeLessThan(1)
      const probe = await editor.evaluateHandle(element => {
        const capture = () => ({
          top: element.scrollTop,
          limit: element.scrollHeight - element.clientHeight,
          editable: element.getAttribute('contenteditable'),
          reading: element.classList.contains('mu-read-only')
        })
        const baseline = capture()
        const frames: ReturnType<typeof capture>[] = []
        const observer = new MutationObserver(() => { frames.push(capture()) })
        observer.observe(element, { attributeFilter: ['contenteditable'] })
        return { baseline, frames, observer }
      })

      try {
        await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0]
          const modifiers = process.platform === 'darwin' ? ['meta' as const] : ['control' as const]
          window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'S', modifiers })
          window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'S', modifiers })
        })
        await expect.poll(() => probe.evaluate(({ frames }) => frames.some(frame => frame.editable === 'false'))).toBe(true)
        await expect(editor).toHaveAttribute('contenteditable', 'true')
        await expect(tail).toBeInViewport()
        const { baseline, frames } = await probe.evaluate(data => ({ baseline: data.baseline, frames: data.frames }))
        expect(baseline.limit).toBeGreaterThan(0)
        for (const frame of frames) {
          expect(frame.reading).toBe(false)
          expect(frame.limit).toBe(baseline.limit)
          expect(Math.abs(frame.top - baseline.top)).toBeLessThan(1)
        }
      } finally {
        await probe.evaluate(({ observer }) => observer.disconnect())
        await probe.dispose()
      }
    }
    await expect.poll(() => readFile(filePath, 'utf8')).toContain('End of document. Saved.')
  } finally {
    await app.close()
  }
})
