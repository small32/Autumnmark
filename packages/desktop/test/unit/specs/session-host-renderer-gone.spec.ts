// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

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
import type EditorWindow from '../../../src/main/windows/editor'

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
