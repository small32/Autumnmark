import fs from 'fs'
import path from 'path'
import { BrowserWindow, dialog, ipcMain, safeStorage } from 'electron'
import schema from './schema.json'
import Store, { type Schema } from 'electron-store'
import log from 'electron-log'
import { sync as writeAtomic } from 'write-file-atomic'
import { ensureDirSync } from 'common/filesystem'
import { IMAGE_EXTENSIONS } from 'common/filesystem/paths'
import { APP_PROFILE_NAME } from '@shared/brand'
import { DEFAULT_PICLIST_URL } from '@shared/piclist'
import { TypedEmitter } from '@shared/types/typedEmitter'

const DATA_CENTER_NAME = 'dataCenter'
const PICLIST_SECRET_FILE = 'piclist-secret.json'
const USER_DATA_WRITE_KEYS = new Set([
  'cliScript', 'currentUploader', 'piclistUrl', 'piclistPicbed', 'piclistConfigName', 'piclistServerKey'
])

// No events emitted directly on `this`. ipcMain.emit is used for cross-
// process broadcasts but those don't fire through this instance.
type DataCenterEvents = Record<string, unknown[]>

export interface SecretCipher {
  canEncrypt(): Promise<boolean>
  encrypt(plainText: string): Promise<string>
  decrypt(cipherText: string): Promise<string>
}

const electronSecretCipher: SecretCipher = {
  async canEncrypt(): Promise<boolean> {
    if (typeof safeStorage?.isAsyncEncryptionAvailable !== 'function') return false
    return safeStorage.isAsyncEncryptionAvailable()
  },
  async encrypt(plainText: string): Promise<string> {
    const encrypted = await safeStorage.encryptStringAsync(plainText)
    return encrypted.toString('base64')
  },
  async decrypt(cipherText: string): Promise<string> {
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(cipherText, 'base64'))
    return decrypted.result
  }
}

interface DataCenterPaths {
  dataCenterPath: string
  userDataPath: string
  secretCipher?: SecretCipher
}

class DataCenter extends TypedEmitter<DataCenterEvents> {
  private readonly _serviceName = APP_PROFILE_NAME
  private readonly _encryptKeys: string[] = []
  private readonly _defaults: Record<string, unknown>
  private readonly _piclistSecretPath: string
  private readonly _secretCipher: SecretCipher
  // Unavailable storage uses detached defaults without allowing writes to replace the original.
  private readonly _store: Store<Record<string, unknown>> | null = null
  public readonly hadExistingStore: boolean

  constructor(paths: DataCenterPaths) {
    super()

    const { dataCenterPath, userDataPath, secretCipher } = paths
    this._piclistSecretPath = path.join(dataCenterPath, PICLIST_SECRET_FILE)
    this._secretCipher = secretCipher ?? electronSecretCipher
    this._defaults = {
      imageFolderPath: path.join(userDataPath, 'images'),
      screenshotFolderPath: path.join(userDataPath, 'screenshot'),
      webImages: [],
      cloudImages: [],
      lastSeenReleaseNoticeVersion: '',
      currentUploader: 'picgo',
      piclistUrl: DEFAULT_PICLIST_URL,
      piclistPicbed: '',
      piclistConfigName: '',
      piclistHasServerKey: false,
      piclistKeyRevision: 0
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

  private _readEncryptedPiclistKey(): string {
    if (!fs.existsSync(this._piclistSecretPath)) return ''
    try {
      const parsed = JSON.parse(fs.readFileSync(this._piclistSecretPath, 'utf8')) as { encryptedKey?: unknown }
      return typeof parsed?.encryptedKey === 'string' ? parsed.encryptedKey : ''
    } catch (error) {
      log.error('Failed to read encrypted PicList server key:', error)
      return ''
    }
  }

  // Migrates any plaintext `piclistServerKey` saved by earlier builds into the
  // 0o600 OS-encrypted secret file once Electron's `safeStorage` is ready.
  private async _migrateLegacyPiclistServerKey(): Promise<void> {
    if (!this._store) return
    const legacyRaw = this._store.get('piclistServerKey')
    if (typeof legacyRaw !== 'string') return
    const trimmed = legacyRaw.trim()
    if (!trimmed) {
      this._store.delete('piclistServerKey')
      return
    }
    try {
      const canEncrypt = await this._secretCipher.canEncrypt()
      if (!canEncrypt) return
      if (!this._readEncryptedPiclistKey()) {
        const encryptedKey = await this._secretCipher.encrypt(trimmed)
        writeAtomic(this._piclistSecretPath, JSON.stringify({ version: 1, encryptedKey }), { mode: 0o600 })
      }
      this._store.delete('piclistServerKey')
      this._store.set('piclistHasServerKey', true)
    } catch (error) {
      log.error('Failed to migrate PicList server key to encrypted storage:', error)
    }
  }

  async getPiclistServerKey(): Promise<string> {
    await this._migrateLegacyPiclistServerKey()
    const encryptedKey = this._readEncryptedPiclistKey()
    if (encryptedKey) {
      try {
        return await this._secretCipher.decrypt(encryptedKey)
      } catch (error) {
        log.error('Failed to decrypt PicList server key:', error)
        return ''
      }
    }
    const legacy = this._store?.get('piclistServerKey')
    return typeof legacy === 'string' ? legacy.trim() : ''
  }

  private async _setPiclistServerKey(value: unknown): Promise<void> {
    if (!this._store) {
      log.error('Cannot update read-only DataCenter storage')
      return
    }
    const trimmed = typeof value === 'string' ? value.trim() : ''
    const nextRevision = (Number(this._store.get('piclistKeyRevision')) || 0) + 1
    if (!trimmed) {
      try {
        fs.rmSync(this._piclistSecretPath, { force: true })
      } catch (error) {
        log.error('Failed to remove PicList secret file:', error)
      }
      if (this._store.has('piclistServerKey')) this._store.delete('piclistServerKey')
      this._store.set('piclistHasServerKey', false)
      this._store.set('piclistKeyRevision', nextRevision)
      ipcMain.emit('broadcast-user-data-changed', {
        piclistHasServerKey: false,
        piclistKeyRevision: nextRevision
      })
      return
    }
    try {
      const canEncrypt = await this._secretCipher.canEncrypt()
      if (!canEncrypt) {
        log.error('Secure storage is unavailable; refusing to persist PicList server key in plaintext')
        return
      }
      const encryptedKey = await this._secretCipher.encrypt(trimmed)
      writeAtomic(this._piclistSecretPath, JSON.stringify({ version: 1, encryptedKey }), { mode: 0o600 })
    } catch (error) {
      log.error('Failed to encrypt PicList server key:', error)
      return
    }
    if (this._store.has('piclistServerKey')) this._store.delete('piclistServerKey')
    this._store.set('piclistHasServerKey', true)
    this._store.set('piclistKeyRevision', nextRevision)
    ipcMain.emit('broadcast-user-data-changed', {
      piclistHasServerKey: true,
      piclistKeyRevision: nextRevision
    })
  }

  async getAll(): Promise<Record<string, unknown>> {
    await this._migrateLegacyPiclistServerKey()
    const data = structuredClone(this._store?.store ?? this._defaults)
    const hasLegacy = typeof data.piclistServerKey === 'string' && data.piclistServerKey.trim().length > 0
    delete data.piclistServerKey
    data.piclistHasServerKey = Boolean(this._readEncryptedPiclistKey()) || hasLegacy
    try {
      if (!this._encryptKeys.length) return data
      const { default: keytar } = await import('keytar')
      const encryptData = await Promise.all(
        this._encryptKeys.map(key => keytar.getPassword(this._serviceName, key))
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

  async getItem(key: string): Promise<unknown> {
    if (key === 'piclistServerKey') return this.getPiclistServerKey()
    if (key === 'piclistHasServerKey') {
      await this._migrateLegacyPiclistServerKey()
      const legacy = this._store?.get('piclistServerKey')
      return Boolean(this._readEncryptedPiclistKey()) || (typeof legacy === 'string' && legacy.trim().length > 0)
    }
    if (this._encryptKeys.includes(key)) {
      const { default: keytar } = await import('keytar')
      return keytar.getPassword(this._serviceName, key)
    } else {
      const value = this._store ? this._store.get(key) : structuredClone(this._defaults[key])
      return value
    }
  }

  async setItem(key: string, value: unknown): Promise<void> {
    if (key === 'piclistServerKey') {
      await this._setPiclistServerKey(value)
      return
    }
    // Derived state: broadcast-only flags the renderer must not write.
    if (key === 'piclistHasServerKey' || key === 'piclistKeyRevision') return
    if (!this._store) {
      log.error('Cannot update read-only DataCenter storage')
      return
    }
    if (key === 'screenshotFolderPath') {
      ensureDirSync(value as string)
    }
    if (this._encryptKeys.includes(key)) {
      try {
        const { default: keytar } = await import('keytar')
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

    ipcMain.handle('mt::user-data::get', () => this.getAll())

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
