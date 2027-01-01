import type { Stats } from 'fs'
import path from 'path'
import fsPromises from 'fs/promises'
import log from 'electron-log'
import chokidar, { type FSWatcher } from 'chokidar'
import { hasMarkdownExtension, checkPathExcludePattern, sameResolvedPath } from 'common/filesystem/paths'
import { getUniqueId } from '../utils'
import { loadMarkdownFile } from '../filesystem/markdown'
import { isOsx } from '../config'
import type { BrowserWindow } from 'electron'
import type { LineEnding } from '@shared/types/files'
import type Preference from '../preferences'
import type { ProjectRootWatch, ProjectTreeEvent } from '@shared/types/project'
import { LARGE_FILE_PAGE_BYTES, LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES } from '@shared/largeFile'
import { probeLargeMarkdown } from './largeFile'
export interface FileWatchChange {
  type: string
  change: {
    pathname: string
    data?: Awaited<ReturnType<typeof loadMarkdownFile>>
    buffer?: NonNullable<Awaited<ReturnType<typeof probeLargeMarkdown>>>
  }
}

type WatchEmit = (channel: string, payload: unknown) => void

// TODO(refactor): Please see GH#1035.

export const WATCHER_STABILITY_THRESHOLD = 1000
export const WATCHER_STABILITY_POLL_INTERVAL = 150

const EVENT_NAME = {
  dir: 'mt::update-object-tree' as const,
  file: 'mt::update-file' as const
}

type WatchType = 'dir' | 'file'

export const isUncPath = (pathname: string): boolean =>
  /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(pathname)

interface WatcherEntry {
  win: BrowserWindow
  watcher: FSWatcher
  pathname: string
  type: WatchType
  close: () => void
  reportMissing: () => void
}

const readSequences = new WeakMap<BrowserWindow, Map<string, number>>()
const nextRead = (win: BrowserWindow, pathname: string, type: WatchType): number => {
  const key = `${type}:${pathname}`
  let sequences = readSequences.get(win)
  if (!sequences) {
    sequences = new Map()
    readSequences.set(win, sequences)
  }
  const sequence = (sequences.get(key) ?? 0) + 1
  sequences.set(key, sequence)
  return sequence
}
const isLatestRead = (
  win: BrowserWindow,
  pathname: string,
  type: WatchType,
  sequence: number
): boolean => readSequences.get(win)?.get(`${type}:${pathname}`) === sequence

const add = async(
  win: BrowserWindow,
  pathname: string,
  type: WatchType,
  endOfLine: LineEnding,
  autoGuessEncoding: boolean,
  trimTrailingNewline: number,
  autoNormalizeLineEndings: boolean,
  minimumBufferBytes: number,
  emit: WatchEmit,
  stats?: Stats
): Promise<void> => {
  const sequence = nextRead(win, pathname, type)
  const info = stats ?? await fsPromises.stat(pathname)
  const birthTime = info.birthtime
  const mtimeMs = info.mtimeMs
  const isMarkdown = hasMarkdownExtension(pathname)
  const file: {
    pathname: string
    name: string
    isFile: boolean
    isDirectory: boolean
    birthTime: Date
    mtimeMs: number
    isMarkdown: boolean
    data?: Awaited<ReturnType<typeof loadMarkdownFile>>
    buffer?: NonNullable<Awaited<ReturnType<typeof probeLargeMarkdown>>>
  } = {
    pathname,
    name: path.basename(pathname),
    isFile: true,
    isDirectory: false,
    birthTime,
    mtimeMs,
    isMarkdown
  }
  if (type === 'file') {
    try {
      file.buffer = isMarkdown ? (await probeLargeMarkdown(pathname, false, autoGuessEncoding, minimumBufferBytes)) ?? undefined : undefined
      if (!file.buffer)
        file.data = await loadMarkdownFile(pathname, endOfLine, autoGuessEncoding, trimTrailingNewline, autoNormalizeLineEndings)
    } catch (err) {
      emit('mt::show-notification', {
        title: 'Watcher I/O error',
        type: 'error',
        message: err instanceof Error ? err.message : String(err)
      })
      return
    }
  }
  if (!isLatestRead(win, pathname, type, sequence)) return
  emit(EVENT_NAME[type], { type: 'add', change: file })
}

const unlink = (win: BrowserWindow, pathname: string, type: WatchType, emit: WatchEmit): void => {
  nextRead(win, pathname, type)
  const file = { pathname }
  emit(EVENT_NAME[type], {
    type: 'unlink',
    change: file
  })
}

const change = async(
  win: BrowserWindow,
  pathname: string,
  type: WatchType,
  endOfLine: LineEnding,
  autoGuessEncoding: boolean,
  trimTrailingNewline: number,
  autoNormalizeLineEndings: boolean,
  minimumBufferBytes: number,
  emit: WatchEmit,
  stats?: Stats
): Promise<void> => {
  const sequence = nextRead(win, pathname, type)
  if (type === 'dir') {
    // Only send mtimeMs so the sidebar can re-sort; skip loading file content.
    try {
      const info = stats ?? await fsPromises.stat(pathname)
      emit('mt::update-object-tree', {
        type: 'change',
        change: { pathname, mtimeMs: info.mtimeMs }
      })
    } catch {
      // File may have been deleted between the event and the stat; ignore.
    }
    return
  }

  const isMarkdown = hasMarkdownExtension(pathname)
  if (type === 'file' || isMarkdown) {
    try {
      const info = stats ?? await fsPromises.stat(pathname)
      const buffer = isMarkdown ? (await probeLargeMarkdown(pathname, false, autoGuessEncoding, minimumBufferBytes)) ?? undefined : undefined
      const data = buffer
        ? undefined
        : await loadMarkdownFile(pathname, endOfLine, autoGuessEncoding, trimTrailingNewline, autoNormalizeLineEndings)
      const file = { pathname, data, buffer, mtimeMs: info.mtimeMs }
      if (!isLatestRead(win, pathname, type, sequence)) return
      emit('mt::update-file', {
        type: 'change',
        change: file
      })
    } catch (err) {
      if (type === 'file') {
        emit('mt::show-notification', {
          title: 'Watcher I/O error',
          type: 'error',
          message: err instanceof Error ? err.message : String(err)
        })
      }
    }
  }
}

const addDir = (win: BrowserWindow, pathname: string, type: WatchType, emit: WatchEmit): void => {
  if (type === 'file') return

  const directory = {
    pathname,
    name: path.basename(pathname),
    isCollapsed: true,
    isDirectory: true,
    isFile: false,
    isMarkdown: false,
    folders: [],
    files: []
  }

  emit('mt::update-object-tree', {
    type: 'addDir',
    change: directory
  })
}

const unlinkDir = (win: BrowserWindow, pathname: string, type: WatchType, emit: WatchEmit): void => {
  if (type === 'file') return

  const directory = { pathname }
  emit('mt::update-object-tree', {
    type: 'unlinkDir',
    change: directory
  })
}

class Watcher {
  private _preferences: Preference
  private _excludePatterns: readonly string[]
  private readonly _savedHashes = new Map<number, Map<string, string>>()
  private readonly _fileDeletionBarriers = new Set<{ windowId: number; pathnames: readonly string[] }>()
  watchers: Record<string, WatcherEntry>

  constructor(
    preferences: Preference,
    private readonly _onFileChange?: (win: BrowserWindow, change: FileWatchChange, isCurrent?: () => boolean) => void
  ) {
    this._preferences = preferences
    this._excludePatterns = preferences.getItem<readonly string[]>('treePathExcludePatterns')
    this.watchers = {}
  }

  refreshExcludePatterns(): void {
    this._excludePatterns = this._preferences.getItem<readonly string[]>('treePathExcludePatterns')
  }

  /** Suppresses rename unlinks until watches rebind; failed moves recheck disk before reporting missing files. */
  async withIgnoredFileDeletions(
    win: BrowserWindow,
    pathnames: readonly string[],
    operation: () => Promise<void>
  ): Promise<void> {
    const barrier = { windowId: win.id, pathnames }
    let failed = false
    this._fileDeletionBarriers.add(barrier)
    try {
      await operation()
    } catch (error) {
      failed = true
      throw error
    } finally {
      this._fileDeletionBarriers.delete(barrier)
      if (failed) await this._reportMissingFiles(win, pathnames)
    }
  }

  private async _reportMissingFiles(win: BrowserWindow, pathnames: readonly string[]): Promise<void> {
    const files = Object.values(this.watchers).filter(entry => entry.win.id === win.id && entry.type === 'file' &&
      pathnames.some(pathname => sameResolvedPath(pathname, entry.pathname)))
    for (const file of files) {
      try {
        await fsPromises.stat(file.pathname)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') file.reportMissing()
        else log.warn('Could not reconcile file after a failed move:', error)
      }
    }
  }

  watch(win: BrowserWindow, watchPath: string, type: WatchType = 'dir', context?: ProjectRootWatch, buffered?: boolean): () => void {
    // Keep an open tab's storage mode when another editor resizes its file.
    const minimumBufferBytes = buffered === undefined ? LARGE_FILE_PAGE_BYTES : buffered ? 0 : LARGE_FILE_UNBUFFERED_OPEN_MAX_BYTES + 1
    const usePolling =
      isOsx || isUncPath(watchPath) ? true : this._preferences.getItem<boolean>('watcherUsePolling')

    const id = getUniqueId()

    const watcher = chokidar.watch(watchPath, {
      ignored: type === 'file' ? undefined : (pathname: string, fileInfo?: { isDirectory: () => boolean }) => {
        if (!fileInfo) {
          return /(?:^|[/\\])(?:node_modules|(?:.+\.asar))/.test(pathname)
        }

        if (/(?:^|[/\\])(?:node_modules|(?:.+\.asar))/.test(pathname)) {
          return true
        }

        if (checkPathExcludePattern(pathname, this._excludePatterns)) {
          return true
        }
        if (fileInfo.isDirectory()) {
          return false
        }
        return !hasMarkdownExtension(pathname)
      },
      ignoreInitial: type === 'file',
      persistent: true,
      ignorePermissionErrors: !context,

      depth: type === 'file' ? (isOsx ? 1 : 0) : undefined,

      // Defer events until writes settle only for the file watcher, which
      // reloads file CONTENT on change and would otherwise read a partial file
      // (GH#1043). The directory watcher just lists nodes and re-sorts by mtime,
      // so deferring its `add` events only made new files appear in the sidebar
      // ~1s late (GH#3955).
      ...(type === 'file'
        ? {
          awaitWriteFinish: {
            stabilityThreshold: WATCHER_STABILITY_THRESHOLD,
            pollInterval: WATCHER_STABILITY_POLL_INTERVAL
          }
        }
        : {}),

      usePolling
      // chokidar's `ignored` callback signature varies between versions; this options
      // bag works at runtime but defies the bundled type.
    } as unknown as Parameters<typeof chokidar.watch>[1])

    let disposed = false
    let failed = false
    let pending: Promise<void> | undefined
    let batch: ProjectTreeEvent[] = []
    let timer: NodeJS.Timeout | undefined
    const flush = () => {
      clearTimeout(timer)
      timer = undefined
      const events = batch
      batch = []
      if (!events.length || disposed || win.isDestroyed?.()) return
      win.webContents.send('mt::update-object-tree', events.length === 1 ? events[0] : events)
    }
    const emit: WatchEmit = (channel, payload) => {
      if (disposed || win.isDestroyed?.()) return
      if (channel === 'mt::update-file') {
        const event = payload as FileWatchChange
        const movingDeletion = event.type === 'unlink' && [...this._fileDeletionBarriers].some(
          barrier => barrier.windowId === win.id && barrier.pathnames.some(
            pathname => sameResolvedPath(pathname, event.change.pathname)
          )
        )
        if (movingDeletion) return
        if (this._isOwnSave(win.id, event)) return
        this._onFileChange?.(win, event)
      }
      if (channel !== 'mt::update-object-tree' || !context) {
        win.webContents.send(channel, payload)
        return
      }
      const event = payload as Pick<ProjectTreeEvent, 'type' | 'change'>
      batch.push({ ...event, rootKey: context.rootKey, watchToken: context.watchToken })
      if (batch.length >= 200 || event.type === 'unlink' || event.type === 'unlinkDir') flush()
      else if (!timer) timer = setTimeout(flush, 20)
    }
    // A missing stat must not let a later unlink or the ready signal overtake the add.
    const ordered = (task: () => void | Promise<void>) => {
      if (disposed) return
      const result = pending ? pending.then(() => {
        if (!disposed) return task()
      }) : task()
      if (!result) return
      const tail = result.catch(error => {
        if (!disposed) log.warn('Directory event could not be read:', error)
      })
      pending = tail
      void tail.then(() => {
        if (pending === tail) pending = undefined
      })
    }
    let enospcReached = false

    const handleFileEvent = (pathname: string, event: 'add' | 'change', stats?: Stats): void => {
      if (disposed) return
      if (type === 'file') {
        if (!sameResolvedPath(watchPath, pathname)) return
        if (this._onFileChange) {
          const sequence = nextRead(win, pathname, type)
          this._onFileChange(win, { type: event, change: { pathname } },
            () => !disposed && !win.isDestroyed?.() && isLatestRead(win, pathname, type, sequence))
          return
        }
        const { autoGuessEncoding = true, trimTrailingNewline = 2, autoNormalizeLineEndings = false } = this._preferences.getAll()
        ordered(() => (event === 'add' ? add : change)(win, pathname, type,
          this._preferences.getPreferredEol() as LineEnding,
          autoGuessEncoding, trimTrailingNewline, autoNormalizeLineEndings, minimumBufferBytes, emit, stats))
        return
      }
      const publish = (info: Stats) => {
        if (event === 'add') {
          if (!hasMarkdownExtension(pathname)) return
          emit('mt::update-object-tree', {
            type: 'add',
            change: {
              pathname,
              name: path.basename(pathname),
              isFile: true,
              isDirectory: false,
              birthTime: info.birthtime,
              mtimeMs: info.mtimeMs,
              isMarkdown: true
            }
          })
        } else {
          emit('mt::update-object-tree', { type: 'change', change: { pathname, mtimeMs: info.mtimeMs } })
        }
      }
      ordered(() => {
        if (stats) publish(stats)
        else return fsPromises.stat(pathname).then(publish)
      })
    }
    watcher
      .on('add', (pathname: string, stats?: Stats) => handleFileEvent(pathname, 'add', stats))
      .on('change', (pathname: string, stats?: Stats) => handleFileEvent(pathname, 'change', stats))
      .on('unlink', (pathname: string) => {
        if (type === 'dir' || sameResolvedPath(watchPath, pathname)) ordered(() => unlink(win, pathname, type, emit))
      })
      .on('addDir', (pathname: string) => ordered(() => addDir(win, pathname, type, emit)))
      .on('unlinkDir', (pathname: string) => ordered(() => {
        unlinkDir(win, pathname, type, emit)
        if (sameResolvedPath(pathname, watchPath)) {
          failed = true
          context?.onStatus('unavailable')
        }
      }))
      .on('ready', () => ordered(() => {
        flush()
        if (!failed) context?.onStatus('ready')
      }))
      .on('raw', (event: string, subpath: string, details: unknown) => {
        if (globalThis.MARKTEXT_DEBUG_VERBOSE >= 3) {
          console.log('watcher: ', event, subpath, details)
        }

      })
      .on('error', (error: unknown) => {
        if (disposed) return
        failed = true
        context?.onStatus('unavailable', error instanceof Error ? error.message : String(error))
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === 'ENOSPC') {
          if (!enospcReached) {
            enospcReached = true
            log.warn('inotify limit reached: Too many file descriptors are opened.')

            win.webContents.send('mt::show-notification', {
              title: 'inotify limit reached',
              type: 'warning',
              message:
                'Cannot watch all files and file changes because too many file descriptors are opened.'
            })
          }
        } else {
          log.error('Error while watching files:', error)
        }
      })

    const closeFn = (): void => {
      disposed = true
      clearTimeout(timer)
      batch = []
      if (this.watchers[id]) {
        delete this.watchers[id]
      }
      watcher.close()
    }

    this.watchers[id] = {
      win,
      watcher,
      pathname: watchPath,
      type,
      close: closeFn,
      reportMissing: () => unlink(win, watchPath, type, emit)
    }

    return closeFn
  }

  unwatch(win: BrowserWindow, watchPath: string, type: WatchType = 'dir'): void {
    if (type === 'file') this._savedHashes.get(win.id)?.delete(watchPath)
    for (const id of Object.keys(this.watchers)) {
      const w = this.watchers[id]
      if (w.win === win && sameResolvedPath(w.pathname, watchPath) && w.type === type) {
        if (type === 'file' && w.pathname !== watchPath) this._savedHashes.get(win.id)?.delete(w.pathname)
        w.close()
        break
      }
    }
  }

  unwatchByWindowId(windowId: number): void {
    this._savedHashes.delete(windowId)
    for (const entry of Object.values(this.watchers)) {
      if (entry.win.id === windowId) entry.close()
    }
  }

  close(): void {
    Object.keys(this.watchers).forEach((id) => this.watchers[id].close())
    this.watchers = {}
    this._savedHashes.clear()
  }

  recordFileSave(windowId: number, pathname: string, rawSha256: string): void {
    let hashes = this._savedHashes.get(windowId)
    if (!hashes) {
      hashes = new Map()
      this._savedHashes.set(windowId, hashes)
    }
    hashes.set(pathname, rawSha256)
  }

  private _isOwnSave(windowId: number, { change }: FileWatchChange): boolean {
    const hashes = this._savedHashes.get(windowId)
    const savedHash = hashes?.get(change.pathname)
    hashes?.delete(change.pathname)
    const baseline = change.data?.rawBaseline
    // A single stabilized event can include both our write and an external edit.
    return savedHash !== undefined && baseline?.exists === true && baseline.rawSha256 === savedHash
  }
}

export default Watcher
