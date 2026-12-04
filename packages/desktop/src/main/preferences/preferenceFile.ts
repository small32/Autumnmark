import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { sync as writeAtomic } from 'write-file-atomic'
import { pineInkTheme, violetDiaryTheme } from 'common/theme'
import {
  RECOVERY_DEFAULTS,
  type PreferenceSchemaEntry,
  type PreferenceSchemaRule as Rule,
  type PreferenceUpdateResult,
  type UserPreferences
} from '@shared/types/preferences'
import bundled from '../../../static/preference.json'
import schema from '@shared/preferences/schema.json'

const schemaEntries: Record<string, PreferenceSchemaEntry> = schema
const rules: Record<string, Rule> = schemaEntries
const themeDefaultsVersion = 2
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const accepts = (value: unknown, rule: Rule): boolean => {
  if (rule.anyOf) return rule.anyOf.some((item) => accepts(value, item))
  if ('const' in rule) return value === rule.const
  if (rule.enum && !rule.enum.includes(value)) return false
  if (rule.type === 'integer') {
    if (!Number.isSafeInteger(value)) return false
  } else if (rule.type && (rule.type === 'array' ? !Array.isArray(value) : typeof value !== rule.type))
    return false
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) ||
      value < (rule.minimum ?? -Infinity) ||
      value > (rule.maximum ?? Infinity))
  )
    return false
  if (typeof value === 'string' && rule.pattern && !new RegExp(rule.pattern).test(value))
    return false
  const itemRule = rule.items
  if (Array.isArray(value) && itemRule && !value.every((item) => accepts(item, itemRule)))
    return false
  return true
}

export const preferenceDefaults = (dark = false): UserPreferences & Record<string, unknown> => {
  const defaults: Record<string, unknown> = {}
  for (const [key, rule] of Object.entries(rules))
    if ('default' in rule) defaults[key] = structuredClone(rule.default)
  Object.assign(defaults, structuredClone(bundled), RECOVERY_DEFAULTS, { language: '' })
  if (dark) defaults.theme = violetDiaryTheme.id
  return defaults as UserPreferences & Record<string, unknown>
}

/** Invalid files are kept read-only; valid files retain unknown keys without interpreting them. */
export class PreferenceFile {
  readonly exists: boolean
  readonly readOnly: boolean
  private readonly _pathname: string
  private _value: UserPreferences & Record<string, unknown>
  private _raw: Record<string, unknown> = {}
  private readonly _write: (pathname: string, contents: string) => void

  constructor(
    directory: string,
    options: { dark?: boolean; write?: (pathname: string, contents: string) => void } = {}
  ) {
    this._pathname = path.join(directory, 'preferences.json')
    this.exists = existsSync(this._pathname)
    this._value = preferenceDefaults(options.dark)
    this._write =
      options.write ??
      ((pathname, contents) => writeAtomic(pathname, contents, { encoding: 'utf8', mode: 0o600 }))
    let readOnly = false
    try {
      const input: unknown = JSON.parse(readFileSync(this._pathname, 'utf8'))
      if (!object(input)) throw new Error('Invalid preferences')
      this._raw = input
      if (input.followSystemTheme === false) this._value.theme = bundled.theme
      if (input.rememberDocumentScrollPosition === undefined && input.restoreViewState === false) {
        // Older profiles used a single switch for both selections and reading positions.
        this._value.rememberDocumentScrollPosition = false
      }
      for (const [key, rule] of Object.entries(rules)) {
        if (accepts(input[key], rule) && input[key] !== undefined)
          this._value[key] = structuredClone(input[key])
      }
    } catch (error) {
      readOnly = (error as NodeJS.ErrnoException).code !== 'ENOENT'
    }
    this.readOnly = readOnly
    const savedThemeDefaultsVersion =
      typeof this._raw.themeDefaultsVersion === 'number' ? this._raw.themeDefaultsVersion : 0
    if (!readOnly && this._value.followSystemTheme) {
      let migrated = false
      if (savedThemeDefaultsVersion < 1 && this._value.lightModeTheme === 'light') {
        this._value.lightModeTheme = pineInkTheme.id
        if (this._value.theme === 'light') this._value.theme = pineInkTheme.id
        migrated = true
      }
      if (savedThemeDefaultsVersion < 2 && this._value.darkModeTheme === 'dark') {
        this._value.darkModeTheme = violetDiaryTheme.id
        if (this._value.theme === 'dark') this._value.theme = violetDiaryTheme.id
        migrated = true
      }
      if (migrated) this.update({})
    }
  }

  get(): UserPreferences & Record<string, unknown> {
    return structuredClone(this._value)
  }

  getItem(key: string): unknown {
    return structuredClone(this._value[key])
  }

  update(patch: unknown): PreferenceUpdateResult {
    if (
      !object(patch) ||
      Object.entries(patch).some(
        ([key, value]) => !Object.hasOwn(rules, key) || !accepts(value, rules[key])
      )
    )
      return { status: 'failed', reason: 'invalid-data' }
    if (this.readOnly) return { status: 'failed', reason: 'storage-unavailable' }
    const next = { ...this._value, ...structuredClone(patch) }
    try {
      mkdirSync(path.dirname(this._pathname), { recursive: true })
      // Stamp manual selections too so later restarts respect switching back to legacy defaults.
      const persistedThemeDefaultsVersion = Math.max(
        typeof this._raw.themeDefaultsVersion === 'number' ? this._raw.themeDefaultsVersion : 0,
        themeDefaultsVersion
      )
      this._write(this._pathname, JSON.stringify({
        ...this._raw,
        ...next,
        themeDefaultsVersion: persistedThemeDefaultsVersion
      }, null, 2))
      this._raw.themeDefaultsVersion = persistedThemeDefaultsVersion
    } catch {
      return { status: 'failed', reason: 'storage-unavailable' }
    }
    this._value = next
    return { status: 'persisted', preferences: this.get() }
  }
}
