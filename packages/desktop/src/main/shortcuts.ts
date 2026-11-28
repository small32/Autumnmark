import fs from 'node:fs'
import path from 'node:path'
import { app, shell } from 'electron'
import log from 'electron-log'

const LEGACY_EXECUTABLE_NAME = 'autumnmark-editor.exe'

const shortcutDirectories = (): string[] => [
  path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  app.getPath('desktop')
]

export const repairShortcuts = (): void => {
  if (process.platform !== 'win32' || !app.isPackaged) return

  const executable = app.getPath('exe')
  const legacyTarget = path.win32.join(path.win32.dirname(executable), LEGACY_EXECUTABLE_NAME).toLowerCase()
  if (path.win32.normalize(executable).toLowerCase() === legacyTarget) return

  for (const directory of shortcutDirectories()) {
    let entries: string[]
    try {
      entries = fs.readdirSync(directory)
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.lnk')) continue
      const shortcut = path.join(directory, entry)
      let details: Electron.ShortcutDetails
      try {
        details = shell.readShortcutLink(shortcut)
      } catch {
        continue
      }

      if (!details.target || path.win32.normalize(details.target).toLowerCase() !== legacyTarget) continue

      try {
        const changes: Electron.ShortcutDetails = { target: executable }
        if (details.icon && path.win32.normalize(details.icon).toLowerCase() === legacyTarget) {
          changes.icon = executable
          changes.iconIndex = details.iconIndex ?? 0
        }
        const updated = shell.writeShortcutLink(shortcut, 'update', changes)
        if (updated) {
          log.info(`Repaired stale shortcut: ${shortcut}`)
        } else {
          log.warn(`Could not repair shortcut: ${shortcut}`)
        }
      } catch (error) {
        log.warn(`Could not repair shortcut ${shortcut}:`, error)
      }
    }
  }
}
