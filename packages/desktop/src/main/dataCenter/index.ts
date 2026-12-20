import fs from 'fs'
import path from 'path'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import keytar from 'keytar'
import schema from './schema.json'
import Store, { type Schema } from 'electron-store'
import log from 'electron-log'
import { ensureDirSync } from 'common/filesystem'
import { IMAGE_EXTENSIONS } from 'common/filesystem/paths'
import { APP_PROFILE_NAME } from '@shared/brand'
import { TypedEmitter } from '@shared/types/typedEmitter'

const DATA_CENTER_NAME = 'dataCenter'
// Renderer writes through `mt::set-user-data` are limited to the uploader
// settings it is actually used for. Without this, any renderer could inject
// arbitrary persisted keys (including a new CLI script) before triggering an
// upload. Folder paths use their own dedicated channels.
const USER_DATA_WRITE_KEYS = new Set(['cliScript', 'currentUploader'])

// No events emitted directly on `this`. ipcMain.emit is used for cross-
// process broadcasts but those don't fire through this instance.
type DataCenterEvents = Record<string, unknown[]>

interface DataCenterPaths {
  dataCenterPath: string
  userDataPath: string
}

class DataCenter extends TypedEmitter<DataCenterEvents> {
  private readonly _serviceName = APP_PROFILE_NAME
  private readonly _encryptKeys: string[] = []
  private readonly _defaults: Record<string, unknown>
  // Unavailable storage uses detached defaults without allowing writes to replace the original.
  private readonly _store: Store<Record<string, unknown>> | null = null
  public readonly hadExistingStore: boolean

  constructor(paths: DataCenterPaths) {
    super()

    const { dataCenterPath, userDataPath } = paths
    this._defaults = {
      imageFolderPath: path.join(userDataPath, 'images'),
      screenshotFolderPath: path.join(userDataPath, 'screenshot'),
      webImages: [],
      cloudImages: [],
      lastSeenReleaseNoticeVersion: '',
      currentUploader: 'picgo'
    }
    const hasDataCenterFile = fs.existsSync(path.join(dataCenterPath, `${DATA_CENTER_NAME}.json`))
    this.hadExistingStore = hasDataCenterFile
    try {
      const store = new Store<Record<string, unknown>>({
        schema: schema as Schema<Record<string, unknown>>,
        name: DATA_CENTER_NAME,
        cwd: dataCenterPath,
        defaults: this._defaults
      })
      if (!hasDataCenterFile) {
        ensureDirSync(store.get('screenshotFolderPath') as string)
      } else {
        const uploader = store.get('currentUploader')
        if (uploader === 'none' || uploader === 'github') store.set('currentUploader', 'picgo')
      }
      this._store = store
    } catch (error) {
      log.error('DataCenter is unavailable; using read-only defaults', error)
    }
    this._listenForIpcMain()
  }

  isWritable(): boolean {
    return this._store !== null
  }

  async getAll(): Promise<Record<string, unknown>> {
    const data = structuredClone(this._store?.store ?? this._defaults)
    try {
      const encryptData = await Promise.all(
        this._encryptKeys.map((key) => {
          return keytar.getPassword(this._serviceName, key)
        })
      )
      const encryptObj = this._encryptKeys.reduce<Record<string, string | null>>((acc, k, i) => {
        return {
          ...acc,
          [k]: encryptData[i]
        }
      }, {})

      return Object.assign(data, encryptObj)
    } catch (err) {
      log.error('Failed to decrypt secure keys:', err)
      return data
    }
  }

  addImage(key: string, url: string): void {
    if (!this._store) return
    const items = this._store.get(key) as Array<{ url: string; timeStamp: number }>
    const alreadyHas = items.some((item) => item.url === url)
    let item
    if (alreadyHas) {
      item = items.find((it) => it.url === url)
      if (item) item.timeStamp = +new Date()
    } else {
      item = { url, timeStamp: +new Date() }
      items.push(item)
    }

    this._store.set(key, items)
    ipcMain.emit('broadcast-web-image-added', { type: key, item })
  }

  removeImage(type: string, url: string): unknown {
    if (!this._store) return
    const items = this._store.get(type) as Array<{ url: string; timeStamp: number }>
    const index = items.findIndex(entry => entry.url === url)
    const item = items[index]
    if (index === -1) return
    items.splice(index, 1)
    this._store.set(type, items)
    ipcMain.emit('broadcast-web-image-removed', { type, item })
  }

  getItem(key: string): Promise<unknown> {
    if (this._encryptKeys.includes(key)) {
      return keytar.getPassword(this._serviceName, key)
    } else {
      const value = this._store ? this._store.get(key) : structuredClone(this._defaults[key])
      return Promise.resolve(value)
    }
  }

  async setItem(key: string, value: unknown): Promise<void> {
    if (!this._store) {
      log.error('Cannot update read-only DataCenter storage')
      return
    }
    if (key === 'screenshotFolderPath') {
      ensureDirSync(value as string)
    }
    if (this._encryptKeys.includes(key)) {
      try {
        await keytar.setPassword(this._serviceName, key, value as string)
      } catch (err) {
        log.error('Keytar error:', err)
        return
      }
    } else {
      this._store.set(key, value)
    }
    ipcMain.emit('broadcast-user-data-changed', { [key]: value })
  }

  setItems(settings: Record<string, unknown>): void {
    if (!settings) {
      log.error('Cannot change settings without entires: object is undefined or null.')
      return
    }

    Object.keys(settings).forEach((key) => {
      void this.setItem(key, settings[key]).catch((error) =>
        log.error('Cannot update DataCenter', error)
      )
    })
  }

  private _listenForIpcMain(): void {
    // Electron hands the IpcEvent as the first callback argument; the path is
    // the second one. The old `(newPath)` signature persisted the event object.
    ipcMain.on('set-image-folder-path', (_e, newPath?: unknown) => {
      if (typeof newPath !== 'string' || !newPath) return
      this.setItem('imageFolderPath', newPath)
    })

    ipcMain.on('mt::ask-for-user-data', async(e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return
      const userData = await this.getAll()
      win.webContents.send('mt::user-preference', userData)
    })

    ipcMain.on('mt::ask-for-modify-image-folder-path', async(e, imagePath?: string) => {
      if (!imagePath) {
        const win = BrowserWindow.fromWebContents(e.sender)
        if (!win) return
        const { filePaths } = await dialog.showOpenDialog(win, {
          properties: ['openDirectory', 'createDirectory']
        })
        if (filePaths && filePaths[0]) {
          imagePath = filePaths[0]
        }
      }
      if (imagePath) {
        this.setItem('imageFolderPath', imagePath)
      }
    })

    ipcMain.on('mt::set-user-data', (_e, userData: Record<string, unknown>) => {
      if (!userData || typeof userData !== 'object' || Array.isArray(userData)) return
      const allowed: Record<string, string> = {}
      for (const [key, value] of Object.entries(userData)) {
        if (USER_DATA_WRITE_KEYS.has(key) && typeof value === 'string') allowed[key] = value
        else log.warn(`Ignored unsupported mt::set-user-data key: ${key}`)
      }
      if (Object.keys(allowed).length) this.setItems(allowed)
    })

    ipcMain.handle('mt::ask-for-image-path', async(e, kind?: 'video') => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return ''
      const { filePaths } = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [
          {
            name: kind === 'video' ? 'Video' : 'Images',
            extensions: kind === 'video' ? ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv', 'avi', 'mpeg', 'mpg', '3gp'] : [...IMAGE_EXTENSIONS]
          }
        ]
      })

      if (filePaths && filePaths[0]) {
        return filePaths[0]
      } else {
        return ''
      }
    })
  }
}

export default DataCenter
