
import { stat } from 'fs/promises'
import path from 'path'
import {
  BrowserWindow,
  app,
  dialog,
  shell,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItem,
  type WebContents
} from 'electron'
import log from 'electron-log'
import { isDirectory, isDirectory2, isFile } from 'common/filesystem'
import {
  MARKDOWN_EXTENSIONS,
  isDangerousExecutableFile,
  isMarkdownFile,
  isCodeFile
} from 'common/filesystem/paths'
import { checkUpdates, userSetting } from './marktext'
import { COMMANDS } from '../../commands'
import type { CommandManager } from '../../commands'
import { CODE_EXTENSIONS } from '@shared/sourceView'
import { EXTENSION_HASN, PANDOC_EXTENSIONS, URL_REG } from '../../config'
import { normalizeAndResolvePath, resolveLocalLinkTarget, writeFile, writeFileChunks } from '../../filesystem'
import { expandDiskVideos } from '../../filesystem/diskVideo'
import { diskVideoReferences } from '@shared/diskVideo'
import { BufferedPdfLimitError, renderBufferedPDF, renderExportPDF, type BufferedPdfSource } from '../../filesystem/pdfExport'
import { LARGE_FILE_PDF_LIMIT_GIB, LARGE_FILE_PDF_MAX_BYTES } from '@shared/largeFile'
import type { BufferedPdfRequest } from '@shared/types/pdfExport'

import { documentWrites } from '../../filesystem/documentWrites'
import { getPath } from '../../utils'
import pandoc, {
  PANDOC_EXPORT_FORMATS,
  formatLinksMedia,
  getPandocLanguage,
  getPandocReader,
  getReaderExtensions,
  listLinkedMedia,
  shouldMirrorMedia
} from '../../utils/pandoc'
import { t, getCurrentLanguage } from '../../i18n'
import type { PageOptions, PandocExportPayload, TabOptions } from '@shared/types/files'
import type { IpcInvokeChannels } from '@shared/types/ipc'

export interface ManagedFileActions {
  rename(id: string, pathname: string): Promise<void>
  move(id: string): Promise<void>
  bufferedPdfSource(id: string, draft: string): Promise<BufferedPdfSource | undefined>
}
export type ManagedFileActionsProvider = (sender: WebContents) => ManagedFileActions | undefined
let managedFileActions: ManagedFileActionsProvider = () => undefined

type Win = BrowserWindow | null | undefined

const getExportExtensionFilter = (type: string): Electron.FileFilter[] | undefined => {
  if (type === 'pdf') {
    return [
      {
        name: 'Portable Document Format',
        extensions: ['pdf']
      }
    ]
  } else if (type === 'styledHtml') {
    return [
      {
        name: 'Hypertext Markup Language',
        extensions: ['html']
      }
    ]
  }

  return undefined
}

const getPdfPageOptions = (options?: PageOptions): Record<string, unknown> => {
  if (!options) {
    return {}
  }

  const { pageSize, pageSizeWidth, pageSizeHeight, isLandscape } = options
  if (pageSize === 'custom' && pageSizeWidth && pageSizeHeight) {
    return {
      // printToPDF takes inches; the dialog uses millimetres.
      pageSize: { height: pageSizeHeight / 25.4, width: pageSizeWidth / 25.4 },
      landscape: !!isLandscape
    }
  } else {
    return { pageSize, landscape: !!isLandscape }
  }
}

type ExportPayload = IpcInvokeChannels['mt::response-export']['args'][0]

/** A title or heading can carry a slash, a basename what the OS refuses; empty is `Untitled`. */
const sanitizeFilename = (name?: string): string =>
  (name || '').replace(/[/\\:*?"<>|]/g, '-').trim() || 'Untitled'

const handleResponseForExport = async(e: IpcMainInvokeEvent, payload: ExportPayload): Promise<void> => {
  const { type, content, title, pageOptions, bufferedPdf } = payload
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win) {
    return
  }
  let buffer: BufferedPdfSource | undefined
  if (type === 'pdf' && bufferedPdf) {
    try {
      buffer = await managedFileActions(e.sender)?.bufferedPdfSource(bufferedPdf.documentId, bufferedPdf.draft)
      if (!buffer) throw new Error('The selected document is no longer available')
    } catch (error) {
      win.webContents.send('mt::show-notification', { title: 'Export failure', type: 'error', message: String(error) })
      return
    }
  }
  if (buffer && buffer.sizeBytes > LARGE_FILE_PDF_MAX_BYTES) {
    await warnBufferedPdfLimit(win)
    return
  }
  const pathname = buffer?.pathname ?? payload.pathname
  const extension = (EXTENSION_HASN as Record<string, string>)[type]
  const dirname = pathname ? path.dirname(pathname) : getPath('documents')
  const nakedFilename = sanitizeFilename(pathname ? path.basename(pathname, path.extname(pathname)) : title)

  const defaultPath = path.join(dirname, `${nakedFilename}${extension}`)
  let filePath: string | undefined
  try {
    const result = await dialog.showSaveDialog(win, {
      defaultPath,
      filters: getExportExtensionFilter(type)
    })
    if (result.canceled || !result.filePath) return
    filePath = result.filePath.toLowerCase().endsWith(extension) ? result.filePath : result.filePath + extension

    await assertExportDestination(pathname, filePath)
    if (type === 'pdf') {
      // Generate PDF bookmarks from tagged h1–h6 structure (#2989).
      const options: Electron.PrintToPDFOptions = {
        printBackground: true,
        generateTaggedPDF: true,
        generateDocumentOutline: true
      }
      Object.assign(options, getPdfPageOptions(pageOptions))
      const data = buffer && bufferedPdf ? await renderBufferedPDF(buffer.text, {
        ...bufferedPdf, options: { ...bufferedPdf.options, documentPath: buffer.pathname }
      }, options) : content ? await renderExportPDF(content, options) : await win.webContents.printToPDF(options)
      await writeFile(filePath, data, undefined, 'binary')
    } else if (!content) {
      throw new Error('No HTML content found.')
    } else if (diskVideoReferences().test(content)) {
      await writeFileChunks(filePath, expandDiskVideos(content, 'utf8', false))
    } else {
      await writeFile(filePath, content)
    }
    if (!win.isDestroyed()) win.webContents.send('mt::export-success', { type, filePath })
  } catch (err) {
    if (err instanceof BufferedPdfLimitError) {
      await warnBufferedPdfLimit(win)
      return
    }
    log.error('Error while exporting:', err)
    if (win.isDestroyed()) return
    const ERROR_MSG =
      (err instanceof Error && err.message) || `Error happened when export ${filePath ?? defaultPath}`
    win.webContents.send('mt::show-notification', {
      title: 'Export failure',
      type: 'error',
      message: ERROR_MSG
    })
  }
}

async function warnBufferedPdfLimit(win: BrowserWindow): Promise<void> {
  if (win.isDestroyed()) return
  await dialog.showMessageBox(win, {
    type: 'warning',
    title: t('editor.export.error'),
    message: t('largeFile.pdfLimit', { limit: LARGE_FILE_PDF_LIMIT_GIB + ' GiB' }),
    buttons: [t('common.ok')]
  })
}

/** Bodies are HTML and pandoc echoes document text into them, so escape first. */
const escapeNotificationText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const MAX_PANDOC_WARNING_LINES = 5

// The first few warning lines plus a count of the rest — pandoc prints one per link.
const summarizePandocWarnings = (warnings: string): string => {
  const lines = warnings
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const shown = lines.slice(0, MAX_PANDOC_WARNING_LINES).map(escapeNotificationText)
  const hidden = lines.length - MAX_PANDOC_WARNING_LINES
  if (hidden > 0) {
    shown.push(escapeNotificationText(t('dialog.exportWarningMore', { count: hidden })))
  }

  // The body is HTML, so pandoc's line-per-warning output needs explicit breaks.
  return shown.join('<br>')
}

const handlePandocExport = async(e: IpcMainEvent, payload: PandocExportPayload): Promise<void> => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win) return

  const format = PANDOC_EXPORT_FORMATS.find((f) => f.id === payload.target)
  if (!format) {
    log.error(`Unknown pandoc export target: ${payload.target}`)
    return
  }

  const {
    markdown,
    title,
    pathname,
    superSubScript,
    githubAlerts,
    footnote,
    texMathDollars,
    texMathGfm,
    texMathSingleBackslash,
    texMathDoubleBackslash,
    fancyLists
  } = payload
  // The save dialog and pandoc's link resolution both need the document's folder.
  const sourceDir = pathname ? path.dirname(pathname) : undefined
  const stem = sanitizeFilename(pathname ? path.basename(pathname, path.extname(pathname)) : title)
  let filePath = ''
  // Awaited inside the try, so a save the OS refuses becomes a notification.
  try {
    const { filePath: chosen, canceled } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(sourceDir ?? getPath('documents'), `${stem}${format.extension}`),
      filters: [{ name: format.label, extensions: [format.extension.slice(1)] }]
    })
    if (canceled || !chosen || win.isDestroyed()) return
    filePath = chosen
    await assertExportDestination(pathname, filePath)
    // The reader is built once the export is certain: naming `tex_math_gfm` needs pandoc
    // to have answered `--list-extensions`, and a cancelled dialog should not pay for it.
    const reader = getPandocReader(
      {
        superSubScript: superSubScript === true,
        githubAlerts: githubAlerts === true,
        footnotes: footnote === true,
        texMathDollars: texMathDollars === true,
        texMathGfm: texMathGfm === true,
        texMathSingleBackslash: texMathSingleBackslash === true,
        texMathDoubleBackslash: texMathDoubleBackslash === true,
        fancyLists: fancyLists === true
      },
      await getReaderExtensions()
    )
    // The plain-text writers keep images as links, so the pictures are mirrored along.
    const linksMedia = formatLinksMedia(format.target)
    const media = linksMedia ? await listLinkedMedia(markdown, reader) : []

    const { warnings } = await pandoc.toFile(format.target, filePath, markdown, {
      cwd: sourceDir,
      resourcePath: sourceDir,
      mirrorMedia: linksMedia && shouldMirrorMedia(media, sourceDir, filePath),
      reader,
      // Only EPUB takes a title, for its title page; `lang` is the app's, not the spawn locale.
      metadata: {
        ...(format.target === 'epub3' ? { title: title || stem } : {}),
        lang: getPandocLanguage(getCurrentLanguage())
      }
    })

    // Pandoc can exit successfully after replacing unreadable images with alt text; surface its nonblank warnings.
    const message = summarizePandocWarnings(warnings)
    if (message && !win.isDestroyed()) {
      log.warn(`pandoc export warnings for ${filePath}:`, warnings)
      win.webContents.send('mt::show-notification', {
        title: t('dialog.exportWarning'),
        type: 'warning',
        message
      })
    }
    // Whether or not the pictures could be mirrored, the notice has to say they are links.
    if (!win.isDestroyed()) {
      win.webContents.send('mt::export-success', { type: format.id, filePath, linksMedia })
    }
  } catch (err) {
    log.error('Error while exporting with pandoc:', err)
    if (win.isDestroyed()) return
    const ERROR_MSG =
      (err instanceof Error && err.message) || `Error happened when export ${filePath}`
    // pandoc errors run several lines and the body is HTML, so the raw text is the fallback.
    win.webContents.send('mt::show-notification', {
      title: t('editor.export.failed', { type: format.label }),
      type: 'error',
      message: summarizePandocWarnings(ERROR_MSG) || escapeNotificationText(ERROR_MSG)
    })
  }
}

const handleResponseForPrint = async(e: IpcMainInvokeEvent): Promise<void> => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win) {
    return
  }
  await new Promise<void>(resolve => {
    win.webContents.print({ printBackground: true }, () => resolve())
  })
}

const noticePandocNotFound = (win: BrowserWindow, titleKey = 'dialog.importWarning'): void => {
  win.webContents.send('mt::pandoc-not-exists', {
    title: t(titleKey),
    type: 'warning',
    message: t('dialog.installPandoc'),
    time: 10000
  })
}

const openPandocFile = async(windowId: number, pathname: string): Promise<void> => {
  try {
    const data = await pandoc(pathname, 'markdown')
    ipcMain.emit('app-open-markdown-by-id', windowId, data)
  } catch (err) {
    log.error('Error while converting file:', err)
  }
}

ipcMain.handle('mt::response-export', handleResponseForExport)

ipcMain.on('mt::response-pandoc-export', handlePandocExport as Parameters<typeof ipcMain.on>[1])

ipcMain.handle('mt::response-print', handleResponseForPrint)

ipcMain.on('mt::window::drop', async(e, fileList: unknown) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win || !Array.isArray(fileList)) {
    return
  }
  let pandocFile: string | undefined
  for (const file of fileList) {
    if (typeof file !== 'string') continue
    if (isDirectory2(file)) {
      ipcMain.emit('app-add-directory-by-id', win.id, file)
    } else if (isMarkdownFile(file) || isCodeFile(file)) {
      openFileOrFolder(win, file)
    } else if (!pandocFile && PANDOC_EXTENSIONS.some(ext => file.endsWith(ext))) {
      pandocFile = file
    }
  }
  if (pandocFile) {
    const existsPandoc = await pandoc.exists()
    if (existsPandoc) {
      openPandocFile(win.id, pandocFile)
    } else {
      noticePandocNotFound(win)
    }
  }
})

interface RenamePayload {
  id: string
  pathname: string
  newPathname: string
}

ipcMain.on('mt::rename', async(e, { id, newPathname }: RenamePayload) => {
  const operations = managedFileActions(e.sender)
  if (operations) await operations.rename(id, newPathname)
})

ipcMain.on('mt::response-file-move-to', async(e, { id }: { id: string; pathname: string }) => {
  const operations = managedFileActions(e.sender)
  if (operations) await operations.move(id)
})

ipcMain.on('mt::cmd-add-folder', event => {
  addFolder(BrowserWindow.fromWebContents(event.sender))
})

interface FormatLinkPayload {
  data: { href?: string; text?: string }
  dirname?: string
  readOnly?: boolean
}

ipcMain.on('mt::format-link-click', async(e, { data, dirname, readOnly }: FormatLinkPayload) => {
  if (!data || (!data.href && !data.text)) {
    return
  }
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win) {
    return
  }

  const rawUrl = data.href || data.text!
  const urlCandidate = rawUrl.replace(/^<(.+)>$/, '$1') // Replace any <> CommonMark #489
  if (urlCandidate === rawUrl) {
    if (/\s/.test(rawUrl)) {
      win.webContents.send('mt::show-notification', {
        title: 'Links cannot contain spaces',
        type: 'error',
        message:
          'Either URI encode: <code>My%20Link.md</code> <br> or wrap it in brackets: <br> <code><./My Link.md></code>. <br> See CommonMark #488 for details.'
      })
      return
    }
  }

  if (URL_REG.test(urlCandidate)) {
    shell.openExternal(urlCandidate)
    return
  } else if (/^[a-z0-9]+:\/\//i.test(urlCandidate)) {
    return
  }

  const { pathname, anchor } = resolveLocalLinkTarget(urlCandidate, dirname ?? '')
  if (pathname) {
    if (isMarkdownFile(pathname)) {
      const innerWin = BrowserWindow.fromWebContents(e.sender)
      if (innerWin) {
        openFileOrFolder(innerWin, pathname, { anchor, readOnly })
      }
    } else {
      // A link in an untrusted document could point at a co-located script or
      // executable; opening it via the OS shell would run code silently (#3575).
      if (isDangerousExecutableFile(pathname)) {
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning',
          buttons: [t('dialog.cancel'), t('dialog.openAnyway')],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: t('dialog.unsafeFileTitle'),
          message: t('dialog.unsafeFileMessage'),
          detail: t('dialog.unsafeFileDetail', { name: path.basename(pathname) })
        })
        if (response !== 1) {
          return
        }
      }
      shell.openPath(pathname)
    }
  }
})

ipcMain.on('mt::cmd-open-file', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  openFile(win)
})

ipcMain.on('mt::cmd-new-editor-window', () => {
  newEditorWindow()
})

ipcMain.on('mt::cmd-open-folder', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  openFolder(win)
})

ipcMain.on('mt::cmd-close-window', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (win) {
    win.close()
  }
})

ipcMain.on('mt::cmd-import-file', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (win) {
    importFile(win)
  }
})

export const exportFile = (win: Win, type: string): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::show-export-dialog', type)
  }
}

// Pandoc needs Markdown and an output path; renderer HTML/PDF export uses rendered HTML instead.
export const exportWithPandoc = async(win: Win, target: string): Promise<void> => {
  if (!win || !win.webContents) return
  if (!(await pandoc.exists())) return noticePandocNotFound(win, 'dialog.exportWarning')
  win.webContents.send('mt::export-with-pandoc', target)
}

export const importFile = async(win: BrowserWindow | null): Promise<void> => {
  if (!win) {
    return
  }
  const existsPandoc = await pandoc.exists()

  if (!existsPandoc) {
    noticePandocNotFound(win)
    return
  }

  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [
      {
        name: 'All Files',
        extensions: [...PANDOC_EXTENSIONS]
      }
    ]
  })

  if (filePaths && filePaths[0]) {
    openPandocFile(win.id, filePaths[0])
  }
}

export const printDocument = (win: Win): void => {
  if (win) {
    win.webContents.send('mt::show-export-dialog', 'print')
  }
}

export const openFile = async(win: BrowserWindow | null): Promise<void> => {
  if (!win) {
    return
  }
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Markdown, Code',
        extensions: [...MARKDOWN_EXTENSIONS, ...CODE_EXTENSIONS]
      },
      { name: 'Code files', extensions: CODE_EXTENSIONS }
    ]
  })

  if (Array.isArray(filePaths) && filePaths.length > 0) {
    ipcMain.emit('app-open-files-by-id', win.id, filePaths)
  }
}

const folderDialogs = new Set<number>()

export const addFolder = async(win: Win): Promise<void> => {
  if (!win || folderDialogs.has(win.id)) return
  folderDialogs.add(win.id)
  try {
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: t('menu.file.addFolder'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (!win.isDestroyed() && filePaths?.[0]) {
      ipcMain.emit('app-add-directory-by-id', win.id, filePaths[0])
    }
  } catch (error) {
    log.error('Unable to choose a project folder:', error)
    if (!win.isDestroyed()) win.webContents.send('mt::show-notification', {
      title: t('menu.file.addFolder'), type: 'error', message: String(error)
    })
  } finally {
    folderDialogs.delete(win.id)
  }
}

export const openFolder = async(win: BrowserWindow | null): Promise<void> => {
  if (!win) {
    return
  }
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory']
  })

  if (filePaths && filePaths[0]) {
    openFileOrFolder(win, filePaths[0])
  }
}

export const openFileOrFolder = (
  win: BrowserWindow,
  pathname: string,
  options: TabOptions = {}
): void => {
  const resolvedPath = normalizeAndResolvePath(pathname)
  if (isFile(resolvedPath)) {
    ipcMain.emit('app-open-file-by-id', win.id, resolvedPath, options)
  } else if (isDirectory(resolvedPath)) {
    ipcMain.emit('app-open-directory-by-id', win.id, resolvedPath)
  } else {
    console.error(`[ERROR] Cannot open unknown file: "${resolvedPath}"`)
  }
}

export const newBlankTab = (win: Win): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::new-untitled-tab')
  }
}

export const newEditorWindow = (): void => {
  ipcMain.emit('app-create-editor-window')
}

export const recoverDrafts = (win: Win): void => {
  ipcMain.emit('app-recover-drafts', win)
}

export const closeTab = (win: Win): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::editor-close-tab')
  }
}

export const closeWindow = (win: Win): void => {
  if (win) {
    win.close()
  }
}

export const save = (win: Win): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::editor-ask-file-save')
  }
}

export const saveAs = (win: Win): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::editor-ask-file-save-as')
  }
}

export const exportPDF = (win: Win): void => {
  if (win && win.webContents) {
    exportFile(win, 'pdf')
  }
}

export const autoSave = (menuItem: MenuItem, _browserWindow: BrowserWindow | undefined): void => {
  const { checked } = menuItem
  ipcMain.emit('set-user-preference', { autoSave: checked })
}

export const moveTo = (win: Win): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::editor-move-file')
  }
}

export const rename = (win: Win): void => {
  if (win && win.webContents) {
    win.webContents.send('mt::editor-rename-file')
  }
}

export const clearRecentlyUsed = (): void => {
  ipcMain.emit('menu-clear-recently-used')
}

export const loadFileCommands = (
  commandManager: CommandManager,
  getManagedActions: ManagedFileActionsProvider = () => undefined
): void => {
  managedFileActions = getManagedActions
  commandManager.add(COMMANDS.FILE_CHECK_UPDATE, checkUpdates)
  commandManager.add(COMMANDS.FILE_CLOSE_TAB, closeTab)
  commandManager.add(COMMANDS.FILE_CLOSE_WINDOW, closeWindow)
  commandManager.add(COMMANDS.FILE_EXPORT_FILE, exportFile)
  commandManager.add(COMMANDS.FILE_IMPORT_FILE, importFile)
  commandManager.add(COMMANDS.FILE_MOVE_FILE, moveTo)
  commandManager.add(COMMANDS.FILE_NEW_FILE, newEditorWindow)
  commandManager.add(COMMANDS.FILE_NEW_TAB, newBlankTab)
  commandManager.add(COMMANDS.FILE_OPEN_FILE, openFile)
  commandManager.add(COMMANDS.FILE_OPEN_FOLDER, openFolder)
  commandManager.add(COMMANDS.FILE_ADD_FOLDER, addFolder)
  commandManager.add(COMMANDS.FILE_PREFERENCES, userSetting)
  commandManager.add(COMMANDS.FILE_PRINT, printDocument)
  commandManager.add(COMMANDS.FILE_QUIT, app.quit)
  commandManager.add(COMMANDS.FILE_RENAME_FILE, rename)
  commandManager.add(COMMANDS.FILE_SAVE, save)
  commandManager.add(COMMANDS.FILE_SAVE_AS, saveAs)
  commandManager.add(COMMANDS.FILE_EXPORT_FILE_PDF, exportPDF)
}

const documentOwners = new Set<number>()
function registerDocumentOwner(sender: WebContents): void {
  if (documentOwners.has(sender.id)) return
  documentOwners.add(sender.id)
  sender.once('destroyed', () => {
    documentOwners.delete(sender.id)
    documentWrites.clearOwner(sender.id)
  })
}
ipcMain.handle('mt::set-document-read-only', async(event, tabId: string, readOnly: boolean) => {
  if (typeof tabId !== 'string' || typeof readOnly !== 'boolean')
    throw new Error('Invalid document mode')
  const owner = event.sender.id
  registerDocumentOwner(event.sender)
  await documentWrites.setReadOnly(owner, tabId, readOnly)
})

async function assertExportDestination(
  source: string | undefined,
  destination: string
): Promise<void> {
  if (!source) return
  if (path.resolve(source) === path.resolve(destination))
    throw new Error(t('readingMode.exportSource'))
  const [left, right] = await Promise.allSettled([stat(source), stat(destination)])
  if (
    left.status === 'fulfilled' &&
    right.status === 'fulfilled' &&
    left.value.dev === right.value.dev &&
    left.value.ino === right.value.ino
  ) {
    throw new Error(t('readingMode.exportSource'))
  }
}

ipcMain.on('mt::forget-document', (event, tabId: string) => {
  registerDocumentOwner(event.sender)
  documentWrites.forget(event.sender.id, tabId)
})
