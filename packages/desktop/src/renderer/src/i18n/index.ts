import { createI18n } from 'vue-i18n'
import { compile, type MessageCompiler } from '@intlify/core-base'
import bus from '../bus'
import enTranslations from '../../../../static/locales/en.json'

// vue-i18n compiles each translation lazily on first use, and its compiler
// throws a SyntaxError on any value it can't parse — e.g. a literal `{{x}}`
// (nested placeholder) or stray linked-message syntax. A single malformed
// translation then crashed the renderer; during HTML/PDF export this surfaced
// as an "Unexpected renderer process error" even though the export itself
// succeeded (issue #4046). Reuse vue-i18n's own compiler so well-formed
// messages keep their `{name}` interpolation, plurals and linked references,
// and fall back to the raw text when compilation fails.
const safeMessageCompiler: MessageCompiler = (message, context) => {
  try {
    return compile(message, context)
  } catch (err) {
    if (typeof message === 'string') {
      return () => message
    }
    throw err
  }
}

// vue-i18n's options type intersection between Composition + Legacy modes is
// notoriously difficult to satisfy with mixed shapes; we cast the options once
// at the call site rather than spreading `any` further.
const i18n = createI18n({
  legacy: false,
  locale: 'en', // default is en
  fallbackLocale: 'en',
  messages: { en: enTranslations }, // Load en by default only
  modifiers: {
    '@': () => '@'
  },
  pluralRules: {},
  // Degrade malformed translations to raw text instead of crashing the renderer.
  messageCompiler: safeMessageCompiler
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any)

export const t = (key: string, ...args: unknown[]): string => {
  if (!i18n) {
    console.warn('⚠️ i18n实例不可用，使用英文fallback')
    return key
  }

  try {
    if (!i18n.global) {
      console.warn('⚠️ i18n.global not ready yet, falling back to EN')
      return key
    }

    // vue-i18n's `t` is heavily overloaded; the variadic call signature here
    // intentionally bypasses the strict overload set.
    return (i18n.global.t as (key: string, ...args: unknown[]) => string)(key, ...args)
  } catch (error) {
    console.error('❌ 翻译函数执行错误:', error)
    return key
  }
}

// Cache in-flight translation loads so that concurrent setLanguage() calls
// don't fire duplicate IPCs for the same locale.
const inflightLoads = new Map<string, Promise<Record<string, unknown> | undefined>>()
let languageRequest = 0
let announcedLocale: string | undefined

// An open desktop process can serve an older catalog to a newly opened renderer.
const bundledLocales = import.meta.glob<Record<string, unknown>>(
  ['../../../../static/locales/*.json', '!../../../../static/locales/*.min.json', '!../../../../static/locales/en.json'],
  { import: 'default' }
)
const hasMessages = (catalog: unknown, expected: unknown): boolean => {
  if (typeof expected === 'string') return typeof catalog === 'string'
  if (!catalog || typeof catalog !== 'object' || !expected || typeof expected !== 'object') return false
  return Object.entries(expected).every(([key, value]) => hasMessages((catalog as Record<string, unknown>)[key], value))
}

export const setLanguage = async(locale: string): Promise<void> => {
  if (!locale) return
  const request = ++languageRequest
  const globalI18n = i18n.global
  if (!globalI18n.availableLocales.includes(locale)) {
    let pending = inflightLoads.get(locale)
    if (!pending) {
      pending = Promise.resolve(window.i18nUtils.loadTranslations(locale)).finally(() =>
        inflightLoads.delete(locale)
      )
      inflightLoads.set(locale, pending)
    }
    const translation = await pending
    if (!translation) return

    if (!globalI18n.availableLocales.includes(locale)) {
      const source = bundledLocales[`../../../../static/locales/${locale}.json`]
      if (source && !hasMessages(translation, enTranslations)) {
        globalI18n.setLocaleMessage(locale, await source())
        globalI18n.mergeLocaleMessage(locale, translation)
      } else {
        globalI18n.setLocaleMessage(locale, translation)
      }
      console.log(`🌐 Loaded locale: ${locale}`)
    }
  }
  if (request !== languageRequest) return
  if (announcedLocale === locale && globalI18n.locale.value === locale) return
  globalI18n.locale.value = locale
  announcedLocale = locale
  bus.emit('language-changed', locale)
}

export const getCurrentLanguage = (): string => {
  return i18n.global.locale.value
}

export { i18n }
export default i18n

if (window.electron && window.electron.ipcRenderer) {
  window.electron.ipcRenderer.on('language-changed', (_event, locale) => setLanguage(locale))

  window.electron.ipcRenderer.send('mt::get-current-language')
  window.electron.ipcRenderer.on('mt::current-language', (_event, locale) => setLanguage(locale))
}
