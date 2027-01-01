import { RecoveryStatus } from '@shared/types/applicationState'
import { mkdir, open, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { createEmptyApplicationState } from '@shared/applicationState/defaults'
import type {
  ApplicationState,
  ApplicationStateStorage,
  DocumentRecoveryStorage,
  LoadResult,
  RecoveryRecord
} from '@shared/types/applicationState'
import { AtomicJsonFile, type StorageHooks } from './atomicJsonFile'
import { parseApplicationState, parseDocument, parseRecoveryRecord, validIdentity } from './codec'
import { createStateId } from './identity'
import { readStartupItems } from './startupReads'
import { decodeRecoveryJson, recoveryJsonCodec, type RecoveryMarkdownSink } from './recoveryJsonCodec'
import { largeFileBaseline } from '../filesystem/largeFile'
import { LARGE_FILE_RECOVERY_CHARS } from '@shared/largeFile'

export class ApplicationStateStore implements ApplicationStateStorage {
  private readonly _file: AtomicJsonFile<ApplicationState>

  constructor(userDataPath: string, hooks: StorageHooks = {}) {
    this._file = new AtomicJsonFile(
      path.join(userDataPath, 'state', 'application-state.json'),
      parseApplicationState,
      () => createEmptyApplicationState(createStateId(), Date.now()),
      hooks
    )
  }

  load(): Promise<LoadResult<ApplicationState>> {
    return this._file.load()
  }
  write(state: ApplicationState): Promise<void> {
    return this._file.write(state)
  }
}

export class RecoveryStore implements DocumentRecoveryStorage {
  private readonly _files = new Map<string, AtomicJsonFile<RecoveryRecord | null>>()
  private _pending: Promise<void> = Promise.resolve()

  constructor(
    private readonly _userDataPath: string,
    private readonly _hooks: StorageHooks = {}
  ) {}

  private _enqueue(operation: () => Promise<void>): Promise<void> {
    const task = this._pending.then(operation)
    this._pending = task.catch(() => {})
    return task
  }

  private _pathname(windowId: string, documentId: string): string {
    if (!validIdentity(windowId) || !validIdentity(documentId))
      throw new Error('Invalid recovery identity')
    return path.join(this._userDataPath, 'recovery', windowId, `${documentId}.json`)
  }

  private _file(windowId: string, documentId: string): AtomicJsonFile<RecoveryRecord | null> {
    const pathname = this._pathname(windowId, documentId)
    let file = this._files.get(pathname)
    if (!file) {
      file = new AtomicJsonFile(
        pathname,
        (value) => {
          const record = parseRecoveryRecord(value)
          if (record.ownerWindowId !== windowId || record.documentId !== documentId) {
            throw new Error('Invalid recovery file ownership')
          }
          return record
        },
        () => null,
        this._hooks,
        recoveryJsonCodec
      )
      this._files.set(pathname, file)
    }
    return file
  }

  async listWindowIds(): Promise<string[]> {
    try {
      const entries = await readdir(path.join(this._userDataPath, 'recovery'), { withFileTypes: true })
      return entries.filter(entry => entry.isDirectory() && validIdentity(entry.name))
        .map(entry => entry.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  async readWindow(windowId: string, stageLargeUnsaved = false): Promise<RecoveryRecord[]> {
    if (!validIdentity(windowId)) throw new Error('Invalid recovery identity')
    let names: string[]
    try {
      names = await readdir(path.join(this._userDataPath, 'recovery', windowId))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const records = await readStartupItems(names.sort(), async name => {
      const documentId = name.endsWith('.json') ? name.slice(0, -5) : ''
      if (!validIdentity(documentId)) return
      const file = this._file(windowId, documentId)
      const result = await file.load(stageLargeUnsaved ? async pathname => {
        const info = await stat(pathname)
        const stage = info.size > LARGE_FILE_RECOVERY_CHARS
          ? (metadata: Record<string, unknown>) => this._stageUnsaved(windowId, documentId, metadata) : undefined
        return decodeRecoveryJson(pathname, stage)
      } : undefined)
      if (result.status === 'loaded' && result.value) return result.value
    })
    return records.filter(record => record !== undefined)
  }

  private async _stageUnsaved(
    windowId: string, documentId: string, metadata: Record<string, unknown>
  ): Promise<RecoveryMarkdownSink | undefined> {
    const document = parseDocument(metadata.document)
    if (metadata.status !== RecoveryStatus.DIRTY || metadata.ownerWindowId !== windowId || metadata.documentId !== documentId ||
      !document || document.id !== documentId || document.resource.kind !== 'untitled' || document.largeFile ||
      document.saveFormat.encoding.encoding !== 'utf8' || document.saveFormat.encoding.isBom) return
    const key = createHash('sha256').update(documentId).digest('hex')
    const directory = path.join(this._userDataPath, 'buffered-edit-history', key)
    await mkdir(directory, { recursive: true })
    const snapshot = randomUUID()
    const pathname = path.join(directory, snapshot + '.md')
    const file = await open(pathname, 'wx', 0o600)
    const digest = createHash('sha256')
    let pending = ''
    const append = async(text: string): Promise<void> => {
      const bytes = Buffer.from(text)
      digest.update(bytes)
      if (bytes.length) await file.writeFile(bytes)
    }
    return {
      async append(text) {
        const value = pending + text
        const last = value.charCodeAt(value.length - 1)
        pending = last >= 0xd800 && last <= 0xdbff ? value.slice(-1) : ''
        await append(pending ? value.slice(0, -1) : value)
      },
      async finish() {
        await append(pending)
        if (digest.digest('hex') !== metadata.contentSha256) throw new SyntaxError('Invalid recovery document checksum')
        await file.sync()
        await file.close()
        const baseline = await largeFileBaseline(pathname)
        return {
          ...metadata, markdown: '', contentSha256: createHash('sha256').digest('hex'),
          document: { ...document, largeFile: true, bufferedSourceEncoding: document.saveFormat.encoding, bufferedBase: { snapshot, baseline } }
        }
      },
      async abort() {
        await file.close().catch(() => {})
        await rm(pathname, { force: true })
      }
    }
  }

  async write(record: RecoveryRecord): Promise<void> {
    const parsed = parseRecoveryRecord(structuredClone(record))
    await this._enqueue(() => this._file(parsed.ownerWindowId, parsed.documentId).write(parsed))
  }

  async remove(windowId: string, documentId: string): Promise<void> {
    const pathname = this._pathname(windowId, documentId)
    await this._enqueue(async() => {
      await this._file(windowId, documentId).remove((record) => {
        if (record?.status === RecoveryStatus.DIRTY)
          throw new Error('Cannot delete a dirty recovery record')
      })
      // Serialize with all recovery writes so mkdir cannot race removal of its parent.
      try {
        await rmdir(path.dirname(pathname))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error
      }
    })
  }
}
