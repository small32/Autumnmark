import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import iconv from 'iconv-lite'
import writeFileAtomic from 'write-file-atomic'
import { windowsPathCase } from 'common/filesystem/paths'
import { relocateResourcePath, type ResourceMove } from 'common/filesystem/resourceMove'
import { versionByteLimit, versionIssue, type DocumentVersion, type SaveSource, type VersionIssue, type VersionList } from '@shared/documentVersions'
import type { DiskBaseline } from '@shared/types/files'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const historyPath = (pathname: string) => process.platform === 'win32' ? windowsPathCase(pathname) : pathname
const historyKey = (pathname: string) => digest(historyPath(pathname))
const foldedPath = (pathname: string) => path.normalize(pathname).toLowerCase()
const lifetime = 30 * 86400000
const autoWindow = 5 * 60000
const validHash = /^[a-f0-9]{64}$/

interface Entry extends DocumentVersion {
  bytes: number
  started: number
}
interface History {
  pathname: string
  versions: Entry[]
}
type Index = Record<string, History>

export function encodedBaseline(baseline: DiskBaseline, encoding?: { encoding: string; isBom?: boolean }): DiskBaseline {
  if (!baseline.exists || !encoding) return baseline
  return { ...baseline, rawEncoding: { encoding: encoding.encoding, isBom: !!encoding.isBom } }
}

export class BaselineCapture {
  private unavailable = false

  static fromRead(bytes: Buffer | undefined) {
    const capture = new BaselineCapture()
    if (bytes === undefined) capture.unavailable = true
    else capture.append(bytes)
    return capture
  }

  private chunks: Buffer[] = []
  private size = 0

  append(chunk: Buffer): void {
    this.size += chunk.length
    // The paged writer reuses its read buffers as soon as the write completes.
    if (this.size <= versionByteLimit) this.chunks.push(Buffer.from(chunk))
    else this.chunks.length = 0
  }

  decode(baseline: DiskBaseline | null): { text?: string; issue?: VersionIssue } {
    if (this.size > versionByteLimit || (baseline?.exists && baseline.sizeBytes > versionByteLimit)) return { issue: 'oversize' }
    if (this.unavailable) return { issue: 'encoding' }
    const format = baseline?.exists && baseline.rawEncoding
    if (!format || !iconv.encodingExists(format.encoding)) return { issue: 'encoding' }
    const buffer = Buffer.concat(this.chunks)
    const expected = baseline.rawSha256 ?? baseline.savedContent?.sha256
    if (buffer.length !== baseline.sizeBytes || (expected && createHash('sha256').update(buffer).digest('hex') !== expected))
      return { issue: 'encoding' }
    const text = iconv.decode(buffer, format.encoding, { stripBOM: format.isBom })
    if (!iconv.encode(text, format.encoding, { addBOM: format.isBom }).equals(buffer)) return { issue: 'encoding' }
    return { text }
  }
}

function validate(index: Index): void {
  if (!index || typeof index !== 'object' || Array.isArray(index)) throw new Error('Invalid history index')
  for (const [key, item] of Object.entries(index)) {
    if (!path.isAbsolute(item.pathname) || (digest(item.pathname) !== key &&
      (process.platform !== 'win32' || digest(foldedPath(item.pathname)) !== key)) || !Array.isArray(item.versions) ||
      item.versions.some(v => typeof v.hash !== 'string' || !validHash.test(v.hash) ||
        !Number.isSafeInteger(v.time) || !Number.isSafeInteger(v.started) || !Number.isSafeInteger(v.bytes) ||
        v.time < 0 || v.time > 8640000000000000 || v.bytes <= 0 ||
        !['baseline', 'manual', 'auto', 'protection'].includes(v.kind))) throw new Error('Invalid document history')
  }
}

function trim(index: Index, limit: number) {
  const cutoff = Date.now() - lifetime
  const references = new Map<string, number>()
  let usage = 0
  const oldest = Object.values(index).flatMap(item => {
    item.versions = item.versions.filter(v => v.time >= cutoff).slice(-30)
    return item.versions
  })
  for (const v of oldest) {
    if (!references.has(v.hash)) usage += v.bytes
    references.set(v.hash, (references.get(v.hash) ?? 0) + 1)
  }
  if (usage > limit) {
    const remove = new Set<Entry>()
    for (const v of oldest.sort((a, b) => a.time - b.time)) {
      const count = (references.get(v.hash) ?? 1) - 1
      references.set(v.hash, count)
      if (!count) usage -= v.bytes
      remove.add(v)
      if (usage <= limit) break
    }
    for (const item of Object.values(index)) item.versions = item.versions.filter(v => !remove.has(v))
  }
  for (const [key, item] of Object.entries(index)) {
    if (!item.versions.length) delete index[key]
  }
  return usage
}

const hashes = (index: Index) => new Set(Object.values(index).flatMap(item => item.versions.map(v => v.hash)))

// One writer owns both path mappings and shared blobs. The atomic index is the commit point.
export class DocumentVersions {
  private tail = Promise.resolve()
  private readonly issues = new Map<string, VersionIssue>()
  private readonly file: string
  private swept = false
  private known = new Set<string>()
  private automatic = new Set<string>()

  constructor(readonly root: string, private readonly limit: () => number) {
    this.file = path.join(root, 'index.json')
  }

  private queue<T>(run: () => Promise<T>): Promise<T> {
    const task = this.tail.then(run)
    this.tail = task.then(() => {}, () => {})
    return task
  }

  flush() { return this.tail }

  private async load(requested?: string): Promise<Index> {
    const data = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return '{}'
    })
    const index: Index = JSON.parse(data)
    validate(index)
    if (process.platform !== 'win32') return index
    const seen = new Set<string>()
    const candidates = new Set<string>()
    if (requested) candidates.add(foldedPath(requested))
    for (const item of Object.values(index)) {
      const folded = foldedPath(item.pathname)
      if (seen.has(folded)) candidates.add(folded)
      seen.add(folded)
    }
    const merged: Index = {}
    for (const item of Object.values(index)) {
      if (candidates.has(foldedPath(item.pathname))) item.pathname = windowsPathCase(item.pathname)
      const key = digest(item.pathname)
      const previous = merged[key]
      if (!previous) merged[key] = item
      else previous.versions = previous.versions.concat(item.versions).sort((a, b) => a.time - b.time)
    }
    return merged
  }

  private async commit(index: Index, before: Set<string>, pending = new Map<string, Buffer>(), protection?: Entry): Promise<number> {
    const limit = this.limit()
    for (const data of pending.values()) {
      if (data.length > limit) throw new Error(protection ? 'Protection exceeds quota' : 'Snapshot exceeds quota')
    }
    const usage = trim(index, limit)
    if (protection && !Object.values(index).some(item => item.versions.includes(protection)))
      throw new Error('Protection exceeds quota')
    const keep = hashes(index)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    // 原子替换索引前，旧索引引用的快照必须始终可读。
    try {
      for (const [hash, data] of pending) {
        if (keep.has(hash)) await writeFileAtomic(this.blob(hash), data, { mode: 0o600 })
      }
      if (protection) await this.readBlob(protection.hash)
      await writeFileAtomic(this.file, JSON.stringify(index), { mode: 0o600 })
    } catch (error) {
      for (const hash of pending.keys()) {
        if (!before.has(hash)) await rm(this.blob(hash), { force: true })
      }
      throw error
    }
    this.known = new Set(Object.keys(index))
    this.automatic = new Set(Object.keys(index).filter(key => index[key].versions.at(-1)?.kind === 'auto'))
    if (!this.swept) {
      for (const name of await readdir(this.root)) {
        if (/^[a-f0-9]{64}\.gz$/.test(name)) before.add(name.slice(0, -3))
      }
      this.swept = true
    }
    for (const hash of before) {
      if (!keep.has(hash)) await rm(this.blob(hash), { force: true })
    }
    return usage
  }

  private blob(hash: string) { return path.join(this.root, hash + '.gz') }

  private async readBlob(hash: string) {
    const file = this.blob(hash)
    const info = await stat(file)
    if (info.size > versionByteLimit + 65536) throw new Error('Invalid snapshot size')
    const data = await decompress(await readFile(file), { maxOutputLength: versionByteLimit })
    const text = data.toString('utf8')
    if (digest(text) !== hash || versionIssue(text)) throw new Error('Invalid snapshot')
    return text
  }

  private async append(pending: Map<string, Buffer>, item: History, input: string, kind: Entry['kind'], time: number) {
    const text = input.replace(/\r\n?/g, '\n')
    const issue = versionIssue(text)
    if (issue) return issue
    const hash = digest(text)
    const last = item.versions.at(-1)
    const protect = kind === 'protection'
    if (last?.hash === hash && !protect) {
      if (kind === 'manual' && last.kind === 'auto') {
        last.kind = kind
        last.time = time
      }
      return
    }
    const data = await compress(text)
    pending.set(hash, data)
    const merge = last?.kind === 'auto' && kind === 'auto' && time - last.started < autoWindow
    if (merge || (protect && last?.hash === hash)) item.versions.pop()
    item.versions.push({ hash, kind, time, bytes: data.length, started: merge ? last.started : time })
  }

  canConfirm(pathname: string) { return this.automatic.has(historyKey(pathname)) }

  needsOriginal(pathname: string) { return !this.known.has(historyKey(pathname)) }

  skip(pathname: string, issue: VersionIssue) {
    void this.queue(async() => { this.issues.set(historyKey(pathname), issue) })
  }

  record(pathname: string, content: string | BaselineCapture, source: SaveSource, previous?: BaselineCapture,
    baseline?: DiskBaseline | null, written?: DiskBaseline, confirmOnly = false): void {
    const time = Date.now()
    pathname = historyPath(pathname)
    const key = digest(pathname)
    if (source === 'auto') this.automatic.add(key)
    void this.queue(async() => {
      const index = await this.load(pathname)
      const before = hashes(index)
      const item = index[key] ??= { pathname, versions: [] }
      const decoded = typeof content === 'string' ? { text: content } : content.decode(written ?? null)
      const text = decoded.text
      if (confirmOnly) {
        const last = item.versions.at(-1)
        if (text === undefined || last?.kind !== 'auto' || last.hash !== digest(text.replace(/\r\n?/g, '\n'))) return
      }
      const pending = new Map<string, Buffer>()
      let skipped: VersionIssue | undefined
      if (!item.versions.length && previous) {
        const old = previous.decode(baseline ?? null)
        skipped = old.text === undefined ? old.issue : await this.append(pending, item, old.text, 'baseline', time)
      }
      const issue = text === undefined ? decoded.issue : await this.append(pending, item, text, source, time)
      await this.commit(index, before, pending)
      const warning = issue ?? skipped
      if (warning) this.issues.set(key, warning)
      else this.issues.delete(key)
    }).catch(() => { this.issues.set(key, 'storage') })
  }

  protect(pathname: string, text: string) {
    pathname = historyPath(pathname)
    return this.queue(async() => {
      const index = await this.load(pathname)
      const before = hashes(index)
      const key = digest(pathname)
      const item = index[key] ??= { pathname, versions: [] }
      const pending = new Map<string, Buffer>()
      const issue = await this.append(pending, item, text, 'protection', Date.now())
      if (issue) throw new Error(issue)
      const saved = item.versions.at(-1)
      if (!saved) throw new Error('Missing protection version')
      await this.commit(index, before, pending, saved)
    })
  }

  list(pathname: string): Promise<VersionList> {
    return this.queue(async() => {
      const index = await this.load(pathname)
      const key = historyKey(pathname)
      const versions = index[key]?.versions ?? []
      const entries = versions.filter(v => v.time >= Date.now() - lifetime)
        .map(({ hash, time, kind }) => ({ hash, time, kind })).reverse()
      return { entries, issue: this.issues.get(key) }
    })
  }

  read(pathname: string, hash: string) {
    return this.queue(async() => {
      const index = await this.load(pathname)
      const item = index[historyKey(pathname)]
      if (!item?.versions.some(v => v.hash === hash && v.time >= Date.now() - lifetime))
        throw new Error('Version unavailable')
      return this.readBlob(hash)
    })
  }

  move(move: ResourceMove) {
    return this.queue(async() => {
      const index = await this.load()
      const before = hashes(index)
      for (const [key, item] of Object.entries(index)) {
        const destination = relocateResourcePath(item.pathname, move)
        if (!destination) continue
        const pathname = historyPath(path.join(move.destination.canonicalPath, path.relative(move.destination.path, destination)))
        const next = digest(pathname)
        if (next === key) {
          item.pathname = pathname
          continue
        }
        if (index[next]) continue
        index[next] = { pathname, versions: item.versions }
        delete index[key]
      }
      await this.commit(index, before)
    })
  }

  maintain() {
    return this.queue(async() => {
      const index = await this.load()
      return this.commit(index, hashes(index))
    })
  }

  clear() {
    return this.queue(async() => {
      this.swept = false
      await this.commit({}, new Set())
      this.issues.clear()
    })
  }
}
