import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { closeImagePathWatchers, searchFilesAndDir, watchers } from 'main_renderer/utils/imagePathAutoComplement'

// `searchFilesAndDir` is a main-process helper backed by real Node `fs`:
// it reads a directory, keeps only sub-directories + image files, fuzzy
// filters by `key`, caches the result and starts an `fs.watch` watcher.
// Each test gets a fresh disposable temp dir so the module-level cache never
// crosses test boundaries, and every watcher is torn down afterwards.

const seedDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-img-ac-'))
  fs.writeFileSync(path.join(dir, 'a.png'), '')
  fs.writeFileSync(path.join(dir, 'b.jpg'), '')
  fs.writeFileSync(path.join(dir, 'notes.txt'), '')
  fs.mkdirSync(path.join(dir, 'images'))
  return dir
}

let tmpDirs: string[] = []

beforeEach(() => {
  tmpDirs = []
})

afterEach(() => {
  closeImagePathWatchers()
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('searchFilesAndDir', () => {
  it('returns image files as "image", sub-directories as "directory", and excludes non-image files', async() => {
    const dir = seedDir()
    tmpDirs.push(dir)

    const result = await searchFilesAndDir(dir, '')

    expect(result).toEqual(
      expect.arrayContaining([
        { file: 'a.png', type: 'image' },
        { file: 'b.jpg', type: 'image' },
        { file: 'images', type: 'directory' }
      ])
    )
    expect(result).toHaveLength(3)
    expect(result.some((e) => e.file === 'notes.txt')).toBe(false)
    expect(result.find((e) => e.file === 'images')?.type).toBe('directory')
  })

  it('starts watching the directory it scans', async() => {
    const dir = seedDir()
    tmpDirs.push(dir)

    await searchFilesAndDir(dir, '')

    expect(watchers.has(dir)).toBe(true)
  })

  it('fuzzy-filters entries by key (every match contains the typed character)', async() => {
    const dir = seedDir()
    tmpDirs.push(dir)

    const result = await searchFilesAndDir(dir, 'a')

    // fuzzaldrin matches every candidate whose name contains the subsequence
    // 'a': both "a.png" and "images" qualify, while "b.jpg" is dropped.
    expect(result.map((e) => e.file).sort()).toEqual(['a.png', 'images'])
  })

  it('narrows to a single image when the key is specific enough', async() => {
    const dir = seedDir()
    tmpDirs.push(dir)

    const result = await searchFilesAndDir(dir, 'a.p')

    expect(result).toEqual([{ file: 'a.png', type: 'image' }])
  })

  it('serves a repeated lookup of the same directory from the cache', async() => {
    const dir = seedDir()
    tmpDirs.push(dir)

    await searchFilesAndDir(dir, '')
    fs.writeFileSync(path.join(dir, 'c.gif'), '')

    const cached = await searchFilesAndDir(dir, '')

    expect(cached.map((e) => e.file).sort()).toEqual(['a.png', 'b.jpg', 'images'])
    expect(cached.some((e) => e.file === 'c.gif')).toBe(false)
  })

  it('closes the least recently used watch and reloads the directory when revisited', async() => {
    const root = seedDir()
    tmpDirs.push(root)
    const directories = Array.from({ length: 33 }, (_, i) => path.join(root, String(i)))
    for (const dir of directories) fs.mkdirSync(dir)
    for (const dir of directories.slice(0, 32)) await searchFilesAndDir(dir, '')
    const oldest = watchers.get(directories[1])
    if (!oldest) throw new Error('Missing initial directory watch')
    const close = vi.spyOn(oldest, 'close')
    await searchFilesAndDir(directories[0], '')
    await searchFilesAndDir(directories[32], '')
    expect(watchers.size).toBe(32)
    expect(watchers.has(directories[0])).toBe(true)
    expect(close).toHaveBeenCalledOnce()
    fs.writeFileSync(path.join(directories[1], 'fresh.png'), '')
    expect(await searchFilesAndDir(directories[1], '')).toEqual([{ file: 'fresh.png', type: 'image' }])
    const pending = searchFilesAndDir(root, '')
    closeImagePathWatchers()
    await pending
    expect(watchers.size).toBe(0)
  })

  it('rejects when the directory cannot be read', async() => {
    const missing = path.join(os.tmpdir(), 'mt-img-ac-does-not-exist-xyz')

    await expect(searchFilesAndDir(missing, '')).rejects.toBeTruthy()
  })

  it('still resolves when the directory cannot be watched (UNC/WSL paths, #3779)', async() => {
    const dir = seedDir()
    tmpDirs.push(dir)

    // fs.watch throws synchronously for unwatchable dirs (e.g. \\wsl.localhost
    // UNC paths on Windows -> EISDIR). This used to escape as an uncaught
    // exception -> "Unexpected error in the main process" dialog.
    const spy = vi.spyOn(fs, 'watch').mockImplementation(() => {
      throw Object.assign(new Error('EISDIR: illegal operation on a directory, watch'), {
        code: 'EISDIR'
      })
    })

    const result = await searchFilesAndDir(dir, '')

    expect(result.some((e) => e.file === 'a.png')).toBe(true)
    expect(watchers.has(dir)).toBe(false)

    fs.writeFileSync(path.join(dir, 'fresh.png'), '')
    expect(await searchFilesAndDir(dir, 'fresh')).toEqual([{ file: 'fresh.png', type: 'image' }])
    spy.mockRestore()
  })
})
