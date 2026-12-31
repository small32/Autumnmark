import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import iconv from 'iconv-lite'
import writeFileAtomic from 'write-file-atomic'
import { relocateResourcePath, type ResourceMove } from 'common/filesystem/resourceMove'
import { versionByteLimit, versionIssue, type DocumentVersion, type SaveSource, type VersionIssue, type VersionList } from '@shared/documentVersions'
import type { DiskBaseline } from '@shared/types/files'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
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
    if (!path.isAbsolute(item.pathname) || digest(item.pathname) !== key || !Array.isArray(item.versions) ||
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

  private async load(): Promise<Index> {
    const data = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return '{}'
    })
    const index: Index = JSON.parse(data)
    validate(index)
    return index
  }

  private async commit(index: Index, before: Set<string>): Promise<number> {
    const usage = trim(index, this.limit())
    const keep = hashes(index)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await writeFileAtomic(this.file, JSON.stringify(index), { mode: 0o600 })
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

  private async append(item: History, input: string, kind: Entry['kind'], time: number) {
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
    await writeFileAtomic(this.blob(hash), data, { mode: 0o600 })
    const merge = last?.kind === 'auto' && kind === 'auto' && time - last.started < autoWindow
    if (merge || (protect && last?.hash === hash)) item.versions.pop()
    item.versions.push({ hash, kind, time, bytes: data.length, started: merge ? last.started : time })
  }

  canConfirm(pathname: string) { return this.automatic.has(digest(pathname)) }

  needsOriginal(pathname: string) { return !this.known.has(digest(pathname)) }

  skip(pathname: string, issue: VersionIssue) {
    void this.queue(async() => { this.issues.set(pathname, issue) })
  }

  record(pathname: string, content: string | BaselineCapture, source: SaveSource, previous?: BaselineCapture,
    baseline?: DiskBaseline | null, written?: DiskBaseline, confirmOnly = false): void {
    const time = Date.now()
    if (source === 'auto') this.automatic.add(digest(pathname))
    void this.queue(async() => {
      const index = await this.load()
      const before = hashes(index)
      const key = digest(pathname)
      const item = index[key] ??= { pathname, versions: [] }
      const decoded = typeof content === 'string' ? { text: content } : content.decode(written ?? null)
      const text = decoded.text
      if (confirmOnly) {
        const last = item.versions.at(-1)
        if (text === undefined || last?.kind !== 'auto' || last.hash !== digest(text.replace(/\r\n?/g, '\n'))) return
      }
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      let skipped: VersionIssue | undefined
      if (!item.versions.length && previous) {
        const old = previous.decode(baseline ?? null)
        skipped = old.text === undefined ? old.issue : await this.append(item, old.text, 'baseline', time)
      }
      const issue = text === undefined ? decoded.issue : await this.append(item, text, source, time)
      await this.commit(index, before)
      const warning = issue ?? skipped
      if (warning) this.issues.set(pathname, warning)
      else this.issues.delete(pathname)
    }).catch(() => { this.issues.set(pathname, 'storage') })
  }

  protect(pathname: string, text: string) {
    return this.queue(async() => {
      const index = await this.load()
      const before = hashes(index)
      const key = digest(pathname)
      const item = index[key] ??= { pathname, versions: [] }
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const issue = await this.append(item, text, 'protection', Date.now())
      if (issue) throw new Error(issue)
      const saved = item.versions.at(-1)
      if (!saved) throw new Error('Missing protection version')
      await this.commit(index, before)
      if (!item.versions.includes(saved)) throw new Error('Protection exceeds quota')
      await this.readBlob(saved.hash)
    })
  }

  list(pathname: string): Promise<VersionList> {
    return this.queue(async() => {
      const index = await this.load()
      const versions = index[digest(pathname)]?.versions ?? []
      const entries = versions.filter(v => v.time >= Date.now() - lifetime)
        .map(({ hash, time, kind }) => ({ hash, time, kind })).reverse()
      return { entries, issue: this.issues.get(pathname) }
    })
  }

  read(pathname: string, hash: string) {
    return this.queue(async() => {
      const index = await this.load()
      const item = index[digest(pathname)]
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
        const pathname = path.join(move.destination.canonicalPath, path.relative(move.destination.path, destination))
        const next = digest(pathname)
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
