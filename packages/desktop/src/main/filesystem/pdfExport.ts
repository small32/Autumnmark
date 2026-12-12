import { constants as bufferConstants } from 'node:buffer'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BrowserWindow, type PrintToPDFOptions, type WebContents } from 'electron'
import type { BufferedPdfRequest } from '@shared/types/pdfExport'
import { editorWinOptions } from '../config'
import { MarkdownContextIndex } from '@shared/markdownContextIndex'
import { LARGE_FILE_PDF_MAX_BYTES } from '@shared/largeFile'

export interface BufferedPdfSource {
  pathname: string
  sizeBytes: number
  text(): AsyncIterable<string>
}

export class BufferedPdfLimitError extends Error {}

async function* boundedPdfText(source: AsyncIterable<string>): AsyncGenerator<string> {
  let bytes = 0
  for await (const chunk of source) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > LARGE_FILE_PDF_MAX_BYTES) throw new BufferedPdfLimitError()
    yield chunk
  }
}

function configureExportWindow(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
}

async function waitForPdfLayout(contents: WebContents): Promise<void> {
  await contents.executeJavaScript(`(async () => {
    for (const fold of document.querySelectorAll('details.mu-export-fold')) fold.open = true
    await Promise.all([
      document.fonts.load('16px "Noto Music"', '𝅗𝅥𝅘𝅥𝅯'),
      document.fonts.load('16px "Noto Sans Math"', '⏜⏝'),
      ...Array.from(document.images, image => image.decode().catch(() => {}))
    ])
    await document.fonts.ready
  })()`)
}

/** Paginate a captured HTML document in its own renderer so the editor stays interactive. */
export async function renderExportPDF(html: string, options: PrintToPDFOptions): Promise<Buffer> {
  const directory = await mkdtemp(path.join(tmpdir(), 'autumnmark-pdf-'))
  const target = path.join(directory, 'document.html')
  let window: BrowserWindow | undefined
  try {
    const policy = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; object-src \'none\'; base-uri \'none\'">'
    const safeHtml = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, match => match + policy) : policy + html
    await writeFile(target, safeHtml, 'utf8')
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    const contents = window.webContents
    configureExportWindow(contents)
    await window.loadFile(target)
    await waitForPdfLayout(contents)
    return await contents.printToPDF(options)
  } finally {
    if (window && !window.isDestroyed()) window.destroy()
    await rm(directory, { recursive: true, force: true })
  }
}

export async function renderBufferedPDF(
  source: () => AsyncIterable<string>, request: BufferedPdfRequest, options: PrintToPDFOptions
): Promise<Buffer> {
  const definitions = await pdfStreamDefinitions(boundedPdfText(source()), !!request.engineOptions.footnote)
  const streaming = definitions !== null
  const window = new BrowserWindow({
    show: false,
    webPreferences: { ...editorWinOptions.webPreferences, backgroundThrottling: false, spellcheck: false }
  })
  const contents = window.webContents
  configureExportWindow(contents)
  try {
    const entry = 'pdf-export.html'
    const developmentUrl = import.meta.env.DEV ? process.env['ELECTRON_RENDERER_URL'] : undefined
    if (developmentUrl) await window.loadURL(new URL(entry, developmentUrl).href)
    else await window.loadFile(path.join(__dirname, '../renderer', entry))
    const ready = await contents.executeJavaScript('!!globalThis.autumnmarkPdfExport')
    if (!ready) throw new Error('The PDF renderer did not start')

    const namespace = 'globalThis.autumnmarkPdfExport.'
    if (streaming)
      await contents.executeJavaScript(namespace + 'startStream(' + JSON.stringify(request) + ',' + JSON.stringify(definitions) + ')')
    let length = 0
    let batch = ''
    const append = async(text: string): Promise<void> => {
      await contents.executeJavaScript(namespace + (streaming ? 'appendStream(' : 'append(') + JSON.stringify(text) + ')')
    }
    for await (const chunk of boundedPdfText(source())) {
      length += chunk.length
      if (!streaming && length > bufferConstants.MAX_STRING_LENGTH) {
        throw new RangeError('The document exceeds the PDF renderer’s text capacity')
      }
      batch += chunk
      if (batch.length >= 512 * 1024) {
        await append(batch)
        batch = ''
      }
    }
    if (batch) await append(batch)
    if (streaming) await contents.executeJavaScript(namespace + 'appendStream("", true)')
    else await contents.executeJavaScript(namespace + 'render(' + JSON.stringify(request) + ')')
    await waitForPdfLayout(contents)
    return await contents.printToPDF(options)
  } finally {
    if (!window.isDestroyed()) window.destroy()
  }
}

async function pdfStreamDefinitions(source: AsyncIterable<string>, footnotes: boolean): Promise<string[] | null> {
  const context = new MarkdownContextIndex()
  let tail = ''
  let previous = ''
  let candidates = 0
  for await (const page of source) {
    const text = tail + page
    if (!footnotes && /\[\^/.test(text)) return null
    for (const _match of text.matchAll(/\]:/g)) candidates++
    tail = text.slice(-1)
    if (previous) context.addPage(previous.replace(/\r\n?/g, '\n'))
    previous = page
  }
  if (previous) context.addPage(previous.replace(/\r\n?/g, '\n'), true)
  const lines = context.referenceLines()
  if (lines.length !== candidates) return null
  return footnotes ? lines.filter(line => !/^ {0,3}\[\^/.test(line)) : lines
}
