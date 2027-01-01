// Sandboxed preload: only `electron` can be required, and only a tiny subset of
// `process` is available (platform, versions, env). Everything else lives in
// the main process and is reached via IPC.
//
// All IPC traffic is funneled through the typed generics in
// `@shared/types/ipc` so channel names, argument tuples and return shapes
// are checked at the call site.

import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { IpcRendererEvent } from 'electron'
import type { ContextMenuPopupOptions, MenuTemplate } from '@shared/types/menu'
import type { UploadImageRequest } from '@shared/piclist'
import pathe from 'pathe'
import { createPlatformPath } from 'common/filesystem/platformPath'

import type {
  IpcInvokeChannels,
  IpcSendChannels,
  IpcSyncChannels,
  IpcMainEventChannels,
  BootInfo,
  SaveDialogRequest,
  ClipboardImageWriteOptions
} from '@shared/types/ipc'

type RendererEventListener<K extends keyof IpcMainEventChannels> = (
  event: IpcRendererEvent,
  ...args: IpcMainEventChannels[K]
) => void

// The typed generics above only constrain call sites at compile time. At
// runtime a compromised renderer could pass any string, including Node
// EventEmitter-internal event names — subscribing to `removeListener` would
// let it observe every other subscription, and `removeAllListeners` on such
// names could tear down unrelated machinery. Reject non-string and reserved
// names; a full channel allow-list would need a runtime mirror of the type
// contract and is deliberately not duplicated here.
const RESERVED_CHANNELS = new Set(['newListener', 'removeListener', '__proto__'])
const assertChannel = (channel: unknown): string => {
  if (typeof channel !== 'string' || RESERVED_CHANNELS.has(channel))
    throw new Error(`Invalid IPC channel: ${String(channel)}`)
  return channel
}

const invoke = <K extends keyof IpcInvokeChannels>(
  channel: K,
  ...args: IpcInvokeChannels[K]['args']
): Promise<IpcInvokeChannels[K]['ret']> => ipcRenderer.invoke(assertChannel(channel), ...args)

const send = <K extends keyof IpcSendChannels>(channel: K, ...args: IpcSendChannels[K]): void =>
  ipcRenderer.send(assertChannel(channel), ...args)

// One synchronous handshake at startup so the renderer can read platform/env
// without an `await` from inside Vue computed properties etc.
const bootInfo = ipcRenderer.sendSync('mt::boot-info') as BootInfo | undefined

const ipcWrapper = {
  send,
  sendSync: <K extends keyof IpcSyncChannels>(
    channel: K,
    ...args: IpcSyncChannels[K]['args']
  ): IpcSyncChannels[K]['ret'] => ipcRenderer.sendSync(assertChannel(channel), ...args),
  invoke,
  on: <K extends keyof IpcMainEventChannels>(
    channel: K,
    listener: RendererEventListener<K>
  ): (() => void) => {
    const subscription = (event: IpcRendererEvent, ...args: unknown[]): void => {
      listener(event, ...(args as IpcMainEventChannels[K]))
    }
    ipcRenderer.on(assertChannel(channel), subscription)
    return () => ipcRenderer.removeListener(channel, subscription)
  },
  once: <K extends keyof IpcMainEventChannels>(
    channel: K,
    listener: RendererEventListener<K>
  ): (() => void) => {
    const subscription = (event: IpcRendererEvent, ...args: unknown[]): void => {
      listener(event, ...(args as IpcMainEventChannels[K]))
    }
    ipcRenderer.once(assertChannel(channel), subscription)
    return () => ipcRenderer.removeListener(channel, subscription)
  },
  removeAllListeners: (channel: keyof IpcMainEventChannels | string): void => {
    ipcRenderer.removeAllListeners(assertChannel(channel))
  }
}

const shellAPI = {
  openExternal: (url: string) => invoke('mt::shell::open-external', url),
  showItemInFolder: (fullPath: string) => send('mt::shell::show-item', fullPath),
  openPath: (fullPath: string) => invoke('mt::shell::open-path', fullPath)
}

const clipboardAPI = {
  hasImage: (kind?: 'video') => invoke('mt::clipboard::has-image', kind),
  readImageInput: (kind?: 'video') => invoke('mt::clipboard::image-input', kind),
  writeText: (text: string) => invoke('mt::clipboard::write-text', text),
  readText: () => invoke('mt::clipboard::read-text'),
  readPasteText: () => invoke('mt::clipboard::read-paste-text'),
  guessFilePath: () => invoke('mt::clipboard::guess-file-path'),
  writeImage: (
    bytes: Uint8Array,
    options?: ClipboardImageWriteOptions
  ) => invoke('mt::clipboard::write-image', bytes, options),
  beginImageCopy: (marker?: string) => invoke('mt::clipboard::begin-image-copy', marker),
  cancelImageCopy: (ticket: number) => invoke('mt::clipboard::cancel-image-copy', ticket),
  readImageSource: (src: string) => invoke('mt::clipboard::read-image-source', src)
}

const webFrameAPI = {
  setZoomFactor: (factor: number): void => {
    if (typeof factor === 'number' && factor > 0) webFrame.setZoomFactor(factor)
  },
  setZoomLevel: (level: number): void => {
    if (typeof level === 'number') webFrame.setZoomLevel(level)
  }
}

const webUtilsAPI = {
  dragEmbeddedImage: (src: string, name: string) => invoke('mt::embedded-image::drag', src, name),
  getPathForFile: (file: File): string => webUtils.getPathForFile(file)
}

const windowControlAPI = {
  minimize: () => send('mt::win::minimize'),
  maximize: () => send('mt::win::maximize'),
  unmaximize: () => send('mt::win::unmaximize'),
  toggleMaximize: () => send('mt::win::toggle-maximize'),
  close: () => send('mt::win::close'),
  setFullScreen: (flag: boolean) => send('mt::win::set-fullscreen', flag),
  toggleFullScreen: () => send('mt::win::toggle-fullscreen'),
  isMaximized: () => invoke('mt::win::is-maximized'),
  isFullScreen: () => invoke('mt::win::is-fullscreen'),
  popupMenu: (template: MenuTemplate, options?: ContextMenuPopupOptions) =>
    send('mt::menu::popup', template, options),
  popupApplicationMenu: (position?: { x: number; y: number }) =>
    send('mt::menu::popup-application', position),
  getApplicationMenuCategories: () => invoke('mt::menu::application-categories'),
  openApplicationMenu: () => invoke('mt::menu::open-application'),
  finishApplicationMenu: (serial: number, command: number | null) =>
    invoke('mt::menu::finish-application', serial, command)
}

// Keep pure path predicates synchronous for tab matching without filesystem IPC.
const MARKDOWN_EXTENSIONS = [
  'markdown',
  'mdown',
  'mkdn',
  'md',
  'mkd',
  'mdwn',
  'mdtxt',
  'mdtext',
  'mdx',
  'text',
  'txt'
] as const

const hasMarkdownExtension = (filename: string): boolean => {
  if (!filename || typeof filename !== 'string') return false
  return MARKDOWN_EXTENSIONS.some((ext) => filename.toLowerCase().endsWith(`.${ext}`))
}

const isChildOfDirectory = (dir: string, child: string): boolean => {
  if (!dir || !child) return false
  const relative = pathe.relative(dir, child)
  return !!relative && relative !== '..' && !relative.startsWith('../') && !pathe.isAbsolute(relative)
}

// `pathe.normalize` keeps a trailing separator where node's
// `path.normalize` (used by the main process) strips it; without this the two
// processes disagree on e.g. isSamePathSync('C:\foo\', 'C:\foo').
const stripTrailingSeparator = (p: string): string => {
  if (p.length <= 1) return p
  const stripped = p.replace(/[\\/]+$/, '')
  // Keep drive roots ('C:/') intact.
  return /^[a-zA-Z]:$/.test(stripped) ? p : stripped
}

const isSamePathSync = (pathA: string, pathB: string, isNormalized: boolean = false): boolean => {
  if (!pathA || !pathB) return false
  const a = isNormalized ? pathA : stripTrailingSeparator(pathe.normalize(pathA))
  const b = isNormalized ? pathB : stripTrailingSeparator(pathe.normalize(pathB))
  if (a.length !== b.length) return false
  if (a === b) return true
  if (a.toLowerCase() === b.toLowerCase()) {
    // Case-insensitive filesystem fallback — block briefly on a sync IPC
    // because callers (tab matching) need a boolean answer right now.
    try {
      return ipcRenderer.sendSync('mt::paths::is-same-sync', a, b)
    } catch {
      return false
    }
  }
  return false
}

const fileUtilsAPI = {
  isFile: (p: string) => invoke('mt::fs::is-file', p),
  isDirectory: (p: string) => invoke('mt::fs::is-directory', p),
  emptyDir: (p: string) => invoke('mt::fs::empty-dir', p),
  copy: (src: string, dest: string, overwrite?: boolean) => invoke('mt::fs::copy', src, dest, overwrite),
  copyWithContentHash: (src: string, outputDir: string) =>
    invoke('mt::fs::copy-with-content-hash', src, outputDir),
  ensureDir: (p: string) => invoke('mt::fs::ensure-dir', p),
  createItem: (p: string, type: 'file' | 'directory') => invoke('mt::fs::create-item', p, type),
  move: (src: string, dest: string) => invoke('mt::fs::move', src, dest),
  stat: (p: string) => invoke('mt::fs::stat', p),
  writeFile: (p: string, data: string | Uint8Array) => invoke('mt::fs::write-file', p, data),
  readFile: (p: string, encoding?: string) => invoke('mt::fs::read-file', p, encoding),
  pathExists: (p: string) => invoke('mt::fs::path-exists', p),
  unlink: (p: string) => invoke('mt::fs::unlink', p),
  readdir: (p: string) => invoke('mt::fs::readdir', p),
  isExecutable: (p: string) => invoke('mt::fs::is-executable', p),
  isChildOfDirectory,
  hasMarkdownExtension,
  isSamePathSync,
  // isImageFile needs an fs.statSync; keep it async via IPC.
  isImageFile: (p: string) => invoke('mt::paths::is-image', p),
  MARKDOWN_INCLUSIONS: bootInfo?.MARKDOWN_INCLUSIONS || []
}

const commandAPI = {
  exists: (name: string) => invoke('mt::cmd::exists', name)
}

const i18nAPI = {
  loadTranslations: (language: string) => invoke('mt::i18n::load', language)
}

type RipgrepHandler = (payload: unknown) => void
const ripgrepAPI = {
  start: (req: unknown) => invoke('mt::rg::start', req),
  cancel: (searchId: string) => send('mt::rg::cancel', searchId),
  onMatch: (handler: RipgrepHandler) => {
    const sub = (_e: IpcRendererEvent, payload: unknown) => handler(payload)
    ipcRenderer.on('mt::rg::match', sub)
    return () => ipcRenderer.removeListener('mt::rg::match', sub)
  },
  onProgress: (handler: RipgrepHandler) => {
    const sub = (_e: IpcRendererEvent, payload: unknown) => handler(payload)
    ipcRenderer.on('mt::rg::progress', sub)
    return () => ipcRenderer.removeListener('mt::rg::progress', sub)
  },
  onDone: (handler: RipgrepHandler) => {
    const sub = (_e: IpcRendererEvent, payload: unknown) => handler(payload)
    ipcRenderer.on('mt::rg::done', sub)
    return () => ipcRenderer.removeListener('mt::rg::done', sub)
  },
  onError: (handler: RipgrepHandler) => {
    const sub = (_e: IpcRendererEvent, payload: unknown) => handler(payload)
    ipcRenderer.on('mt::rg::error', sub)
    return () => ipcRenderer.removeListener('mt::rg::error', sub)
  },
  onCancelled: (handler: RipgrepHandler) => {
    const sub = (_e: IpcRendererEvent, payload: unknown) => handler(payload)
    ipcRenderer.on('mt::rg::cancelled', sub)
    return () => ipcRenderer.removeListener('mt::rg::cancelled', sub)
  }
}

const uploaderAPI = {
  uploadImage: (req: UploadImageRequest) => invoke('mt::uploader::upload', req),
  checkPiclist: (url: string) => invoke('mt::uploader::check-piclist', url)
}

const fontsAPI = {
  list: () => invoke('mt::fonts::list')
}

const dialogAPI = {
  showSave: (request: SaveDialogRequest) => invoke('mt::dialog::show-save', request),
  showOpenFile: (request: SaveDialogRequest) => invoke('mt::dialog::show-open-file', request)
}

const diagramAPI = {
  fetchPlantuml: (server: string, encoded: string, format: 'svg' | 'png') =>
    invoke('mt::diagram::fetch-plantuml', server, encoded, format)
}

const electronAPI = {
  ipcRenderer: ipcWrapper,
  shell: shellAPI,
  clipboard: clipboardAPI,
  fetchLinkHtml: (url: string) => invoke('mt::link::fetch-html', url),
  webFrame: webFrameAPI,
  webUtils: webUtilsAPI,
  process: {
    platform: bootInfo?.platform || process.platform,
    arch: bootInfo?.arch,
    versions: bootInfo?.versions || {},
    env: bootInfo?.env || {},
    resourcesPath: bootInfo?.paths?.resources,
    cwd: bootInfo?.paths?.cwd
  },
  paths: bootInfo?.paths || {},
  isUpdatable: !!bootInfo?.isUpdatable,
  canCheckForUpdates: !!bootInfo?.canCheckForUpdates,
  canInstallInPlace: !!bootInfo?.canInstallInPlace,
  windowControl: windowControlAPI,
  dialog: dialogAPI
}

// The sandboxed renderer cannot load node's `path`, so the bridge supplies a
// platform-correct one (POSIX-only `pathe` would make the renderer build `/`
// paths while the watcher/main/OS use `\` on Windows, #5683).
// `pathe.posix` / `pathe.win32` stay unexposed: each self-references
// (`pathe.posix.posix === pathe.posix`), which breaks `contextBridge` cloning.
const pathAPI = createPlatformPath((bootInfo?.platform || process.platform) === 'win32')

// Shared keyboard helpers and bundled packages read `process.platform` at module
// load time. Expose a minimal browser-safe `process` global so those imports
// don't throw before the Vue app can mount.
const processShim = {
  platform: bootInfo?.platform || process.platform,
  arch: bootInfo?.arch,
  versions: bootInfo?.versions || {},
  env: bootInfo?.env || {},
  resourcesPath: bootInfo?.paths?.resources,
  cwd: () => bootInfo?.paths?.cwd,
  nextTick: (fn: (...args: unknown[]) => void, ...args: unknown[]) =>
    Promise.resolve().then(() => fn(...args))
}

try {
  contextBridge.exposeInMainWorld('electron', electronAPI)
  contextBridge.exposeInMainWorld('process', processShim)
  contextBridge.exposeInMainWorld('rgPath', bootInfo?.paths?.ripgrepBinary || '')
  contextBridge.exposeInMainWorld('fileUtils', fileUtilsAPI)
  contextBridge.exposeInMainWorld('path', pathAPI)
  contextBridge.exposeInMainWorld('commandExists', commandAPI)
  contextBridge.exposeInMainWorld('i18nUtils', i18nAPI)
  contextBridge.exposeInMainWorld('ripgrep', ripgrepAPI)
  contextBridge.exposeInMainWorld('uploader', uploaderAPI)
  contextBridge.exposeInMainWorld('fonts', fontsAPI)
  contextBridge.exposeInMainWorld('diagram', diagramAPI)
} catch (error) {
  console.error(error)
}
