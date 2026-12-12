import type { SessionState, WindowSnapshot } from '@shared/types/applicationState'
import { createStateId } from './identity'

export class WindowCloseCanceled extends Error {}

/** Native close operations; persistence must succeed before any window is destroyed. */
export interface ClosePorts {
  getSession(): SessionState
  checkpoint(windowId: string, transactionId: string): Promise<WindowSnapshot>
  commit(snapshots: WindowSnapshot[], windowId?: string): Promise<boolean>
  destroy(windowId: string): Promise<void>
}

export class CloseCoordinator {
  private _pending = false

  constructor(private readonly _ports: ClosePorts) {}

  private async _capture(windowId: string, transactionId: string): Promise<WindowSnapshot> {
    const snapshot = await this._ports.checkpoint(windowId, transactionId)
    if (snapshot.id !== windowId) throw new Error('Close checkpoint belongs to another window')
    return snapshot
  }

  async closeWindow(windowId: string): Promise<void> {
    if (!windowId) throw new Error('Window identity is required')
    await this._requestClose(windowId)
  }

  quit(): Promise<boolean> {
    return this._requestClose()
  }

  private async _requestClose(windowId?: string): Promise<boolean> {
    if (this._pending) return false
    this._pending = true
    try {
      const initial = this._ports.getSession()
      const windows = structuredClone(
        windowId ? initial.windows.filter((window) => window.id === windowId) : initial.windows
      )
      if (windowId && windows.length === 0) return false
      const transactionId = createStateId()
      const prepared: WindowSnapshot[] = []
      for (const window of windows) {
        prepared.push(await this._capture(window.id, transactionId))
      }
      if (prepared.length > 1) {
        // A background window can change while another renderer prepares its draft.
        for (const [index, snapshot] of prepared.entries())
          prepared[index] = await this._capture(snapshot.id, transactionId)
      }
      const committed = await this._ports.commit(prepared, windowId)
      if (!committed) return false
      for (const snapshot of prepared) await this._ports.destroy(snapshot.id)
      return true
    } catch (error) {
      if (!(error instanceof WindowCloseCanceled)) throw error
      return false
    } finally {
      this._pending = false
    }
  }
}
