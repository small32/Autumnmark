import { describe, expect, it } from 'vitest'
import { isDangerousExecutableFile } from 'common/filesystem/paths'

// #3575 — clicking a markdown link to a co-located script/executable used to
// call shell.openPath() with no check, so a `.js`/`.vbs`/`.bat` next to an
// untrusted document ran code (WSH JScript) on Windows without confirmation.
// This guard flags those extensions so the handler can confirm before opening.

describe('#3575 — isDangerousExecutableFile', () => {
  it('flags Windows Script Host script files', () => {
    for (const ext of ['js', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'ws', 'wsc', 'hta']) {
      expect(isDangerousExecutableFile(`payload.${ext}`)).toBe(true)
    }
  })

  it('flags native executables, installers and batch files', () => {
    for (const ext of ['exe', 'com', 'scr', 'pif', 'cpl', 'msi', 'msp', 'bat', 'cmd']) {
      expect(isDangerousExecutableFile(`payload.${ext}`)).toBe(true)
    }
  })

  it('flags PowerShell and shortcut/registry files', () => {
    for (const ext of ['ps1', 'psm1', 'lnk', 'reg', 'inf', 'scf', 'jar']) {
      expect(isDangerousExecutableFile(`payload.${ext}`)).toBe(true)
    }
  })

  it('is case-insensitive and tolerates an absolute path', () => {
    expect(isDangerousExecutableFile('C:\\Users\\a\\Update.JS')).toBe(true)
    expect(isDangerousExecutableFile('/tmp/run.VBS')).toBe(true)
  })

  it('flags drive-relative executable links without confusing them for NTFS streams', () => {
    expect(isDangerousExecutableFile('C:evil.exe')).toBe(true)
    expect(isDangerousExecutableFile('d:run.bat')).toBe(true)
    expect(isDangerousExecutableFile('/tmp/C:evil.exe')).toBe(true)
    // A real alternate data stream still uses the base file's extension.
    expect(isDangerousExecutableFile('evil.exe:hidden')).toBe(true)
    expect(isDangerousExecutableFile('evil.md:hidden')).toBe(false)
  })

  it('flags other launchers, not just Windows', () => {
    for (const name of ['run.command', 'Foo.app', 'launch.desktop', 'App.AppImage', 'installer.run']) {
      expect(isDangerousExecutableFile(name)).toBe(true)
    }
  })

  it('still flags when a trailing dot or space would slip past ShellExecute (#4843 review)', () => {
    // Windows strips trailing dots/spaces, so these still run update.js.
    expect(isDangerousExecutableFile('update.js.')).toBe(true)
    expect(isDangerousExecutableFile('update.js ')).toBe(true)
    expect(isDangerousExecutableFile('payload.exe...')).toBe(true)
    expect(isDangerousExecutableFile('payload.bat  ')).toBe(true)
  })

  it('does not misflag a safe file that merely ends in a dot/space', () => {
    expect(isDangerousExecutableFile('note.md.')).toBe(false)
    expect(isDangerousExecutableFile('photo.png ')).toBe(false)
  })

  it('does not flag documents, images or markdown', () => {
    for (const name of ['note.md', 'photo.png', 'data.json', 'readme.txt', 'archive.zip', 'index.html']) {
      expect(isDangerousExecutableFile(name)).toBe(false)
    }
  })

  it('does not flag a file with no extension or an empty input', () => {
    expect(isDangerousExecutableFile('Makefile')).toBe(false)
    expect(isDangerousExecutableFile('')).toBe(false)
  })
})

it.each(['url', 'chm', 'diagcab', 'appref-ms', 'settingcontent-ms', 'library-ms', 'searchConnector-ms', 'msix', 'msixbundle', 'sh', 'py', 'rb'])(
  'requires confirmation for %s', ext => {
    expect(isDangerousExecutableFile('local.' + ext)).toBe(true)
  }
)
