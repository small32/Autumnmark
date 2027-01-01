import fs from 'fs'
import path from 'path'
import { filter } from 'fuzzaldrin'
import log from 'electron-log'
import { isDirectory, isFile } from 'common/filesystem'
import { IMAGE_EXTENSIONS } from 'common/filesystem/paths'
import { BLACK_LIST } from '../config'

interface DirOrImageEntry {
  file: string
  type: string
}

const MAX_DIRECTORIES = 32
let generation = 0
const entries = new WeakMap<fs.FSWatcher, DirOrImageEntry[]>()
export const watchers = new Map<string, fs.FSWatcher>()
const IMAGE_REG = new RegExp('(' + IMAGE_EXTENSIONS.join('|') + ')$', 'i')

function listImages(files: string[], directory: string): DirOrImageEntry[] {
  const items: DirOrImageEntry[] = []
  for (const file of files) {
    if ((BLACK_LIST as readonly string[]).includes(file)) continue
    const fullPath = path.join(directory, file)
    if (isDirectory(fullPath)) items.push({ file, type: 'directory' })
    else if (IMAGE_REG.test(file) && isFile(fullPath)) items.push({ file, type: 'image' })
  }
  return items
}

function forget(directory: string, watcher: fs.FSWatcher): void {
  if (watchers.get(directory) !== watcher) return
  watchers.delete(directory)
  entries.delete(watcher)
  watcher.close()
}

export function closeImagePathWatchers(): void {
  generation++
  for (const [directory, watcher] of watchers) forget(directory, watcher)
}

function watchDirectory(directory: string, items: DirOrImageEntry[]): void {
  if (watchers.has(directory)) return
  try {
    const watcher = fs.watch(directory, eventType => {
      if (eventType !== 'rename') return
      fs.readdir(directory, (err, files) => {
        // A slow network read can outlive eviction or a new watch on the same path.
        if (watchers.get(directory) !== watcher) return
        if (err) {
          forget(directory, watcher)
          return
        }
        entries.set(watcher, listImages(files, directory))
      })
    })
    watcher.on('error', err => {
      log.error('imagePathAutoComplement::watchDirectory:', err)
      forget(directory, watcher)
    })
    watcher.once('close', () => {
      if (watchers.get(directory) === watcher) watchers.delete(directory)
    })
    if (watchers.size >= MAX_DIRECTORIES) {
      const oldest = watchers.entries().next().value
      if (oldest) forget(...oldest)
    }
    entries.set(watcher, items)
    watchers.set(directory, watcher)
  } catch (err) {
    // UNC and WSL paths can be readable but unwatchable. Return the results without caching them.
    log.error('imagePathAutoComplement::watchDirectory:', err)
  }
}

export async function searchFilesAndDir(directory: string, key: string): Promise<DirOrImageEntry[]> {
  const watcher = watchers.get(directory)
  const cached = watcher && entries.get(watcher)
  if (watcher && cached) {
    watchers.delete(directory)
    watchers.set(directory, watcher)
    return filter(cached, key, { key: 'file' })
  }
  const started = generation
  const files = await fs.promises.readdir(directory)
  const items = listImages(files, directory)
  if (started === generation) watchDirectory(directory, items)
  return filter(items, key, { key: 'file' })
}
