import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app, net } from 'electron'
import { APP_NAME, GITHUB_REPO_SLUG } from '@shared/brand'

// In-place updates: download the release archive, verify it, unpack it into a
// temporary directory, then hand the swap to the script bundled in that same
// archive. The app only orchestrates; the script owns replace-and-restart so
// the running executable is never written while it is locked.

const PROGRESS_INTERVAL_MS = 200
const ASSET_ROOT = `https://github.com/${GITHUB_REPO_SLUG}/releases/download`
const CHECKSUM_ASSET = 'SHA256SUMS.txt'

// A fresh directory for every download attempt: a locked leftover from a
// previous attempt must never make the next download fail.
export const createUpdateAttemptDirectory = async(parent: string): Promise<string> => {
  await fs.mkdir(parent, { recursive: true })
  return fs.mkdtemp(path.join(parent, 'attempt-'))
}

// Local filesystem failures are not connectivity problems. Keeping them apart
// avoids telling the user to check their network when a file is simply locked.
export const isLocalFileError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ||
    code === 'ENOTEMPTY' || code === 'EEXIST'
}

export interface DownloadProgress {
  transferred: number
  total: number
  bytesPerSecond: number
}

export type ApplyMode = 'dir' | 'app'

export interface InstallTarget {
  target: string
  launch: string
  mode: ApplyMode
}

export interface ReleaseAsset {
  name: string
  url: string
}

export const releaseAssetName = (version: string): string | null => {
  if (process.platform === 'win32')
    return process.arch === 'x64' ? `autumnmark-win-x64-${version}.zip` : null
  if (process.platform === 'darwin')
    return process.arch === 'arm64' ? `autumnmark-mac-arm64-${version}.zip` : null
  return null
}

export const resolveReleaseAssets = (version: string): ReleaseAsset[] => {
  const name = releaseAssetName(version)
  if (!name) return []
  return [
    { name, url: `${ASSET_ROOT}/v${version}/${encodeURIComponent(name)}` },
    { name: CHECKSUM_ASSET, url: `${ASSET_ROOT}/v${version}/${CHECKSUM_ASSET}` }
  ]
}

export const parseChecksums = (text: string): Map<string, string> => {
  const sums = new Map<string, string>()
  for (const line of text.split('\n')) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (match) sums.set(match[2].trim(), match[1].toLowerCase())
  }
  return sums
}

const hashFile = (file: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const input = createReadStream(file)
    input.on('error', reject)
    input.on('data', chunk => hash.update(chunk))
    input.on('end', () => resolve(hash.digest('hex')))
  })

export const verifyChecksum = async(file: string, expected: string): Promise<void> => {
  const actual = await hashFile(file)
  if (actual !== expected.toLowerCase())
    throw new Error('Downloaded archive does not match its checksum')
}

export const downloadFile = async(
  url: string,
  destination: string,
  onProgress: (progress: DownloadProgress) => void,
  signal: AbortSignal
): Promise<void> => {
  // Downloads must follow the same proxy configuration as the check.
  const response = await net.fetch(url, {
    signal,
    headers: {
      Accept: 'application/octet-stream',
      'User-Agent': `${APP_NAME}/${app.getVersion()}`
    }
  })
  if (!response.ok || !response.body)
    throw new Error(`Download failed with status ${response.status}`)

  const total = Number(response.headers.get('content-length') ?? 0)
  const startedAt = Date.now()
  let transferred = 0
  let lastEmit = 0
  const source = Readable.fromWeb(response.body as never)
  source.on('data', (chunk: Buffer) => {
    transferred += chunk.length
    const now = Date.now()
    if (now - lastEmit < PROGRESS_INTERVAL_MS) return
    lastEmit = now
    const seconds = Math.max((now - startedAt) / 1000, 0.001)
    onProgress({ transferred, total, bytesPerSecond: Math.round(transferred / seconds) })
  })
  await pipeline(source, createWriteStream(destination), { signal })
  onProgress({ transferred, total: total || transferred, bytesPerSecond: 0 })
}

const run = (command: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: 'ignore' })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)))
  })

const quoteForPowerShell = (value: string): string => value.replace(/'/g, "''")

export const extractArchive = async(archive: string, destination: string): Promise<void> => {
  await fs.mkdir(destination, { recursive: true })
  if (process.platform === 'darwin') {
    await run('ditto', ['-x', '-k', archive, destination])
    return
  }
  if (process.platform === 'win32') {
    const script = `Expand-Archive -LiteralPath '${quoteForPowerShell(archive)}' -DestinationPath '${quoteForPowerShell(destination)}' -Force`
    await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script])
    return
  }
  throw new Error('No archive to extract on this platform')
}

export const resolveInstallTarget = (): InstallTarget => {
  if (process.platform === 'win32') {
    const launch = app.getPath('exe')
    return { target: path.dirname(launch), launch, mode: 'dir' }
  }
  if (process.platform === 'darwin') {
    // …/AutumnMark+.app/Contents/Resources/app.asar → …/AutumnMark+.app
    const bundle = path.resolve(app.getAppPath(), '../../..')
    return { target: bundle, launch: bundle, mode: 'app' }
  }
  throw new Error('In-place updates are only supported on Windows and macOS')
}

export const stagedBundlePath = async(staging: string): Promise<string> => {
  const entries = await fs.readdir(staging, { withFileTypes: true })
  const bundle = entries.find(entry => entry.isDirectory() && entry.name.endsWith('.app'))
  if (!bundle) throw new Error('The update archive has no application bundle')
  return path.join(staging, bundle.name)
}

// The swap script travels with the archive, so the version being installed
// decides how it replaces the previous one. A fallback to the running
// version's script keeps older staged packages usable.
export const resolveApplyScript = async(staging: string, bundle: string | null): Promise<string> => {
  const name = process.platform === 'win32' ? 'apply-update.ps1' : 'apply-update.sh'
  const staged = bundle
    ? path.join(bundle, 'Contents', 'Resources', 'update', name)
    : path.join(staging, 'resources', 'update', name)
  try {
    await fs.access(staged)
    return staged
  } catch {
    const installed = path.join(process.resourcesPath, 'update', name)
    await fs.access(installed)
    return installed
  }
}

const needsElevation = async(target: string): Promise<boolean> => {
  const parent = path.dirname(target)
  try {
    if (process.platform === 'win32') {
      // fs.access does not check Windows ACLs. The swap writes to the install
      // directory and creates a backup beside it, so probe both locations.
      for (const directory of [target, parent]) {
        const probe = await fs.mkdtemp(path.join(directory, '.autumnmark-write-'))
        await fs.rmdir(probe)
      }
    } else {
      await fs.access(parent, fs.constants.W_OK)
    }
    return false
  } catch {
    return true
  }
}

const hasLegacyMachineAssociation = async(target: string): Promise<boolean> => {
  const command = `"${path.join(target, 'autumnmark-editor.exe')}" "%1"`
  const probe = [
    "$key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('Software\\Classes\\AutumnMark.Document\\shell\\open\\command')",
    `if ($key -and [string]::Equals($key.GetValue(''), '${quoteForPowerShell(command)}', [StringComparison]::OrdinalIgnoreCase)) { exit 0 }`,
    'exit 1'
  ].join('; ')
  try {
    await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', probe])
    return true
  } catch {
    return false
  }
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

const spawnDetached = async(command: string, args: string[]): Promise<void> => {
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
}

export interface ApplyRequest {
  script: string
  source: string
  target: string
  launch: string
  mode: ApplyMode
  cleanup: string
  logPath: string
}

export const launchApplyScript = async(request: ApplyRequest): Promise<{ elevated: boolean }> => {
  const filesystemNeedsElevation = await needsElevation(request.target)

  if (process.platform === 'win32') {
    // A custom install directory can be writable even when NSIS used HKLM.
    const elevated = filesystemNeedsElevation || await hasLegacyMachineAssociation(request.target)
    const inner = [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', `"${request.script}"`,
      '-ParentPid', String(process.pid),
      '-Source', `"${request.source}"`,
      '-Target', `"${request.target}"`,
      '-Launch', `"${request.launch}"`,
      '-LogPath', `"${request.logPath}"`,
      '-Cleanup', `"${request.cleanup}"`
    ].join(' ')
    // Launch through a short-lived, attached launcher that asks Windows to
    // start the real updater as a separate process. A detached PowerShell
    // started directly by Node can exit before its -File script is read on
    // some Windows setups, which leaves the update silently unapplied.
    // `Start-Process` hands the script to Windows itself, so it survives the
    // app quitting even though the launcher is not detached.
    const start = elevated ? '-Verb RunAs' : '-WindowStyle Hidden'
    const launcher = `Start-Process -FilePath 'powershell.exe' -ArgumentList '${quoteForPowerShell(inner)}' ${start} -ErrorAction Stop`
    await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', launcher])
    return { elevated }
  }

  const args = [
    '--pid', String(process.pid),
    '--source', request.source,
    '--target', request.target,
    '--launch', request.launch,
    '--mode', request.mode,
    '--log', request.logPath,
    '--cleanup', request.cleanup
  ]
  if (filesystemNeedsElevation) {
    // Return the authorization result while the helper waits for the caller to exit.
    const command = `/usr/bin/nohup /bin/bash ${[request.script, ...args].map(shellQuote).join(' ')} </dev/null >/dev/null 2>&1 &`
    await run('osascript', ['-e', `do shell script ${JSON.stringify(command)} with administrator privileges`])
    return { elevated: true }
  }
  await spawnDetached('/bin/bash', [request.script, ...args])
  return { elevated: false }
}
