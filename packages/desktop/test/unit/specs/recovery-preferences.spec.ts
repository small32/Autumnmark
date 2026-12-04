// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PreferenceFile, preferenceDefaults } from '../../../src/main/preferences/preferenceFile'

const profiles: string[] = []
const profile = () => {
  const path = mkdtempSync(join(tmpdir(), 'mt-preferences-'))
  profiles.push(path)
  return path
}
afterEach(() =>
  profiles.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
)

describe('tolerant preference persistence', () => {
  it.each(['compactImageMaxHeight', 'compactVideoMaxHeight', 'compactCodeMaxLines'] as const)(
    'persists zero for %s independently of the other compact limits',
    key => {
      const directory = profile()
      const file = new PreferenceFile(directory)
      const expected = { ...file.get(), [key]: 0 }
      expect(file.update({ [key]: 0 }).status).toBe('persisted')
      expect(file.update({ [key]: -1 }).status).toBe('failed')
      expect(new PreferenceFile(directory).get()).toEqual(expected)
    }
  )

  it('defaults CJK compatibility on for existing profiles and persists opting out', () => {
    const directory = profile()
    writeFileSync(join(directory, 'preferences.json'), JSON.stringify({ autoSave: true }))
    const file = new PreferenceFile(directory)
    expect(file.get().cjkEmphasis).toBe(true)
    expect(file.update({ cjkEmphasis: false }).status).toBe('persisted')
    expect(new PreferenceFile(directory).get().cjkEmphasis).toBe(false)
    expect(file.update({ cjkEmphasis: 'false' }).status).toBe('failed')
    expect(file.get().cjkEmphasis).toBe(false)
  })
  it.each(['editorFontFamily', 'codeFontFamily'] as const)('persists an empty %s as no custom font', key => {
    const directory = profile()
    const file = new PreferenceFile(directory)
    expect(file.update({ [key]: 'Arial' }).status).toBe('persisted')
    expect(file.update({ [key]: '' }).status).toBe('persisted')
    expect(new PreferenceFile(directory).get()[key]).toBe('')
    expect(file.update({ [key]: '   ' }).status).toBe('failed')
    expect(file.get()[key]).toBe('')
  })
  it('loads and saves file-tree rules without splitting commas or rewriting patterns', () => {
    const directory = profile()
    const patterns = ['**/{drafts,archive}/**', '*.tmp', ' leading space.md', '']
    writeFileSync(join(directory, 'preferences.json'), JSON.stringify({
      treePathExcludePatterns: patterns
    }))
    const file = new PreferenceFile(directory)
    expect(file.get().treePathExcludePatterns).toEqual(patterns)
    const next = [...patterns, '**/private/**']
    expect(file.update({ treePathExcludePatterns: next }).status).toBe('persisted')
    expect(new PreferenceFile(directory).get().treePathExcludePatterns).toEqual(next)
    expect(file.update({ treePathExcludePatterns: ['valid', 42] }).status).toBe('failed')
    expect(file.get().treePathExcludePatterns).toEqual(next)
    expect(file.update({ treePathExcludePatterns: [] }).status).toBe('persisted')
    expect(new PreferenceFile(directory).get().treePathExcludePatterns).toEqual([])
  })
  it('uses safe defaults without writing on load', () => {
    const directory = profile()
    const file = new PreferenceFile(directory)
    expect(file.get()).toMatchObject({
      startUpAction: 'restoreAll',
      restoreEditors: true,
      restoreViewState: true,
      rememberDocumentScrollPosition: true,
      restoreLayoutState: true
    })
    expect(() => readFileSync(join(directory, 'preferences.json'))).toThrow()
    expect(file.update({ startUpAction: 'restoreLastWindow' }).status).toBe('persisted')
    expect(
      JSON.parse(readFileSync(join(directory, 'preferences.json'), 'utf8')).startUpAction
    ).toBe('restoreLastWindow')
  })
  it('preserves an existing reading-position opt-out and allows changing it independently', () => {
    const directory = profile()
    writeFileSync(join(directory, 'preferences.json'), JSON.stringify({ restoreViewState: false }))
    const file = new PreferenceFile(directory)
    expect(file.get().rememberDocumentScrollPosition).toBe(false)
    expect(file.update({ rememberDocumentScrollPosition: true }).status).toBe('persisted')
    expect(new PreferenceFile(directory).get()).toMatchObject({ restoreViewState: false, rememberDocumentScrollPosition: true })
  })
  it('upgrades the legacy system light and dark themes once and allows switching back', () => {
    const directory = profile()
    const path = join(directory, 'preferences.json')
    writeFileSync(path, JSON.stringify({
      theme: 'light', followSystemTheme: true, lightModeTheme: 'light', darkModeTheme: 'nord', legacy: 4
    }))
    const file = new PreferenceFile(directory)
    expect(file.get()).toMatchObject({ theme: 'pine-ink', lightModeTheme: 'pine-ink', darkModeTheme: 'nord' })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ lightModeTheme: 'pine-ink', legacy: 4 })
    expect(file.update({ theme: 'light', lightModeTheme: 'light' }).status).toBe('persisted')
    expect(new PreferenceFile(directory).get()).toMatchObject({ theme: 'light', lightModeTheme: 'light', darkModeTheme: 'nord' })

    const darkDir = profile()
    const darkPath = join(darkDir, 'preferences.json')
    writeFileSync(darkPath, JSON.stringify({
      theme: 'dark', followSystemTheme: true, lightModeTheme: 'light', darkModeTheme: 'dark', themeDefaultsVersion: 1
    }))
    const darkFile = new PreferenceFile(darkDir)
    expect(darkFile.get()).toMatchObject({ theme: 'violet-diary', lightModeTheme: 'light', darkModeTheme: 'violet-diary' })
    expect(JSON.parse(readFileSync(darkPath, 'utf8'))).toMatchObject({ darkModeTheme: 'violet-diary', themeDefaultsVersion: 2 })
    expect(darkFile.update({ theme: 'dark', darkModeTheme: 'dark' }).status).toBe('persisted')
    expect(new PreferenceFile(darkDir).get()).toMatchObject({ theme: 'dark', lightModeTheme: 'light', darkModeTheme: 'dark' })
    expect(preferenceDefaults(false)).toMatchObject({ theme: 'pine-ink', lightModeTheme: 'pine-ink', darkModeTheme: 'violet-diary' })
    expect(preferenceDefaults(true)).toMatchObject({ theme: 'violet-diary', lightModeTheme: 'pine-ink', darkModeTheme: 'violet-diary' })
  })
  it.each([
    { theme: 'light', followSystemTheme: false, lightModeTheme: 'light', darkModeTheme: 'dark' },
    { theme: 'nord', followSystemTheme: true, lightModeTheme: 'solarized-light', darkModeTheme: 'nord' }
  ])('keeps an existing fixed or customized system choice: %j', (preferences) => {
    const directory = profile()
    writeFileSync(join(directory, 'preferences.json'), JSON.stringify(preferences))
    expect(new PreferenceFile(directory).get()).toMatchObject(preferences)
  })
  it('defaults invalid fields independently and keeps unknown keys without migrations', () => {
    const directory = profile()
    writeFileSync(
      join(directory, 'preferences.json'),
      JSON.stringify({
        startUpAction: 'lastState',
        fontSize: 'large',
        autoSave: true,
        tocPosition: 'right',
        legacy: { value: 4 }
      })
    )
    const file = new PreferenceFile(directory)
    expect(file.get()).toMatchObject({
      startUpAction: 'restoreAll',
      fontSize: 16,
      autoSave: true,
      tocPosition: 'right'
    })
    file.update({ restoreEditors: false })
    expect(JSON.parse(readFileSync(join(directory, 'preferences.json'), 'utf8')).legacy).toEqual({
      value: 4
    })
  })
  it.each(['{bad', '[]', 'null'])('protects malformed configuration: %s', (input) => {
    const directory = profile()
    const path = join(directory, 'preferences.json')
    writeFileSync(path, input)
    const file = new PreferenceFile(directory)
    expect(file.readOnly).toBe(true)
    expect(file.update({ autoSave: true })).toEqual({
      status: 'failed',
      reason: 'storage-unavailable'
    })
    expect(readFileSync(path, 'utf8')).toBe(input)
  })
  it('survives an unreadable path and rejects invalid writes without changing memory', () => {
    const directory = profile()
    mkdirSync(join(directory, 'preferences.json'))
    const file = new PreferenceFile(directory)
    expect(file.get()).toEqual(preferenceDefaults())
    expect(file.update({ restoreEditors: 'yes' })).toEqual({
      status: 'failed',
      reason: 'invalid-data'
    })
    expect(file.get().restoreEditors).toBe(true)
  })
  it('reports write failure without publishing changed preferences', () => {
    const file = new PreferenceFile(profile(), {
      write: () => {
        throw new Error('full')
      }
    })
    expect(file.update({ fontSize: 20 })).toEqual({
      status: 'failed',
      reason: 'storage-unavailable'
    })
    expect(file.get().fontSize).toBe(16)
  })
  it('returns detached objects and validates schema unions, arrays and number bounds', () => {
    const file = new PreferenceFile(profile())
    const first = file.get()
    first.searchExclusions.push('changed')
    expect(file.get().searchExclusions).toEqual([])
    expect(file.update({ tabSize: 'tab', searchExclusions: ['cache'], zoom: 1.5 }).status).toBe(
      'persisted'
    )
    for (const patch of [
      { zoom: 99 },
      { fontSize: NaN },
      { searchExclusions: [1] },
      { defaultEncoding: 'unknown' }
    ]) {
      expect(file.update(patch).status).toBe('failed')
    }
  })
})

it('retains retired window-state keys in the original JSON without using or broadcasting them', () => {
  const directory = profile()
  const retired = {
    lastOpenedFolder: '/old/folder',
    tocVisibility: false,
    sideBarVisibility: true,
    tabBarVisibility: true
  }
  writeFileSync(join(directory, 'preferences.json'), JSON.stringify(retired))
  const file = new PreferenceFile(directory)
  for (const key of Object.keys(retired)) expect(file.get()).not.toHaveProperty(key)
  expect(file.update({ sideBarVisibility: false })).toEqual({
    status: 'failed',
    reason: 'invalid-data'
  })
  expect(file.update({ autoSave: true }).status).toBe('persisted')
  expect(JSON.parse(readFileSync(join(directory, 'preferences.json'), 'utf8'))).toMatchObject(
    retired
  )
})
