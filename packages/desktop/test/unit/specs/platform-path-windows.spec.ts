import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import * as win32 from '@jsr/std__path/windows'
import { createPlatformPath } from 'common/filesystem/platformPath'

// Path-consistency gate for the "native window.path" follow-up (#5683): drive
// the real stores with a Windows path module so every path the renderer builds
// is byte-identical to the native paths the watcher/main send. If this holds,
// the separator-normalization patches (`isSamePath` at these sites,
// `toNativePath`, `isPathWithinRoot` folding) are redundant and can be dropped.

const win = globalThis as unknown as { window: Record<string, unknown> }
win.window = win.window ?? {}
win.window.marktext = { env: { windowId: 1 } }
win.window.DIRNAME = ''
win.window.path = {
  sep: win32.SEPARATOR,
  delimiter: win32.DELIMITER,
  normalize: (p: string) => win32.normalize(p),
  dirname: (p: string) => win32.dirname(p),
  basename: (p: string, ext?: string) => win32.basename(p, ext),
  extname: (p: string) => win32.extname(p),
  join: (...parts: string[]) => win32.join(...parts),
  resolve: (...parts: string[]) => win32.resolve(...parts),
  isAbsolute: (p: string) => win32.isAbsolute(p),
  relative: (from: string, to: string) => win32.relative(from, to)
}
win.window.fileUtils = {
  MARKDOWN_INCLUSIONS: ['*.md'],
  hasMarkdownExtension: (name: string) => name.toLowerCase().endsWith('.md'),
  isSamePathSync: (a: string, b: string) =>
    !!a && !!b && win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase(),
  pathExists: () => Promise.resolve(false),
  move: () => Promise.resolve(),
  createItem: () => Promise.resolve(),
  ensureDir: () => Promise.resolve()
}
win.window.electron = {
  process: { platform: 'win32', env: {} },
  clipboard: { writeText: () => {} },
  ipcRenderer: {
    on: () => {},
    send: () => {},
    invoke: () => Promise.resolve(false)
  }
}

vi.mock('@/services/notification', () => ({
  default: { notify: vi.fn(), name: 'notify' }
}))

const treeCtrl = await import('@/store/treeCtrl')
const { useProjectStore } = await import('@/store/project')
const { default: bus } = await import('@/bus')
const { useEditorStore } = await import('@/store/editor')
const { isPathWithinRoot, shouldTrashSelection } = await import('@/components/sideBar/trashKey')

const NATIVE_ROOT = 'C:\\Users\\test\\proj'
const ROOT = win32.normalize(NATIVE_ROOT)

interface TestFolder {
  pathname: string
  name: string
  isDirectory: true
  isFile: false
  isMarkdown: false
  folders: TestFolder[]
  files: TestFile[]
}
interface TestFile {
  pathname: string
  name: string
  isFile: true
  isDirectory: false
  isMarkdown: boolean
}

const makeTree = (): TestFolder => ({
  pathname: ROOT,
  name: 'proj',
  isDirectory: true,
  isFile: false,
  isMarkdown: false,
  folders: [],
  files: []
})

const markdownFile = (pathname: string, mtimeMs = 0): TestFile & { mtimeMs: number } => ({
  pathname,
  name: win32.basename(pathname),
  isFile: true,
  isDirectory: false,
  isMarkdown: true,
  mtimeMs
})

describe('path consistency with a native win32 window.path (#5683)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => vi.restoreAllMocks())

  it('builds folder/file node paths byte-identical to the watcher paths', () => {
    const tree = makeTree()
    treeCtrl.addDirectory(tree as never, { pathname: `${NATIVE_ROOT}\\pkg` })
    treeCtrl.addFile(tree as never, markdownFile(`${NATIVE_ROOT}\\pkg\\a.md`) as never)

    expect(tree.folders[0].pathname).toBe(`${NATIVE_ROOT}\\pkg`)
    expect((tree.folders[0].files[0] as TestFile).pathname).toBe(`${NATIVE_ROOT}\\pkg\\a.md`)
  })

  it('renames and removes folders/files with plain path equality', () => {
    const tree = makeTree()
    treeCtrl.addDirectory(tree as never, { pathname: `${NATIVE_ROOT}\\pkg` })
    treeCtrl.addFile(tree as never, markdownFile(`${NATIVE_ROOT}\\pkg\\a.md`) as never)

    treeCtrl.unlinkDirectory(tree as never, { pathname: `${NATIVE_ROOT}\\pkg` })
    treeCtrl.addDirectory(tree as never, { pathname: `${NATIVE_ROOT}\\pkg2` })
    treeCtrl.addFile(tree as never, markdownFile(`${NATIVE_ROOT}\\a.md`) as never)
    treeCtrl.unlinkFile(tree as never, { pathname: `${NATIVE_ROOT}\\a.md` })

    expect(tree.folders.map((f) => f.name)).toEqual(['pkg2'])
    expect(tree.files).toHaveLength(0)
  })

  it('finds a file for an mtime update by its native path', () => {
    const tree = makeTree()
    const file = markdownFile(`${NATIVE_ROOT}\\a.md`, 1)
    treeCtrl.addFile(tree as never, file as never)

    treeCtrl.updateFileMtime(tree as never, { pathname: `${NATIVE_ROOT}\\a.md`, mtimeMs: 42 }, 'modified', 'asc')

    expect((tree.files[0] as TestFile & { mtimeMs: number }).mtimeMs).toBe(42)
  })

  it('opens each created file without waiting for a directory watcher event', async() => {
    const store = useProjectStore()
    const send = vi.spyOn(window.electron.ipcRenderer, 'send')
    const createItem = vi.spyOn(window.fileUtils, 'createItem')
    const driveRoot = 'C:\\'
    const first = win32.join(driveRoot, 'note.md')
    const second = win32.join(driveRoot, 'second.md')
    store.createCache = { dirname: driveRoot, type: 'file' }
    await store.CREATE_FILE_DIRECTORY('note')
    store.createCache = { dirname: driveRoot, type: 'file' }
    await store.CREATE_FILE_DIRECTORY('second')

    expect(createItem.mock.calls).toEqual([[first, 'file'], [second, 'file']])
    expect(send.mock.calls).toEqual([['mt::open-file', first, {}], ['mt::open-file', second, {}]])
  })

  it('retains a newer clipboard entry when an earlier paste completes', async() => {
    const store = useProjectStore()
    let finishMove = () => {}
    const move = vi.spyOn(window.fileUtils, 'move').mockImplementationOnce(() => new Promise<void>(resolve => {
      finishMove = resolve
    }))
    const stop = store.LISTEN_FOR_SIDEBAR_CONTEXT_MENU()
    try {
      const first = win32.join(ROOT, 'first.md')
      const second = win32.join(ROOT, 'second.md')
      const target = win32.join(ROOT, 'sub')
      store.CHANGE_CLIPBOARD({ type: 'cut', src: first })
      store.CHANGE_ACTIVE_ITEM({ pathname: target, isDirectory: true })
      bus.emit('SIDEBAR::paste')
      expect(move).toHaveBeenCalledWith(first, win32.join(target, 'first.md'))

      store.CHANGE_CLIPBOARD({ type: 'copy', src: second })
      finishMove()
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(store.clipboard).toEqual({ type: 'copy', src: second })
    } finally {
      finishMove()
      stop()
    }
  })

  it('renames tabs and tracks save status across Windows path casing changes', () => {
    const store = useEditorStore()
    const oldPath = `${NATIVE_ROOT}\\a.md`
    const newPath = `${NATIVE_ROOT}\\renamed.md`
    store.tabs = [{ id: 't1', pathname: oldPath, filename: 'a.md', isSaved: true }] as never

    store.RENAME_IF_NEEDED({ src: oldPath.toUpperCase(), dest: newPath })
    expect(store.tabs[0].pathname).toBe(newPath)

    store.SET_SAVE_STATUS_WHEN_REMOVE({ pathname: newPath.toUpperCase() })
    expect(store.tabs[0].isSaved).toBe(false)
  })

  it('stops a second rename of the same file from re-matching', () => {
    const store = useEditorStore()
    const path1 = `${NATIVE_ROOT}\\a.md`
    const path2 = `${NATIVE_ROOT}\\b.md`
    store.tabs = [{ id: 't1', pathname: path1, filename: 'a.md', isSaved: true }] as never

    store.RENAME_IF_NEEDED({ src: path1, dest: path2 })
    store.RENAME_IF_NEEDED({ src: path2, dest: `${NATIVE_ROOT}\\c.md` })

    expect(store.tabs[0].pathname).toBe(`${NATIVE_ROOT}\\c.md`)
  })

  it('keeps the Delete/F2 root guard working with native paths', () => {
    expect(isPathWithinRoot(`${NATIVE_ROOT}\\a.md`, ROOT, win32.SEPARATOR)).toBe(true)
    expect(isPathWithinRoot(`${NATIVE_ROOT}\\sub\\a.md`, ROOT, win32.SEPARATOR)).toBe(true)
    expect(isPathWithinRoot('C:\\Users\\other\\a.md', ROOT, win32.SEPARATOR)).toBe(false)
    expect(
      shouldTrashSelection({
        key: 'Delete',
        metaKey: false,
        isMac: false,
        selection: { pathname: `${NATIVE_ROOT}\\a.md`, isFile: true },
        projectRootPath: ROOT,
        pathSeparator: win32.SEPARATOR,
        isEditingName: false,
        editableTarget: false
      })
    ).toBe(true)
  })
})

// `common/*` helpers such as `common/envPaths` import the bare `path` specifier,
// which the renderer build aliases to a module backed by `createPlatformPath`.
// Both branches must produce the matching platform representation.
describe('createPlatformPath', () => {
  it('picks a native win32 implementation on Windows', () => {
    const path = createPlatformPath(true)
    expect(path.sep).toBe('\\')
    expect(path.delimiter).toBe(';')
    expect(path.join('C:/Users/test/proj', 'pkg')).toBe('C:\\Users\\test\\proj\\pkg')
    expect(path.normalize('C:/Users/test/proj')).toBe('C:\\Users\\test\\proj')
    expect(path.relative('C:\\a\\b', 'C:\\a\\b\\c')).toBe('c')
    expect(path.basename('C:\\a\\b\\c.md')).toBe('c.md')
  })

  it('keeps POSIX behavior elsewhere', () => {
    const path = createPlatformPath(false)
    expect(path.sep).toBe('/')
    expect(path.delimiter).toBe(':')
    expect(path.join('/a/b', 'c')).toBe('/a/b/c')
  })
})
