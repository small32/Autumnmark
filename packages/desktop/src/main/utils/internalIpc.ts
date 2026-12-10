import { ipcMain } from 'electron'
import type { IpcMainEvent } from 'electron'

// Renderer-originated events carry an IpcMainEvent first; internal
// `ipcMain.emit` calls pass their payload verbatim instead. Accepting the
// renderer form would hand a WebContents event to code expecting, for example,
// a BrowserWindow, which then throws inside the main process.
function isRendererEvent(arg: unknown): arg is IpcMainEvent {
  return !!arg && typeof arg === 'object' && 'sender' in arg && 'senderFrame' in arg && 'ports' in arg
}

// ipcMain.emit forwards payload arguments verbatim; internal channels have no synthetic IpcMainEvent.
export function onInternalChannel<TArgs extends unknown[]>(
  channel: string,
  listener: (...args: TArgs) => void
): void {
  ipcMain.on(channel, ((event: IpcMainEvent, ...args: unknown[]) => {
    if (isRendererEvent(event))
      return
    ;(listener as unknown as (...listenerArgs: unknown[]) => void)(event, ...args)
  }) as Parameters<typeof ipcMain.on>[1])
}
