import type { BufferedPdfRequest } from '@shared/types/pdfExport'
import { exportStyledHTML, renderStyledArticleFragment } from '@/util/exportHtml'
import { getHtmlToc } from '@/util/pdf'
import { compactPdfComments } from '@shared/pdfCommentCompaction'
import { assignExportHeadingIds } from '@muyajs/core/state/markdownToHtml'
import { assembleExportFootnotes } from '@muyajs/core/state/transformFootnotes'
import { getMarkdownToStateOptions, parseMarkdownWithSourceOffsets } from '@muyajs/core/state/markdownToState'
import { completedMarkdownBlocks } from '@shared/markdownBlockCut'
import getFrontMatterInfo from '@muyajs/core/utils/marked/frontMatter'
import { diskVideoReferences } from '@shared/diskVideo'
import { diskVideoUrl } from '@/util/videoAttachments'
import { applyPdfEditorClasses } from '@/util/pdfEditorTheme'

const chunks: string[] = []
const expandDiskVideoLinks = (text: string): string => text.replace(diskVideoReferences(), source => diskVideoUrl(source) ?? source)
const engineFor = (engineOptions: BufferedPdfRequest['engineOptions']) => ({
  options: engineOptions
})
let stream: {
  request: BufferedPdfRequest; article: HTMLElement; markdown: string; started: boolean; carriage: string; definitions: string
} | undefined

async function startStream(request: BufferedPdfRequest, definitions: string[]): Promise<void> {
  const { options, engineOptions } = request
  window.DIRNAME = options.documentPath ? window.path.dirname(options.documentPath) : ''
  const shell = new DOMParser().parseFromString(await exportStyledHTML(engineFor(engineOptions), '', options), 'text/html')
  for (const item of shell.head.querySelectorAll('style, link, title')) document.head.append(document.adoptNode(item))
  document.body.className = shell.body.className
  document.body.replaceChildren(...[...shell.body.childNodes].map(node => document.adoptNode(node)))
  const direction = shell.documentElement.getAttribute('dir')
  if (direction) document.documentElement.setAttribute('dir', direction)
  const article = document.querySelector<HTMLElement>('article.markdown-body')
  if (!article) throw new Error('Missing PDF content container')
  stream = { request, article, markdown: '', started: false, carriage: '', definitions: definitions.join('\n') }
}

async function appendStream(text: string, final = false): Promise<void> {
  const current = stream
  if (!current) throw new Error('Missing PDF stream')
  const combined = current.carriage + text
  const holdsCR = !final && combined.endsWith('\r')
  current.carriage = holdsCR ? '\r' : ''
  current.markdown += (holdsCR ? combined.slice(0, -1) : combined).replace(/\r\n?/g, '\n')
  current.markdown = compactPdfComments(current.markdown)
  const { request } = current
  let length = current.markdown.length
  if (!final) {
    const options = getMarkdownToStateOptions({ ...request.engineOptions, frontMatter: !current.started })
    const parsed = parseMarkdownWithSourceOffsets(current.markdown, options)
    const safe = completedMarkdownBlocks(parsed.offsets, current.markdown.length)
    if (!safe) return
    length = safe.offset
  }
  if (length) {
    let fragment = current.markdown.slice(0, length)
    if (current.definitions) {
      const frontMatter = current.started ? null : getFrontMatterInfo(fragment).token
      const start = frontMatter?.raw.length ?? 0
      fragment = fragment.slice(0, start) + current.definitions + '\n\n' + fragment.slice(start)
    }
    const rendered = await renderStyledArticleFragment(
      engineFor(request.engineOptions), expandDiskVideoLinks(fragment), request.options, !current.started
    )
    const template = document.createElement('template')
    template.innerHTML = rendered
    if (request.options.editorTheme) applyPdfEditorClasses(template.content)
    current.article.append(template.content)
    current.markdown = current.markdown.slice(length)
    current.started = true
  }
  if (final) {
    if (request.engineOptions.footnote) assembleExportFootnotes(current.article)
    const headings = assignExportHeadingIds(current.article)
    const toc = request.options.tocOptions ? getHtmlToc(headings, request.options.tocOptions) : ''
    if (toc) {
      const placeholder = [...current.article.querySelectorAll('p')].find(element => element.textContent?.trim() === '[TOC]')
      if (placeholder) {
        const fragment = document.createElement('template')
        fragment.innerHTML = toc
        placeholder.replaceWith(fragment.content)
      }
    }
    stream = undefined
  }
}

Object.assign(globalThis, {
  autumnmarkPdfExport: {
    append: (text: string): void => { chunks.push(text) },
    startStream,
    appendStream,
    async render({ options, engineOptions }: BufferedPdfRequest): Promise<void> {
      const pathname = options.documentPath
      window.DIRNAME = pathname ? window.path.dirname(pathname) : ''
      const markdown = expandDiskVideoLinks(compactPdfComments(chunks.join('').replace(/\r\n?/g, '\n')))
      chunks.length = 0
      const html = await exportStyledHTML(engineFor(engineOptions), markdown, options)

      const policy = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; object-src \'none\'; base-uri \'none\'; frame-src \'none\'; form-action \'none\'">'
      document.open()
      document.write(html.replace(/<head\b[^>]*>/i, match => match + policy))
      document.close()
    }
  }
})
