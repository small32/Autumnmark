// @vitest-environment node
import { link, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeMarkdownFile } from 'main_renderer/filesystem/markdown'
import { writeFileChunks } from 'main_renderer/filesystem'

vi.mock('ced', () => ({ default: () => 'UTF-8' }))

const options = { encoding: { encoding: 'utf8', isBom: false }, lineEnding: 'lf' as const, adjustLineEndingOnSave: false }
let directory: string
let pathname: string

beforeEach(async() => {
  directory = await mkdtemp(join(tmpdir(), 'autumnmark-created-'))
  pathname = join(directory, '文档.md')
  await writeFile(pathname, 'original')
  await utimes(pathname, new Date(), new Date('2020-01-01'))
})

afterEach(async() => {
  await rm(directory, { recursive: true, force: true })
})

it('keeps the same file and creation time for every hard link', async() => {
  const alias = join(directory, 'alias.md')
  await link(pathname, alias)
  const original = await stat(pathname, { bigint: true })
  await writeMarkdownFile(alias, 'edited', options)
  expect(await stat(alias, { bigint: true })).toMatchObject({ ino: original.ino, birthtimeNs: original.birthtimeNs })
  expect(await readFile(pathname, 'utf8')).toBe('edited')
})

describe.runIf(process.platform === 'win32' || process.platform === 'darwin')('document creation time', () => {
  it('keeps the original timestamp across ordinary and verified saves while updating mtime', async() => {
    const original = await stat(pathname, { bigint: true })
    const verify = vi.fn(async() => {})
    for (const beforeReplace of [undefined, verify]) {
      await utimes(pathname, original.atime, original.mtime)
      const before = await stat(pathname, { bigint: true })
      await writeMarkdownFile(pathname, 'edited', options, beforeReplace)
      const saved = await stat(pathname, { bigint: true })
      expect(saved.birthtimeNs).toBe(original.birthtimeNs)
      expect(saved.mtimeNs).toBeGreaterThan(before.mtimeNs)
      expect(saved.ino).not.toBe(before.ino)
      expect(await readFile(pathname, 'utf8')).toBe('edited')
    }
    expect(verify).toHaveBeenCalledOnce()
  })

  it('uses the destination creation time only when overwriting an existing file', async() => {
    const copy = join(directory, 'copy.md')
    const original = await stat(pathname, { bigint: true })
    // Two files can have identical birth times within a Windows clock tick.
    await setTimeout(20)
    await writeMarkdownFile(copy, 'copy', { ...options, previousPath: pathname })
    const created = await stat(copy, { bigint: true })
    expect(created.birthtimeNs).toBeGreaterThan(original.birthtimeNs)
    await writeMarkdownFile(copy, 'updated copy', { ...options, previousPath: pathname })
    expect((await stat(copy, { bigint: true })).birthtimeNs).toBe(created.birthtimeNs)
    expect(await readFile(pathname, 'utf8')).toBe('original')
  })

  it('keeps the original intact when verification fails', async() => {
    const original = await stat(pathname, { bigint: true })
    async function* chunks() {
      yield Buffer.from('one')
      yield Buffer.from('two')
    }
    await expect(writeFileChunks(pathname, chunks(), async() => {
      throw new Error('conflict')
    })).rejects.toThrow('conflict')
    expect(await stat(pathname, { bigint: true })).toMatchObject({
      ino: original.ino, birthtimeNs: original.birthtimeNs, mtimeNs: original.mtimeNs
    })
    expect(await readFile(pathname, 'utf8')).toBe('original')
    expect(await readdir(directory)).toEqual(['文档.md'])
  })

  it('still saves the document if native timestamp support is unavailable', async() => {
    vi.resetModules()
    vi.doMock('koffi', () => { throw new Error('Native binding unavailable') })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { writeMarkdownFile } = await import('main_renderer/filesystem/markdown')
      await writeMarkdownFile(pathname, 'saved', options)
      expect(warning).toHaveBeenCalledWith('Could not preserve the file creation time', expect.any(Error))
      expect(await readFile(pathname, 'utf8')).toBe('saved')
      expect(await readdir(directory)).toEqual(['文档.md'])
    } finally {
      warning.mockRestore()
      vi.doUnmock('koffi')
      vi.resetModules()
    }
  })
})
