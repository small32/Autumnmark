import { ipcMain, type BrowserWindow } from 'electron'

export const showAboutDialog = (win: BrowserWindow | null | undefined): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::about-dialog')
  }
}

export const showReleaseNotice = (win: BrowserWindow | null | undefined): void => {
  ipcMain.emit('app-open-release-notice', win ?? undefined)
}
