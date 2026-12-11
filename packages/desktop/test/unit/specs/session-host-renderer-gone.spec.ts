// @vitest-environment node
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { contentSha256 } from 'common/filesystem'

vi.mock('electron', async() => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { getPath: () => '/tmp/session-host-test' }),
    BrowserWindow: class extends EventEmitter {},
    clipboard: {},
    dialog: {},
    ipcMain: new EventEmitter(),
    screen: {}
  }
})
vi.mock('electron-log', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { SessionHost } from '../../../src/main/applicationState/sessionHost'
import { createFileLocation } from '../../../src/main/applicationState/identity'
import { documentWrites } from '../../../src/main/filesystem/documentWrites'
import type EditorWindow from '../../../src/main/windows/editor'
import { dirtyRecord } from '../fixtures/startupState'

describe('SessionHost renderer teardown', () => {
  it('cancels the close transaction when the renderer disappears mid-checkpoint', () => {
    const host = Object.create(SessionHost.prototype) as SessionHost
    const cancelCloseCheckpoint = vi.fn(async() => {})
    const resolve = vi.fn()
    const reject = vi.fn()
    const timeout = setTimeout(() => {}, 60_000)
    const waiting = new Map<string, unknown>([
      ['w1', { transactionId: 'tx-1', closingWindow: true, resolve, reject, timeout }]
    ])
    const ready = new Set(['w1'])
    Object.assign(host, {
      _readyRenderers: ready,
      _waiting: waiting,
      _owner: () => ({ cancelCloseCheckpoint })
    })

    host.rendererGone({ sessionStateId: 'w1' } as unknown as EditorWindow)

    expect(ready.has('w1')).toBe(false)
    expect(waiting.size).toBe(0)
    expect(cancelCloseCheckpoint).toHaveBeenCalledExactlyOnceWith('w1', 'tx-1')
    expect(reject).toHaveBeenCalledWith(expect.any(Error))
    expect(resolve).not.toHaveBeenCalled()
    clearTimeout(timeout)
  })
})

describe('SessionHost autosave', () => {
  it.each([false, true])('protects a late external edit with hardlinks=%s', async(hardlinks) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-autosave-conflict-'))
    const pathname = path.join(directory, 'note.md')
    const alias = path.join(directory, 'alias.md')
    const host = Object.create(SessionHost.prototype) as SessionHost
    const record = dirtyRecord()
    const baseline = { exists: true as const, sizeBytes: 4, mtimeMs: 0, rawSha256: contentSha256('Disk') }
    const originalWrite = documentWrites.write.bind(documentWrites)
    const write = vi.spyOn(documentWrites, 'write').mockImplementationOnce((owner, id, epoch, save) =>
      originalWrite(owner, id, epoch, async() => {
        await writeFile(pathname, 'External edit')
        return save()
      }))
    try {
      await writeFile(pathname, 'Disk')
      if (hardlinks) await link(pathname, alias)
      const snapshot = {
        ...record.document,
        resource: { kind: 'file' as const, location: createFileLocation(pathname), pendingCreation: false }
      }
      const observeFile = vi.fn(async() => {})
      Object.assign(host, {
        _owner: () => ({
          getWindow: () => ({ documents: [snapshot] }),
          saveDocument: async(_window: string, _id: string, persist: (capture: {
            baseline: typeof baseline; snapshot: typeof snapshot; markdown: string
          }) => Promise<unknown>) => {
            const saved = await persist({ baseline, snapshot, markdown: 'Editor draft' })
            return { status: saved ? 'persisted' : 'cancelled' }
          },
          getDocument: () => snapshot,
          getState: () => ({ revision: 1 })
        }),
        _native: () => ({ webContents: { id: 1, send: vi.fn() } }),
        _statuses: new Map(),
        _editors: new Map(),
        _accessor: {
          preferences: {
            getAll: () => ({ autoGuessEncoding: false, trimTrailingNewline: 2, autoNormalizeLineEndings: false }),
            getPreferredEol: () => 'lf'
          },
          menu: { addRecentlyUsedDocument: vi.fn() }
        },
        report: vi.fn(),
        observeFile
      })

      const result = await host.saveDocument(record.ownerWindowId, snapshot.id, false, false, true)
      expect(result).toMatchObject({ status: 'disk-changed', change: { pathname, data: { markdown: 'External edit' } } })
      expect(observeFile).toHaveBeenCalledOnce()
      expect(await readFile(pathname, 'utf8')).toBe('External edit')
      if (hardlinks) expect(await readFile(alias, 'utf8')).toBe('External edit')
    } finally {
      write.mockRestore()
      documentWrites.clearOwner(1)
      await rm(directory, { recursive: true, force: true })
    }
  })
})
