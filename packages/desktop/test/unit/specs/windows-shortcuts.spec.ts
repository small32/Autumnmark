import path from 'node:path'
import { app, shell } from 'electron'
import fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { repairShortcuts } from '../../../src/main/shortcuts'

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: vi.fn() },
  shell: { readShortcutLink: vi.fn(), writeShortcutLink: vi.fn() }
}))
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

it('only repoints shortcuts to the old executable in the running installation', () => {
  const desktop = 'C:\\Users\\tester\\Desktop'
  const executable = 'C:\\Apps\\AutumnMark+\\AutumnMark+.exe'
  const legacy = 'c:\\apps\\autumnmark+\\AUTUMNMARK-EDITOR.EXE'
  const details = new Map<string, Electron.ShortcutDetails>([
    ['Offline Backup.lnk', { target: 'F:\\backup.exe' }],
    ['Other AutumnMark install.lnk', { target: 'D:\\AutumnMark+\\autumnmark-editor.exe' }],
    ['Old AutumnMark.lnk', { target: legacy, icon: legacy, iconIndex: 2, args: '--new-window' }]
  ])
  vi.mocked(app.getPath).mockImplementation(name => {
    if (name === 'exe') return executable
    return name === 'desktop' ? desktop : 'C:\\Users\\tester\\AppData'
  })
  const readDirectory = vi.spyOn(fs, 'readdirSync').mockImplementation((directory) =>
    (directory === desktop ? [...details.keys()] : []) as unknown as ReturnType<typeof fs.readdirSync>)
  vi.mocked(shell.readShortcutLink).mockImplementation(file => details.get(path.basename(file)) ?? { target: '' })
  vi.mocked(shell.writeShortcutLink).mockReturnValue(true)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  try {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })

    repairShortcuts()

    expect(shell.writeShortcutLink).toHaveBeenCalledExactlyOnceWith(
      path.join(desktop, 'Old AutumnMark.lnk'),
      'update',
      { target: executable, icon: executable, iconIndex: 2 }
    )
  } finally {
    if (platform) Object.defineProperty(process, 'platform', platform)
    readDirectory.mockRestore()
  }
})
