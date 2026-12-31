import { expect, it, vi } from 'vitest'
import { getTranslatedSearchContent, matchesSearch } from '../../../src/renderer/src/prefComponents/sideBar/config'

vi.mock('../../../src/renderer/src/i18n', () => ({ t: (key: string) => key }))

it('finds the relative image copy location by its key and label', () => {
  const entries = getTranslatedSearchContent()
  for (const query of ['imageRelativeDirectoryBase', 'Copy image relative to']) {
    const result = entries.filter(entry => matchesSearch(entry, query))
    expect(result).toContainEqual(expect.objectContaining({
      key: 'imageRelativeDirectoryBase',
      routeCategory: 'images'
    }))
  }
})

it('indexes startup restoration controls alongside existing preferences', () => {
  const entries = getTranslatedSearchContent()
  for (const key of ['autoSave', 'restoreLayoutState', 'restoreEditors', 'restoreViewState', 'rememberDocumentScrollPosition']) {
    expect(entries.find(entry => entry.key === key)).toMatchObject({
      routeCategory: 'files',
      categoryEn: 'Files',
      description: expect.any(String)
    })
  }
})

it('routes the fancy-list search result to Markdown preferences', () => {
  const entry = getTranslatedSearchContent().find(entry => entry.key === 'fancyLists')
  expect(entry).toMatchObject({
    routeCategory: 'markdown',
    categoryEn: 'Markdown',
    preference: 'preferences.markdown.extensions.fancyLists'
  })
})

it('routes the update switches to the standalone software updates category', () => {
  const entries = getTranslatedSearchContent()
  for (const key of ['checkUpdatesOnStartup', 'onlineUpdateEnabled']) {
    expect(entries.find(entry => entry.key === key)).toMatchObject({
      routeCategory: 'updates',
      categoryEn: 'Updates'
    })
  }
})

it('finds CJK compatibility by its key, label and CommonMark explanation', () => {
  const entry = getTranslatedSearchContent().find(entry => entry.key === 'cjkEmphasis')
  expect(entry).toMatchObject({
    routeCategory: 'markdown',
    preference: 'preferences.markdown.compatibility.cjkEmphasis'
  })
  if (!entry) return
  for (const query of ['cjkEmphasis', 'CJK emphasis', 'CommonMark']) {
    expect(matchesSearch(entry, query)).toBe(true)
  }
})

it('includes auxiliary controls and searches real labels, descriptions and stable IDs', () => {
  const entries = getTranslatedSearchContent()
  for (const key of ['treePathExcludePatterns', 'customCss', 'imageFolderPath', 'imageUploader']) {
    expect(entries.some(entry => entry.key === key)).toBe(true)
  }
  const task = entries.find(entry => entry.key === 'autoCheck')
  expect(task).toBeDefined()
  if (!task) return
  expect(matchesSearch(task, 'parent subtasks')).toBe(true)
  expect(matchesSearch(task, 'autoCheck')).toBe(true)
  expect(matchesSearch(task, 'encoding')).toBe(false)
})

it.each([['PicList', 'imageUploader'], ['piclistUrl', 'piclistUrl']])('finds %s in uploader settings', (query, key) => {
  const entries = getTranslatedSearchContent()
  expect(entries.some(entry => entry.key === key && matchesSearch(entry, query))).toBe(true)
})

it('routes the split preview task toggle to the split layout control', () => {
  const entry = getTranslatedSearchContent().find(entry => entry.key === 'splitPreviewTaskToggle')
  expect(entry).toMatchObject({ routeCategory: 'editor', categoryEn: 'Editor' })
  if (!entry) return
  for (const query of ['待办', 'checkbox', 'splitPreviewTaskToggle']) {
    expect(matchesSearch(entry, query)).toBe(true)
  }
})
