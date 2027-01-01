import fs from 'fs'
import path from 'path'
import { isFile, isFile2, isSymbolicLink } from './index'
import { isCodePath } from '@shared/sourceView'
import { minimatch } from 'minimatch'

export const MARKDOWN_EXTENSIONS: readonly string[] = Object.freeze([
  'markdown',
  'mdown',
  'mmd',
  'mkdn',
  'md',
  'mkd',
  'mdwn',
  'mdtxt',
  'mdtext',
  'mdx',
  'text',
  'txt'
])

export const MARKDOWN_INCLUSIONS: readonly string[] = Object.freeze(
  MARKDOWN_EXTENSIONS.map((x) => '*.' + x)
)

export const IMAGE_EXTENSIONS: readonly string[] = Object.freeze([
  'jpeg',
  'jpg',
  'png',
  'gif',
  'svg',
  'webp'
])

// Extensions the OS shell will execute rather than open in an application.
// Opening one of these via shell.openPath runs code, so a markdown link
// pointing at a co-located script/executable must be confirmed first (#3575).
// The vulnerable path is cross-platform, so the list also covers launchers
// users may keep alongside their documents.
export const DANGEROUS_EXECUTABLE_EXTENSIONS: readonly string[] = Object.freeze([
  // Windows — native executables, installers and control-panel items
  'exe',
  'com',
  'scr',
  'pif',
  'cpl',
  'msi',
  'msp',
  'msc',
  'gadget',
  'application',
  'url', 'chm', 'diagcab', 'appref-ms', 'settingcontent-ms', 'library-ms', 'searchconnector-ms',
  'msix', 'msixbundle', 'appx', 'appxbundle', 'sh', 'bash', 'zsh', 'py', 'rb',
  // Windows — shell / batch
  'bat',
  'cmd',
  // Windows Script Host
  'js',
  'jse',
  'vbs',
  'vbe',
  'wsf',
  'wsh',
  'ws',
  'wsc',
  'hta',
  // PowerShell
  'ps1',
  'ps1xml',
  'ps2',
  'ps2xml',
  'psc1',
  'psc2',
  'psd1',
  'psm1',
  // Windows — shortcuts, registry and JVM launchers
  'lnk',
  'inf',
  'reg',
  'scf',
  'jar',
  'jnlp',
  // macOS — Terminal scripts and app bundles
  'command',
  'app',
  // Desktop entries and self-contained executables
  'desktop',
  'appimage',
  'run'
])

/**
 * Returns true if the path's extension is one the OS will execute as code
 * (script or binary), so opening it warrants a confirmation prompt.
 */
export const isDangerousExecutableFile = (filepath: string): boolean => {
  if (!filepath || typeof filepath !== 'string') return false
  // Windows strips trailing dots/spaces during ShellExecute canonicalization,
  // so `update.js.` / `<./update.js >` still run `update.js` — strip them
  // before reading the extension or the guard is trivially bypassed.
  let candidate = filepath.replace(/[ .]+$/, '')
  // NTFS alternate data streams: `evil.exe::$DATA` addresses a stream of the
  // executable itself, so the effective extension is the base file's. Only a
  // colon inside the last path component is a stream separator, so URLs and
  // drive letters (`http://…/e.exe`, `C:\…`) keep their real extension.
  const lastSep = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\'))
  let lastComponent = candidate.slice(lastSep + 1)
  // `C:evil.exe` is a drive-relative path, not an NTFS stream. Truncating at
  // the colon used to leave just `C`, hiding the executable extension. Keep
  // the file part before applying the stream rule below.
  if (/^[A-Za-z]:/.test(lastComponent)) {
    candidate = candidate.slice(0, lastSep + 1) + lastComponent.slice(2)
    lastComponent = lastComponent.slice(2)
  }
  const colon = lastComponent.indexOf(':')
  if (colon !== -1) candidate = candidate.slice(0, lastSep + 1 + colon)
  const ext = path.extname(candidate).slice(1).toLowerCase()
  return !!ext && DANGEROUS_EXECUTABLE_EXTENSIONS.includes(ext)
}

export const isNetworkOrDevicePath = (pathname: string): boolean =>
  /^[\\/]{2}|^[\\/]\?\?[\\/]/.test(pathname)

export const hasMarkdownExtension = (filename: string): boolean => {
  if (!filename || typeof filename !== 'string') return false
  return MARKDOWN_EXTENSIONS.some((ext) => filename.toLowerCase().endsWith(`.${ext}`))
}

export const isImageFile = (filepath: string): boolean => {
  const ext = path.extname(filepath).slice(1).toLowerCase()
  return !!ext && IMAGE_EXTENSIONS.includes(ext) && isFile(filepath)
}

function matchesFile(filepath: string, matches: (path: string) => boolean): boolean {
  if (!isFile2(filepath)) return false

  if (isSymbolicLink(filepath)) {
    const targetPath = path.resolve(path.dirname(filepath), fs.readlinkSync(filepath))
    return isFile(targetPath) && matches(targetPath)
  }
  return matches(filepath)
}

export const isMarkdownFile = (filepath: string): boolean => matchesFile(filepath, hasMarkdownExtension)

export const isCodeFile = (filepath: string): boolean => isCodePath(filepath) && matchesFile(filepath, isCodePath)

export const windowsPathCase = (pathname: string): string => {
  const normalized = path.normalize(pathname)
  try {
    const actual = fs.realpathSync.native(normalized)
    return actual.toLowerCase() === normalized.toLowerCase() ? actual : normalized
  } catch {
    return normalized
  }
}

export const sameResolvedPath = (a: string, b: string): boolean => {
  if (a === b) return true
  const left = path.resolve(a)
  const right = path.resolve(b)
  return left === right || (process.platform === 'win32' && left.toLowerCase() === right.toLowerCase() &&
    windowsPathCase(left) === windowsPathCase(right))
}

export const isSamePathSync = (
  pathA: string,
  pathB: string,
  isNormalized: boolean = false
): boolean => {
  if (!pathA || !pathB) return false
  const a = isNormalized ? pathA : path.normalize(pathA)
  const b = isNormalized ? pathB : path.normalize(pathB)
  if (a.length !== b.length) {
    return false
  } else if (a === b) {
    return true
  } else if (a.toLowerCase() === b.toLowerCase()) {
    if (process.platform === 'win32') return sameResolvedPath(a, b)
    try {
      const fiA = fs.statSync(a)
      const fiB = fs.statSync(b)
      return fiA.ino === fiB.ino
    } catch {
      // Ignore stat errors and fall through.
    }
  }
  return false
}

export const containsPath = (directory: string, pathname: string): boolean => {
  const relative = path.relative(directory, pathname)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false
  return process.platform !== 'win32' || sameResolvedPath(directory, path.resolve(pathname).slice(0, path.resolve(directory).length))
}

export const isChildOfDirectory = (dir: string, child: string): boolean => {
  if (!dir || !child) return false
  return !!path.relative(dir, child) && containsPath(dir, child)
}

export const checkPathExcludePattern = (pathname: string, patterns: readonly string[]): boolean => {
  if (!pathname || typeof pathname !== 'string') return false
  for (const pattern of patterns) {
    if (minimatch(pathname, pattern, { matchBase: true })) {
      return true
    }
  }
  return false
}
