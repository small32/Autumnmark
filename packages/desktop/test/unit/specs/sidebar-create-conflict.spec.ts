import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// `@/store/project` reaches window.path (via @/config) and window.fileUtils at
// runtime. Stub the surfaces before the hoisted imports run.
vi.hoisted(() => {
  const w = globalThis as unknown as {
    window?: {
      path?: { sep: string; normalize: (p: string) => string; basename: (p: string) => string; dirname: (p: string) => string }
      fileUtils?: { hasMarkdownExtension: (n: string) => boolean }
      electron?: { ipcRenderer: { send: (...a: unknown[]) => void; on: (...a: unknown[]) => void } }
    }
  }
  w.window ??= {}
  w.window.path ??= { sep: '/', normalize: (p) => p, basename: (p) => p, dirname: (p) => p }
  w.window.fileUtils ??= {
    hasMarkdownExtension: (n: string) => n.endsWith('.md')
  }
  w.window.electron ??= { ipcRenderer: { send: () => {}, on: () => {} } }
})

vi.mock('@/services/notification', () => ({
  default: { notify: vi.fn(), name: 'notify' }
}))

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle } }))

import { useProjectStore } from '@/store/project'
import { registerFsHandlers } from 'main_renderer/ipc/fs'
import notice from '@/services/notification'

describe('CREATE_FILE_DIRECTORY — name conflict guard (#1946)', () => {
  let directory: string
  let create: (...args: Parameters<typeof window.fileUtils.createItem>) => Promise<void>

  beforeEach(async() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    registerFsHandlers()
    const handler = handle.mock.calls.find(([channel]) => channel === 'mt::fs::create-item')?.[1]
    create = (pathname, type) => handler({}, pathname, type)
    window.fileUtils.createItem = create
    Object.assign(window.path, { join: path.join })
    directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-sidebar-create-'))
  })

  afterEach(async() => {
    await rm(directory, { recursive: true, force: true })
  })

  it('keeps the contents of a file created while the sidebar request is in flight', async() => {
    window.fileUtils.createItem = async(pathname, type) => {
      await writeFile(pathname, 'external contents', { flag: 'wx' })
      await create(pathname, type)
    }
    const store = useProjectStore()
    store.createCache = { dirname: directory, type: 'file' }

    await store.CREATE_FILE_DIRECTORY('notes')

    expect(await readFile(path.join(directory, 'notes.md'), 'utf8')).toBe('external contents')
    expect(notice.notify).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('already exists')
    }))
  })

  it('creates the file when there is no conflict', async() => {
    const store = useProjectStore()
    store.createCache = { dirname: directory, type: 'file' }

    await store.CREATE_FILE_DIRECTORY('fresh')

    expect(await readFile(path.join(directory, 'fresh.md'), 'utf8')).toBe('')
    expect(notice.notify).not.toHaveBeenCalled()
  })

  it('allows only one creation of the destination folder', async() => {
    const pathname = path.join(directory, 'folder')
    const results = await Promise.allSettled([create(pathname, 'directory'), create(pathname, 'directory')])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  })
})
