import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Editor } from '@/codeMirror'
import { expectNoRendererErrors, launchElectron, launchWithMarkdown, sendIpcToRenderer, toggleReadingMode } from './helpers'

test('split preview toggles only the clicked task, respects preferences and stays locked while reading', async() => {
  const original = '# Tasks\n\n- [ ] same\n- [X] same\n'
  const { app, page, filePath } = await launchWithMarkdown(original, {
    preferences: { editorLayout: 'split', autoCheck: false }, suppressErrorDialog: true
  })
  const preview = page.locator('.split-preview')
  const tasks = preview.locator('.mu-task-list-checkbox')
  const source = page.locator('.source-code .CodeMirror')
  const text = () => source.evaluate(el => (el as Element & { CodeMirror?: Editor }).CodeMirror?.getValue())
  try {
    await expect(preview.locator('.mu-editor')).toHaveAttribute('contenteditable', 'false')
    await expect(tasks.nth(1)).toBeChecked()
    // Keep the preview one render behind while the source moves both markers.
    await source.evaluate(el => {
      const cm = (el as Element & { CodeMirror?: Editor }).CodeMirror
      if (!cm) throw new Error('Missing source editor')
      cm.replaceRange('prefix ', { line: 0, ch: 2 })
      document.querySelector<HTMLInputElement>('.split-preview .mu-task-list-checkbox')?.click()
    })
    await expect(preview).toContainText('prefix Tasks')
    await expect(tasks.first()).not.toBeChecked()
    await tasks.nth(1).click()
    await expect.poll(text).toContain('- [ ] same\n- [ ] same')
    await expect(tasks.nth(1)).not.toBeChecked()

    await sendIpcToRenderer(app, 'mt::user-preference', { splitSourcePosition: 'right', splitPreviewTaskToggle: false })
    await expect(page.locator('.document-body')).toHaveClass(/source-right/)
    await expect(tasks.first()).toHaveCSS('cursor', 'default')
    await tasks.first().click()
    await expect(tasks.first()).not.toBeChecked()
    expect(await text()).toContain('- [ ] same\n- [ ] same')
    await sendIpcToRenderer(app, 'mt::user-preference', { splitPreviewTaskToggle: true })
    await expect(tasks.first()).toHaveCSS('cursor', 'pointer')
    await tasks.first().click()
    await expect(tasks.first()).toBeChecked()
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')
    await expect.poll(() => readFileSync(filePath, 'utf8')).toContain('- [x] same\n- [ ] same')

    const reopened = await launchElectron([filePath], {
      preferences: { editorLayout: 'split' }, suppressErrorDialog: true
    })
    try {
      const saved = reopened.page.locator('.split-preview .mu-task-list-checkbox')
      await expect(saved.first()).toBeChecked()
      await expect(saved.last()).not.toBeChecked()
      await expectNoRendererErrors(reopened.app)
    } finally {
      await reopened.app.close()
    }

    await toggleReadingMode(page)
    await expect(preview).toHaveCount(0)
    const locked = page.locator('.editor-component.mu-read-only .mu-task-list-checkbox').first()
    await expect(locked).toHaveCSS('cursor', 'default')
    await locked.click()
    await expect(locked).toBeChecked()
    await expect(page.locator('.tabs-container li.unsaved')).toHaveCount(0)
    await toggleReadingMode(page)
    await expect(tasks.first()).toBeChecked()
    await tasks.first().dblclick()
    await expect(tasks.first()).toBeChecked()
    await expect.poll(text).toContain('- [x] same\n- [ ] same')
    await sendIpcToRenderer(app, 'mt::new-untitled-tab', true, '- [ ] new document\n')
    await expect(preview).toContainText('new document')
    await tasks.first().click()
    await expect.poll(text).toContain('- [x] new document')
    await page.locator('.tabs-container > li').first().click()
    await expect(preview).toContainText('same')
    await expect(tasks.first()).toBeChecked()
    await expect(tasks.last()).not.toBeChecked()
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})

test('split preview cascades in one history entry and preserves the scrolled task position', async() => {
  const body = 'paragraph\n\n'.repeat(32)
  const { app, page } = await launchWithMarkdown(body + '- [ ] parent\n  - [ ] child\n  - [ ] sibling\n\n' + body, {
    preferences: { editorLayout: 'split', autoCheck: true }, suppressErrorDialog: true
  })
  const preview = page.locator('.split-preview')
  const parent = preview.locator('.mu-task-list-checkbox').first()
  const checked = preview.locator('.mu-task-list-checkbox:checked')
  try {
    await preview.hover()
    await expect.poll(async() => {
      const count = await parent.count()
      if (!count) await page.mouse.wheel(0, 350)
      return count
    }, { intervals: [150] }).toBe(1)
    await parent.scrollIntoViewIfNeeded()
    await expect(parent).toBeInViewport()
    const top = await parent.evaluate(el => el.getBoundingClientRect().top)
    await parent.click()
    await expect(checked).toHaveCount(3)
    await expect(parent).toBeInViewport()
    expect(Math.abs(await parent.evaluate(el => el.getBoundingClientRect().top) - top)).toBeLessThan(5)
    await expect(page.locator('.source-code .cm-content')).not.toBeFocused()
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'undo')
    await expect(checked).toHaveCount(0)
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'redo')
    await expect(checked).toHaveCount(3)
    await expectNoRendererErrors(app)
  } finally {
    await app.close()
  }
})
