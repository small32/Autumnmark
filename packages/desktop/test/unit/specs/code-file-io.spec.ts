import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadMarkdownFile, readMarkdownSource, writeMarkdownFile } from 'main_renderer/filesystem/markdown'
import { DocumentWriteCoordinator } from 'main_renderer/filesystem/documentWrites'

// CI skips native builds; these cases exercise UTF-8 file IO, not encoding detection.
vi.mock('ced', () => ({ default: () => 'UTF-8' }))
vi.mock('electron-log', () => ({ default: { error: vi.fn() } }))

const directories: string[] = []
const tempDirectory = () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'marktext-code-io-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const utf8 = { encoding: 'utf8', isBom: false }
const diskVideoReference = (digest: string) =>
  `data:video/mp4;am-size=4;base64,AAAA~amv-${digest}~`

describe('code file IO', () => {
  it('writes code content verbatim without Markdown video expansion', async() => {
    const pathname = path.join(tempDirectory(), 'script.py')
    const content = `# keep the literal reference\nsrc="${diskVideoReference('a'.repeat(64))}"\n`
    await writeMarkdownFile(pathname, content, { adjustLineEndingOnSave: false, lineEnding: 'lf', encoding: utf8 })
    expect(readFileSync(pathname, 'utf8')).toBe(content)
  })

  it('keeps the source document kind on Save As so code never expands video', async() => {
    const directory = tempDirectory()
    const source = path.join(directory, 'script.py')
    const destination = path.join(directory, 'renamed.md')
    const content = `x = "${diskVideoReference('b'.repeat(64))}"`
    writeFileSync(source, content)
    await writeMarkdownFile(destination, content, {
      adjustLineEndingOnSave: false,
      lineEnding: 'lf',
      encoding: utf8,
      previousPath: source
    })
    expect(readFileSync(destination, 'utf8')).toBe(content)
  })

  it('applies line ending and BOM policy to code saves', async() => {
    const pathname = path.join(tempDirectory(), 'config.json')
    await writeMarkdownFile(pathname, '{"a":1}\n', {
      adjustLineEndingOnSave: true,
      lineEnding: 'crlf',
      encoding: { encoding: 'utf8', isBom: true }
    })
    const buffer = readFileSync(pathname)
    expect(buffer.subarray(0, 3).equals(Buffer.from([0xEF, 0xBB, 0xBF]))).toBe(true)
    expect(buffer.subarray(3).toString('utf8')).toBe('{"a":1}\r\n')
  })

  it('rejects a lossy code save without creating the file', async() => {
    const pathname = path.join(tempDirectory(), 'script.py')
    await expect(
      writeMarkdownFile(pathname, 'print("😀")', { adjustLineEndingOnSave: false, lineEnding: 'lf', encoding: { encoding: 'cp1252', isBom: false } })
    ).rejects.toMatchObject({ name: 'EncodingLossError' })
    expect(existsSync(pathname)).toBe(false)
  })

  it('reads code files with their baseline and without video streaming', async() => {
    const pathname = path.join(tempDirectory(), 'script.py')
    const content = '# 中文\r\nprint("ok")\r\n'
    writeFileSync(pathname, content)
    const source = await readMarkdownSource(pathname, false)
    expect(source.markdown).toBe(content)
    expect(source.rawBaseline).toMatchObject({ exists: true, sizeBytes: Buffer.byteLength(content, 'utf8') })
  })

  it('loads code files with detected line endings and trailing newlines', async() => {
    const pathname = path.join(tempDirectory(), 'main.rs')
    writeFileSync(pathname, 'fn main() {}\n')
    const document = await loadMarkdownFile(pathname, 'lf')
    expect(document).toMatchObject({ lineEnding: 'lf', adjustLineEndingOnSave: false, trimTrailingNewline: 1 })
  })

  it('distinguishes preserved Markdown paragraphs from an explicit single newline policy', async() => {
    const pathname = path.join(tempDirectory(), 'note.md')
    writeFileSync(pathname, 'Last paragraph\r\n')
    expect((await loadMarkdownFile(pathname, 'lf')).trimTrailingNewline).toBe(2)
    expect((await loadMarkdownFile(pathname, 'lf', false, 1)).trimTrailingNewline).toBe(1)
    expect((await loadMarkdownFile(pathname, 'lf', false, 0)).trimTrailingNewline).toBe(0)
    writeFileSync(pathname, 'Last paragraph')
    expect((await loadMarkdownFile(pathname, 'lf')).trimTrailingNewline).toBe(0)
  })

  it('blocks writes to read-only code documents', async() => {
    const coordinator = new DocumentWriteCoordinator()
    const epoch = coordinator.capture(7, 'code-tab')
    expect(typeof epoch).toBe('number')
    await coordinator.setReadOnly(7, 'code-tab', true)
    expect(coordinator.capture(7, 'code-tab')).toBeNull()
    let wrote = false
    const result = await coordinator.write(7, 'code-tab', epoch ?? 0, async() => { wrote = true })
    expect(result).toBeUndefined()
    expect(wrote).toBe(false)
  })
})
