import { realpathSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { containsPath } from 'common/filesystem/paths'

// #3955: newly created files appeared in the sidebar ~1s late because the
// directory watcher inherited chokidar's `awaitWriteFinish` (stabilityThreshold
// 1000ms), which defers `add`/`change` events until the file size settles. That
// protection (GH#1043) only matters for the file watcher, which reloads file
// CONTENT on change; the directory watcher just lists nodes and re-sorts by
// mtime. These tests pin that only the file watcher defers events.

const watchMock = vi.fn()
let lastWatcher: ReturnType<typeof fakeWatcher>

function fakeWatcher(): Record<string, ReturnType<typeof vi.fn>> {
  const w: Record<string, ReturnType<typeof vi.fn>> = {}
  w.on = vi.fn(() => w)
  w.close = vi.fn()
  w.add = vi.fn()
  w.unwatch = vi.fn()
  return w
}

vi.mock('chokidar', () => ({
  default: {
    watch: (...args: unknown[]) => {
      watchMock(...args)
      lastWatcher = fakeWatcher()
      return lastWatcher
    }
  }
}))

// Importing the watcher pulls in the markdown loader, whose encoding detection
// uses the native `ced` addon. Its bindings are built for Electron's ABI, not
// the plain-Node test runner, so stub it to keep this spec import-only.
vi.mock('ced', () => ({ default: () => 'UTF-8' }))

import Watcher, {
  WATCHER_STABILITY_THRESHOLD,
  WATCHER_STABILITY_POLL_INTERVAL,
  isUncPath
} from 'main_renderer/filesystem/watcher'

function optionsForLastWatch(): Record<string, unknown> {
  const calls = watchMock.mock.calls
  return calls[calls.length - 1][1] as Record<string, unknown>
}

describe('watcher awaitWriteFinish (#3955)', () => {
  let watcher: Watcher
  const win = { id: 1, webContents: { send: vi.fn() } }

  beforeEach(() => {
    watchMock.mockClear()
    const preferences = { getItem: vi.fn(() => false) }
    watcher = new Watcher(preferences as never)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([true, false])('matches Windows file events and unwatch with case sensitivity: %s', sensitive => {
    const changed = vi.fn()
    const single = new Watcher({ getItem: () => [] } as never, changed)
    const upper = path.resolve('A.md')
    const lower = path.resolve('a.md')
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    vi.spyOn(path, 'relative').mockReturnValue('')
    vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => sensitive ? p : lower) as typeof realpathSync.native)
    expect(containsPath(upper, lower)).toBe(!sensitive)
    single.watch(win as never, upper, 'file')
    const change = lastWatcher.on.mock.calls.find(call => call[0] === 'change')?.[1]
    change(lower)
    expect(changed).toHaveBeenCalledTimes(sensitive ? 0 : 1)
    single.unwatch(win as never, lower, 'file')
    expect(lastWatcher.close).toHaveBeenCalledTimes(sensitive ? 0 : 1)
    single.unwatch(win as never, upper, 'file')
    expect(lastWatcher.close).toHaveBeenCalledTimes(1)
  })

  it('shares one exclude list across paths and reloads it after a preference change', () => {
    const getItem = vi.fn((key: string) => key === 'treePathExcludePatterns' ? ['draft.md'] : false)
    const tree = new Watcher({ getItem } as never)
    tree.watch(win as never, '/project', 'dir')
    const ignored = optionsForLastWatch().ignored as (name: string, file: { isDirectory: () => boolean }) => boolean
    const file = { isDirectory: () => false }
    expect(ignored('/project/draft.md', file)).toBe(true)
    expect(ignored('/project/published.md', file)).toBe(false)
    expect(getItem.mock.calls.filter(([key]) => key === 'treePathExcludePatterns')).toHaveLength(1)
    getItem.mockReturnValueOnce(['published.md'])
    tree.refreshExcludePatterns()
    expect(ignored('/project/draft.md', file)).toBe(false)
    expect(ignored('/project/published.md', file)).toBe(true)
  })

  it('does not defer directory-tree events with awaitWriteFinish', () => {
    watcher.watch(win as never, '/project', 'dir')
    expect(optionsForLastWatch().awaitWriteFinish).toBeFalsy()
  })

  it('keeps awaitWriteFinish for the file watcher (GH#1043)', () => {
    watcher.watch(win as never, '/project/note.md', 'file')
    expect(optionsForLastWatch().awaitWriteFinish).toEqual({
      stabilityThreshold: WATCHER_STABILITY_THRESHOLD,
      pollInterval: WATCHER_STABILITY_POLL_INTERVAL
    })
  })

  it('reports only the explicit code file, including in hidden folders', () => {
    const changed = vi.fn()
    const single = new Watcher({ getItem: () => [] } as never, changed)
    const file = '/project/node_modules/pkg/index.ts'
    single.watch(win as never, file, 'file')
    expect(optionsForLastWatch().ignored).toBeUndefined()
    const trigger = (name: string, path: string) => lastWatcher.on.mock.calls.find(call => call[0] === name)?.[1](path)
    trigger('change', file)
    trigger('change', '/project/other.ts')
    trigger('add', '/project/other.ts')
    trigger('unlink', '/project/other.ts')
    trigger('unlink', file)
    expect(changed.mock.calls.map(call => call[1].type)).toEqual(['change', 'unlink'])
    single.watch(win as never, '/project', 'dir')
    const excluded = optionsForLastWatch().ignored as (path: string, stats: unknown) => boolean
    expect(excluded(file, { isDirectory: () => false })).toBe(true)
  })

  it('forces polling for UNC roots because fs.watch does not enumerate WSL shares reliably', () => {
    watcher.watch(win as never, '\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\project', 'dir')
    expect(optionsForLastWatch().usePolling).toBe(true)
  })

  it('detects both backslash and slash UNC paths', () => {
    expect(isUncPath('\\\\server\\share\\project')).toBe(true)
    expect(isUncPath('//server/share/project')).toBe(true)
    expect(isUncPath('C:\\project')).toBe(false)
    expect(isUncPath('/home/me/project')).toBe(false)
  })
})
