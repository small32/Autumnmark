import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest'
import { matchSupportedLanguage } from '../../../src/common/i18n'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

interface MockI18nUtils {
  loadTranslations: Mock
}

// Window.i18nUtils is required in the runtime contextBridge typing, but in
// this unit test we install a mock with `vi.fn` and remove it between specs.
const win = window as unknown as { i18nUtils?: MockI18nUtils }

// The main process resolves the system locale to a supported UI language via
// matchSupportedLanguage on first start (after app ready — `app.getLocale()`
// is empty before that, see src/main/app/index.ts).
describe('common/i18n matchSupportedLanguage', () => {
  it('returns the locale itself when exactly supported', () => {
    expect(matchSupportedLanguage('zh-CN')).toBe('zh-CN')
    expect(matchSupportedLanguage('en')).toBe('en')
    expect(matchSupportedLanguage('zh-TW')).toBe('zh-TW')
    expect(matchSupportedLanguage('it')).toBe('it')
    expect(matchSupportedLanguage('ru')).toBe('ru')
  })

  it('returns null for an empty locale (app.getLocale() before ready)', () => {
    expect(matchSupportedLanguage('')).toBeNull()
  })

  it('falls back to the primary subtag for unsupported regions', () => {
    expect(matchSupportedLanguage('pt-PT')).toBe('pt')
    expect(matchSupportedLanguage('en-GB')).toBe('en')
    expect(matchSupportedLanguage('ja-JP')).toBe('ja')
    expect(matchSupportedLanguage('de-AT')).toBe('de')
    expect(matchSupportedLanguage('it-IT')).toBe('it')
    expect(matchSupportedLanguage('it-CH')).toBe('it')
    expect(matchSupportedLanguage('ru-RU')).toBe('ru')
  })

  it('splits the zh family by script: TW/HK/MO use traditional characters', () => {
    expect(matchSupportedLanguage('zh')).toBe('zh-CN')
    expect(matchSupportedLanguage('zh-SG')).toBe('zh-CN')
    expect(matchSupportedLanguage('zh-Hans')).toBe('zh-CN')
    expect(matchSupportedLanguage('zh-HK')).toBe('zh-TW')
    expect(matchSupportedLanguage('zh-MO')).toBe('zh-TW')
    expect(matchSupportedLanguage('zh-Hant')).toBe('zh-TW')
    expect(matchSupportedLanguage('zh-Hant-TW')).toBe('zh-TW')
  })

  it('returns null for languages without a supported translation', () => {
    expect(matchSupportedLanguage('pl-PL')).toBeNull()
    expect(matchSupportedLanguage('xx-YY')).toBeNull()
  })
})

describe('renderer i18n language loading', () => {
  beforeEach(() => {
    vi.resetModules()
    win.i18nUtils = {
      loadTranslations: vi.fn((locale: string) => ({
        locale,
        menu: {
          file: {
            file: 'File'
          }
        }
      }))
    }
  })

  afterEach(() => {
    delete win.i18nUtils
  })

  it('does not reload the default English locale', async() => {
    const { setLanguage, getCurrentLanguage } = await import('../../../src/renderer/src/i18n')

    setLanguage('en')

    expect(win.i18nUtils!.loadTranslations).not.toHaveBeenCalled()
    expect(getCurrentLanguage()).to.equal('en')
  })

  it('loads an unavailable locale only once', async() => {
    const { setLanguage } = await import('../../../src/renderer/src/i18n')

    await Promise.all([setLanguage('zh-CN'), setLanguage('zh-CN')])

    expect(win.i18nUtils!.loadTranslations).toHaveBeenCalledTimes(1)
    expect(win.i18nUtils!.loadTranslations).toHaveBeenCalledWith('zh-CN')
  })

  it('keeps the latest language and refreshes commands only for that request', async() => {
    let finish!: (translation: Record<string, unknown>) => void
    const translation = new Promise<Record<string, unknown>>((resolve) => {
      finish = resolve
    })
    win.i18nUtils = { loadTranslations: vi.fn().mockReturnValue(translation) }

    const { createPinia } = await import('pinia')
    const { getCurrentLanguage } = await import('../../../src/renderer/src/i18n')
    const { usePreferencesStore } = await import('../../../src/renderer/src/store/preferences')
    const { default: bus } = await import('../../../src/renderer/src/bus')
    const preferences = usePreferencesStore(createPinia())
    const notify = vi.fn()
    bus.on('language-changed', notify)
    const first = preferences.SET_USER_PREFERENCE({ language: 'zh-CN' })
    await preferences.SET_USER_PREFERENCE({ language: 'en' })
    finish({ commands: { file: { quickOpen: '快速打开' } } })
    await first
    preferences.broadcastedPreferenceKeys = ['language']
    await preferences.SET_USER_PREFERENCE({ language: 'zh-CN' }, { skipBroadcasted: true })

    expect(getCurrentLanguage()).toBe('en')
    expect(preferences.language).toBe('en')
    expect(notify.mock.calls).toEqual([['en']])
  })

  it('fills missing Chinese UI strings when a running main process returns an older catalog', async() => {
    const { setLanguage, t } = await import('../../../src/renderer/src/i18n')
    await setLanguage('zh-CN')
    expect(t('studio.cssIssue')).toBe('请检查 CSS')
    expect(t('studio.nameRequired')).toContain('主题名称')
  })
})

it('loads current source translations in a checkout and minified translations in a packaged app', async() => {
  vi.resetModules()
  const { setLocalesDirectory, loadTranslations } = await import('../../../src/common/i18n')
  const dir = mkdtempSync(path.join(tmpdir(), 'autumnmark-locales-'))
  try {
    writeFileSync(path.join(dir, 'zh-CN.json'), JSON.stringify({ studio: { css: 'CSS 源码' } }))
    writeFileSync(path.join(dir, 'zh-CN.min.json'), '{}')
    writeFileSync(path.join(dir, 'zh-TW.min.json'), JSON.stringify({ studio: { css: 'CSS 原始碼' } }))
    setLocalesDirectory(dir)
    expect(loadTranslations('zh-CN')).toEqual({ studio: { css: 'CSS 源码' } })
    expect(loadTranslations('zh-TW')).toEqual({ studio: { css: 'CSS 原始碼' } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
    vi.resetModules()
  }
})

// Issue #4046: exporting HTML/PDF surfaced an "Unexpected renderer process
// error" — a vue-i18n message-compiler SyntaxError (code 9,
// NOT_ALLOW_NEST_PLACEHOLDER) thrown while lazily compiling a translation whose
// value contained a nested placeholder (e.g. literal `{{type}}`). A single
// malformed translation must degrade to raw text, never crash the renderer.
describe('renderer i18n malformed-message resilience (issue #4046)', () => {
  beforeEach(() => {
    vi.resetModules()
    win.i18nUtils = { loadTranslations: vi.fn() }
  })

  afterEach(() => {
    delete win.i18nUtils
  })

  interface TestComposer {
    setLocaleMessage: (locale: string, message: Record<string, unknown>) => void
    locale: { value: string }
    t: (key: string, named?: Record<string, unknown>) => string
  }

  it('does not throw when a registered message contains a nested placeholder', async() => {
    const { i18n } = await import('../../../src/renderer/src/i18n')
    const composer = i18n.global as unknown as TestComposer

    composer.setLocaleMessage('xx', { export: { failed: 'Failed {{type}} export' } })
    composer.locale.value = 'xx'

    expect(() => composer.t('export.failed', { type: 'PDF' })).not.toThrow()
    expect(composer.t('export.failed', { type: 'PDF' })).toBe('Failed {{type}} export')
  })

  it('still interpolates well-formed messages', async() => {
    const { i18n } = await import('../../../src/renderer/src/i18n')
    const composer = i18n.global as unknown as TestComposer

    composer.setLocaleMessage('xx', { greeting: 'Hello {name}' })
    composer.locale.value = 'xx'

    expect(composer.t('greeting', { name: 'World' })).toBe('Hello World')
  })
})

describe('language notification after lazy translation loading', () => {
  const originalElectron = Object.getOwnPropertyDescriptor(window, 'electron')

  afterEach(() => {
    delete win.i18nUtils
    if (originalElectron) Object.defineProperty(window, 'electron', originalElectron)
    else Reflect.deleteProperty(window, 'electron')
    vi.restoreAllMocks()
  })

  it('does not broadcast a locale that is already active', async() => {
    vi.resetModules()
    const { getCurrentLanguage, setLanguage } = await import('../../../src/renderer/src/i18n')
    const { default: bus } = await import('../../../src/renderer/src/bus')
    const notify = vi.spyOn(bus, 'emit')

    await setLanguage(getCurrentLanguage())
    await setLanguage(getCurrentLanguage())

    expect(notify).toHaveBeenCalledExactlyOnceWith('language-changed', getCurrentLanguage())
  })

  it.each(['language-changed', 'mt::current-language'])(
    'waits for translations before broadcasting %s',
    async(channel) => {
      vi.resetModules()
      let finish!: (translation: Record<string, unknown>) => void
      win.i18nUtils = {
        loadTranslations: vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve
            })
        )
      }
      const handlers = new Map<string, (_event: unknown, locale: string) => unknown>()
      Object.defineProperty(window, 'electron', {
        configurable: true,
        value: {
          ipcRenderer: {
            on: (name: string, handler: (_event: unknown, locale: string) => unknown) =>
              handlers.set(name, handler),
            send: vi.fn()
          }
        }
      })
      const { getCurrentLanguage, t } = await import('../../../src/renderer/src/i18n')
      const { default: bus } = await import('../../../src/renderer/src/bus')
      const notify = vi.spyOn(bus, 'emit')
      const pending = handlers.get(channel)!(undefined, 'zh-CN')
      expect(getCurrentLanguage()).toBe('en')
      expect(notify).not.toHaveBeenCalled()
      finish({ commands: { file: { quickOpen: '快速打开' } } })
      await pending
      expect(t('commands.file.quickOpen')).toBe('快速打开')
      expect(notify).toHaveBeenCalledWith('language-changed', 'zh-CN')
    }
  )
})
