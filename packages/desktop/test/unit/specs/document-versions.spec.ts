import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import iconv from 'iconv-lite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BaselineCapture, DocumentVersions, encodedBaseline } from 'main_renderer/applicationState/documentVersions'
import { versionByteLimit, versionIssue } from '@shared/documentVersions'
import { lineComparison, restoreVersion } from '@/components/history/versionActions'

let root: string
let file: string
let store: DocumentVersions
let limit: number

beforeEach(async() => {
  root = await mkdtemp(join(tmpdir(), 'autumnmark-versions-'))
  file = join(root, 'document.md')
  limit = 200 * 1024 * 1024
  store = new DocumentVersions(root, () => limit)
})
afterEach(async() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await store.flush()
  await rm(root, { recursive: true, force: true })
})
const versions = async(pathname = file) => {
  const { entries } = await store.list(pathname)
  return Promise.all(entries.map(async entry => [entry.kind, await store.read(pathname, entry.hash)]))
}

test('the original encoding belongs to the verified baseline even after switching the output to UTF-8', async() => {
  const rawEncoding = { encoding: 'utf16le', isBom: true }
  const bytes = iconv.encode('初稿\r\n', rawEncoding.encoding, { addBOM: true })
  const rawSha256 = createHash('sha256').update(bytes).digest('hex')
  const baseline = { exists: true as const, sizeBytes: bytes.length, mtimeMs: 0, rawEncoding, rawSha256 }
  const capture = new BaselineCapture()
  capture.append(bytes.subarray(0, 3))
  capture.append(bytes.subarray(3))
  expect(capture.decode({ ...baseline, rawSha256: 'wrong' }).issue).toBe('encoding')
  expect(capture.decode({ ...baseline, rawEncoding: undefined }).issue).toBe('encoding')
  store.record(file, '修改\n', 'auto', capture, baseline)
  store.record(file, '终稿\r\n', 'auto', capture, baseline)
  store.record(file, '终稿\n', 'manual')
  expect(await versions()).toEqual([['manual', '终稿\n'], ['baseline', '初稿\n']])
})

test('confirming unchanged paged bytes preserves the disk encoding and promotes the matching autosave', async() => {
  const format = { encoding: 'utf16le', isBom: true }
  const bytes = iconv.encode('文件\r\n', format.encoding, { addBOM: true })
  const disk = encodedBaseline({ exists: true, sizeBytes: bytes.length, mtimeMs: 0, fileVersion: 'a'.repeat(64) }, format)
  const output = BaselineCapture.fromRead(bytes)
  store.record(file, output, 'auto', undefined, null, disk)
  store.record(file, output, 'manual', undefined, null, encodedBaseline(disk), true)
  expect(await versions()).toEqual([['manual', '文件\n']])
  expect(output.decode(encodedBaseline(disk, { encoding: 'utf8' })).issue).toBe('encoding')
  expect(output.decode(disk).text).toBe('文件\r\n')
})

test('a failed baseline read is distinct from a verified empty file', () => {
  const disk = encodedBaseline({ exists: true, sizeBytes: 0, mtimeMs: 0, fileVersion: 'b'.repeat(64) }, { encoding: 'utf8' })
  expect(BaselineCapture.fromRead(Buffer.alloc(0)).decode(disk)).toEqual({ text: '' })
  expect(BaselineCapture.fromRead(undefined).decode(disk)).toEqual({ issue: 'encoding' })
})

test('five minute windows do not slide, and manual and protection versions stop merging', async() => {
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  store.record(file, 'one', 'auto')
  clock.mockReturnValue(start + 299999)
  store.record(file, 'two', 'auto')
  clock.mockReturnValue(start + 300000)
  store.record(file, 'three', 'auto')
  store.record(file, 'four', 'manual')
  store.record(file, 'five', 'auto')
  await store.protect(file, 'five')
  store.record(file, 'six', 'auto')
  expect(await versions()).toEqual([['auto', 'six'], ['protection', 'five'], ['manual', 'four'], ['auto', 'three'], ['auto', 'two']])
})

test('pruning keeps 30 records, expires old copies and serializes clearing with pending writes', async() => {
  const start = Date.now()
  for (let i = 0; i < 32; i++) store.record(file, String(i), 'manual')
  const entries = (await store.list(file)).entries
  expect(entries).toHaveLength(30)
  const pinned = await store.read(file, entries[29].hash)
  await store.protect(file, 'dirty')
  expect(pinned).toBe('2')
  await expect(store.read(file, entries[29].hash)).rejects.toThrow()
  vi.spyOn(Date, 'now').mockReturnValue(start + 31 * 86400000)
  expect(await store.maintain()).toBe(0)
  store.record(file, 'new', 'auto')
  await store.clear()
  expect(await versions()).toEqual([])
  expect(await readdir(root)).toEqual(['index.json'])
})

test('a smaller global quota drops only the oldest entry and counts shared blobs once', async() => {
  const other = join(root, 'other.md')
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  store.record(file, 'aaa', 'manual')
  const bytes = await store.maintain()
  clock.mockReturnValue(start + 1)
  store.record(other, 'bbb', 'manual')
  clock.mockReturnValue(start + 2)
  store.record(file, 'ccc', 'manual')
  store.record(other, 'ccc', 'manual')
  expect(await store.maintain()).toBe(bytes * 3)
  limit = bytes * 2
  expect(await store.maintain()).toBe(limit)
  expect(await versions()).toEqual([['manual', 'ccc']])
  expect(await versions(other)).toEqual([['manual', 'ccc'], ['manual', 'bbb']])
})

test('directory moves preserve existing destination history and isolate reads by document', async() => {
  const location = (name: string) => ({ path: name, canonicalPath: name, key: name })
  const moved = join(root, 'sub')
  const old = join(root, 'from')
  store.record(join(old, 'a'), 'A', 'manual')
  store.record(join(old, 'b'), 'B', 'manual')
  store.record(join(moved, 'b'), 'existing', 'manual')
  await store.move({ source: location(old), destination: location(moved) })
  expect(await versions(join(moved, 'a'))).toEqual([['manual', 'A']])
  expect(await versions(join(moved, 'b'))).toEqual([['manual', 'existing']])
  const entry = (await store.list(join(moved, 'a'))).entries[0]
  await expect(store.read(join(moved, 'b'), entry.hash)).rejects.toThrow()
  await expect(store.read(file, '../index.json')).rejects.toThrow()
})

test('rejects oversized UTF-8 text, broken media references and corrupt data', async() => {
  expect(versionIssue('a'.repeat(versionByteLimit))).toBeUndefined()
  expect(versionIssue('汉'.repeat(versionByteLimit / 2))).toBe('oversize')
  expect(versionIssue('~ami-' + 'f'.repeat(64) + '~')).toBe('media')
  store.record(file, 'old', 'manual')
  const entry = (await store.list(file)).entries[0]
  await writeFile(join(root, entry.hash + '.gz'), 'broken')
  await expect(store.read(file, entry.hash)).rejects.toThrow()
  await writeFile(join(root, 'index.json'), '{')
  store.record(file, 'still saved', 'manual')
  await expect(store.protect(file, 'dirty')).rejects.toThrow()
  await expect(store.list(file)).rejects.toThrow()
  await store.clear()
  expect(await versions()).toEqual([])
})

test('restore protects unsaved text and aborts on tab switches, failed protection and last-moment edits', async() => {
  const target = { id: 'note', pathname: file }
  const edit = vi.fn()
  let active = true
  await expect(restoreVersion(target, 'dirty', 'old', () => active, async() => { active = false }, edit)).rejects.toThrow()
  await expect(restoreVersion(target, 'dirty', 'old', () => true, async() => { throw new Error('full') }, edit)).rejects.toThrow()
  expect(edit).not.toHaveBeenCalled()
  const protect = (target: { pathname: string }, text: string) => store.protect(target.pathname, text)
  await expect(restoreVersion(target, 'dirty', 'old', () => true, protect, (_, prepare) => {
    prepare('new edit')
  })).rejects.toThrow()
  await restoreVersion(target, 'dirty', 'old', () => true, protect, (_, prepare) => {
    expect(prepare('dirty')).toEqual([{ start: 0, end: 5, text: 'old' }])
  })
  expect(await versions()).toEqual([['protection', 'dirty']])
})

test('a rejected snapshot preserves the entire index and leaves no new blob', async() => {
  limit = 80
  store.record(file, 'original', 'manual')
  await store.flush()
  const before = await readFile(join(root, 'index.json'))
  const names = await readdir(root)
  const other = join(root, 'other.md')
  const big = Array.from({ length: 300 }, (_, i) => i).join(',')
  await expect(store.protect(other, big)).rejects.toThrow('Protection exceeds quota')
  store.record(other, big, 'manual')
  await store.flush()
  expect(await readFile(join(root, 'index.json'))).toEqual(before)
  expect(await readdir(root)).toEqual(names)
  expect(await versions()).toEqual([['manual', 'original']])
})

test.each(['distinct', 'missing'])('isolates Windows history for %s case variants', async mode => {
  const other = join(root, 'Document.md')
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => {
    if (mode === 'missing') throw new Error('ENOENT')
    return p
  }) as typeof realpathSync.native)
  store.record(other, 'upper', 'auto')
  await store.flush()
  const indexFile = join(root, 'index.json')
  const index = JSON.parse(await readFile(indexFile, 'utf8'))
  const legacyKey = createHash('sha256').update(other.toLowerCase()).digest('hex')
  await writeFile(indexFile, JSON.stringify({ [legacyKey]: Object.values(index)[0] }))
  expect(store.needsOriginal(file)).toBe(true)
  expect(store.canConfirm(file)).toBe(false)
  store.record(file, 'lower', 'manual')
  await store.maintain()
  expect(await versions(file)).toEqual([['manual', 'lower']])
  expect(await versions(other)).toEqual([['auto', 'upper']])
  const { entries } = await store.list(other)
  await expect(store.read(file, entries[0].hash)).rejects.toThrow('Version unavailable')
})

test('migrates differently cased legacy keys when Windows confirms the same file', async() => {
  await writeFile(file, '')
  if (process.platform !== 'win32') {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    vi.spyOn(realpathSync, 'native').mockReturnValue(file)
  }
  store.record(file, 'one', 'manual')
  store.record(file, 'two', 'auto')
  await store.flush()
  const indexFile = join(root, 'index.json')
  const index = JSON.parse(await readFile(indexFile, 'utf8'))
  const { versions: entries } = index[Object.keys(index)[0]]
  const legacy = [file, file.toUpperCase()].map((pathname, i) => [
    createHash('sha256').update(pathname).digest('hex'), { pathname, versions: [entries[i]] }
  ])
  await writeFile(indexFile, JSON.stringify(Object.fromEntries(legacy)))
  await store.maintain()
  expect(Object.keys(JSON.parse(await readFile(indexFile, 'utf8')))).toHaveLength(1)
  expect(store.canConfirm(file.toUpperCase())).toBe(true)
  expect(await versions(file.toLowerCase())).toEqual([['auto', 'two'], ['manual', 'one']])
})

test('comparison preserves context and falls back on byte and line budgets', () => {
  expect(lineComparison('a\r\nb', 'a\nc')).toBe('  a\n- b\n+ c')
  expect(lineComparison('a', 'b'.repeat(524289))).toBeUndefined()
  expect(lineComparison('a\n'.repeat(2000), 'b')).toBeUndefined()
})
