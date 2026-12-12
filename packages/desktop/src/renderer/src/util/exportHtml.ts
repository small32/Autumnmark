// Desktop-side styled-HTML export wrapper for the @muyajs/core engine.
//
// The new engine (`@muyajs/core`) exposes `MarkdownToHtml(md, muya).generate()`
// which produces a full standalone HTML document (markdown rendered, diagrams
// rasterised, github-markdown-css + katex + prism linked, plus the engine
// export stylesheet). It has NO equivalent of the legacy muyajs
// `exportStyledHTML`, which additionally injected a table-of-contents at the
// `[TOC]` marker and wrapped the article in a header/footer page table for PDF
// / print. This helper reproduces that desktop-specific behaviour on top of the
// engine output so the export result stays equivalent to the legacy engine.

import type { IMuyaOptions } from '@muyajs/core'
import { MarkdownToHtml } from '@muyajs/core'
import { sanitize, EXPORT_DOMPURIFY_CONFIG } from './dompurify'
import { resolveLocalLinkHref } from './resolveLinkHref'
import { getHtmlToc, type HtmlTocOptions } from './pdf'
import type { ExportStyledHtmlOptions, HeaderFooterPart } from '@shared/types/pdfExport'
import { applyPdfEditorClasses, getPdfEditorThemeCss } from './pdfEditorTheme'

export type { HeaderFooterPart } from '@shared/types/pdfExport'

// Derived from legacy muyajs `headerFooterStyle.css` for the exported page table.
const HEADER_FOOTER_CSS = `
:root { --footerHeaderBorderColor: #1c1c1c; }
table.page-container { width: 100%; border-collapse: collapse; }
table.page-container > tbody,
table.page-container > tbody > tr,
table.page-container > tbody > tr > td { display: block; width: 100vw; }
table.page-container > tbody > tr > td { overflow-wrap: anywhere; }
table.page-container > thead { display: table-header-group; }
table.page-container > tfoot { display: table-footer-group; }
.page-header .hf-container,
.page-footer-fake .hf-container,
.page-footer .hf-container { display: flex; justify-content: space-between; font-size: 0.75em; font-weight: 400; }
.hf-container { font-family: "Noto Music", "Noto Sans Math", "Open Sans", sans-serif; }
.page-header { display: table-header-group; }
.page-header .hf-container { margin-bottom: 16px; }
.page-header.styled .hf-container { padding-bottom: 1px; border-bottom: 1px solid var(--footerHeaderBorderColor); }
.page-header .hf-container > div { flex: 1; max-height: 100px; overflow: hidden; }
.page-header .header-content-left { text-align: left; margin-right: 4px; }
.page-header .header-content { text-align: center; }
.page-header .header-content-right { text-align: right; margin-left: 4px; }
.page-header.single .header-content-left,
.page-header.single .header-content-right { display: none; }
.page-footer-fake { display: table-footer-group; }
.page-footer-fake .hf-container { margin-top: 16px; visibility: hidden; }
.page-footer { position: fixed; bottom: 0; left: 0; right: 0; }
.page-footer.styled .hf-container { padding-top: 1px; border-top: 1px solid var(--footerHeaderBorderColor); }
.page-footer .hf-container > div { flex: 1; white-space: nowrap; overflow: hidden; }
.page-footer .footer-content-left { text-align: left; margin-right: 14px; }
.page-footer .footer-content { text-align: center; }
.page-footer .footer-content-right { text-align: right; margin-left: 14px; }
.page-footer.single .footer-content-left,
.page-footer.single .footer-content-right { display: none; }
`

const HF_TABLE_START = '<table class="page-container">'
const HF_TABLE_END = '</table>'
const HF_TABLE_FOOTER = `<tfoot class="page-footer-fake"><tr><td>
  <div class="hf-container">&nbsp;</div>
</td></tr></tfoot>`

const styledClass = (value: boolean | undefined): string => {
  if (value === undefined) return ''
  return value ? ' styled' : ' simple'
}

// Header/footer left/center/right are user-supplied, so sanitize them here.
// The article body is NOT sanitized again (it was already sanitized by the
// engine during render); re-sanitizing it strips diagram <foreignObject>
// labels and drops mermaid content from the export (#3359).
const hf = (value: string): string => sanitize(value, EXPORT_DOMPURIFY_CONFIG) as string

const createTableHeader = (header: HeaderFooterPart, headerFooterStyled?: boolean): string => {
  const { type, left = '', center = '', right = '' } = header
  const headerClass = `page-header ${(type === 1 ? 'single' : '') + styledClass(headerFooterStyled)}`
    .replace(/\s+/g, ' ')
    .trim()
  return `<thead class="${headerClass}"><tr><th>
  <div class="hf-container">
    <div class="header-content-left">${hf(left)}</div>
    <div class="header-content">${hf(center)}</div>
    <div class="header-content-right">${hf(right)}</div>
  </div>
</th></tr></thead>`
}

const createRealFooter = (footer: HeaderFooterPart, headerFooterStyled?: boolean): string => {
  const { type, left = '', center = '', right = '' } = footer
  const footerClass = `page-footer ${(type === 1 ? 'single' : '') + styledClass(headerFooterStyled)}`
    .replace(/\s+/g, ' ')
    .trim()
  return `<div class="${footerClass}">
  <div class="hf-container">
    <div class="footer-content-left">${hf(left)}</div>
    <div class="footer-content">${hf(center)}</div>
    <div class="footer-content-right">${hf(right)}</div>
  </div>
</div>`
}

const createTableBody = (article: string): string =>
  `<tbody><tr><td>
  <div class="main-container">
    ${article}
  </div>
</td></tr></tbody>`

// Match a standalone `[TOC]` line (mirrors legacy marked TOC block token).
const TOC_REG = /^ {0,3}\[TOC\] *$/im
const TOC_PARAGRAPH_REG = /<p\b(?:[^>"']|"[^"]*"|'[^']*')*>\s*\[TOC\]\s*<\/p>/i

// Match the `href="…"` of an <a> tag in the (already sanitized, double-quoted)
// engine output, so relative local links can be rewritten to absolute `file://`
// URLs. A string rewrite avoids re-serializing the whole article DOM (which
// holds rendered KaTeX / diagram SVG).
const ANCHOR_HREF_REG = /(<a\b[^>]*?\shref=")([^"]*)(")/gi

/**
 * Rewrite relative / absolute-local `<a href>` to absolute `file://` URLs so a
 * link to a local file still resolves after the saved document is moved out of
 * the source folder (#1688). Remote URLs, `mailto:`/`data:` schemes and in-page
 * fragment anchors are left untouched.
 */
const rewriteAnchorHrefs = (html: string, localDirectory: string): string =>
  html.replace(ANCHOR_HREF_REG, (match, pre: string, href: string, post: string) => {
    const resolved = resolveLocalLinkHref(href, localDirectory)
    return resolved === href ? match : `${pre}${resolved}${post}`
  })

export async function renderStyledArticleFragment(
  engine: { options: Partial<IMuyaOptions> }, markdown: string, options: ExportStyledHtmlOptions, first: boolean
): Promise<string> {
  const { documentPath } = options
  const localDirectory = documentPath ? window.path.dirname(documentPath) : ''
  const { html } = await new MarkdownToHtml(markdown, engine, !!options.editorTheme).renderHtmlWithHeadings(localDirectory, false, first, true)
  return rewriteAnchorHrefs(html.slice('<article class="markdown-body">'.length, -'</article>'.length), localDirectory)
}

export const injectHtmlToc = (article: string, toc: string): string => {
  if (!toc) return article
  if (TOC_PARAGRAPH_REG.test(article)) {
    return article.replace(TOC_PARAGRAPH_REG, () => toc)
  }
  return article.replace(TOC_REG, () => toc)
}

/**
 * Build a styled, standalone HTML document equivalent to legacy muyajs
 * `exportStyledHTML`. Renders markdown through the new engine, injects the TOC
 * at the `[TOC]` marker, and — when a header/footer is supplied — wraps the
 * article in the page-container table for paged PDF / print export.
 */
export const exportStyledHTML = async(
  muya: { options: Partial<IMuyaOptions> },
  markdown: string,
  options: ExportStyledHtmlOptions = {}
): Promise<string> => {
  const { title = '', tocOptions, header, footer, headerFooterStyled, dir, editorTheme } = options
  const localDirectory = options.documentPath === undefined
    ? window.DIRNAME ?? ''
    : options.documentPath ? window.path.dirname(options.documentPath) : ''
  let { extraCss = '' } = options

  if (editorTheme) extraCss = getPdfEditorThemeCss(editorTheme, muya.options) + '\n' + extraCss
  const appendHeaderFooter = !!header || !!footer
  if (appendHeaderFooter) {
    extraCss = extraCss ? HEADER_FOOTER_CSS + extraCss : HEADER_FOOTER_CSS
  }

  // Render the engine's full HTML document. We re-extract its <article> body so
  // we can inject the TOC / header-footer, then re-emit the document shell.
  const { html: fullDoc, headings } = await new MarkdownToHtml(markdown, muya, !!editorTheme).generateWithHeadings({
    title,
    extraCSS: extraCss,
    dir,
    localDirectory
  })

  const toc = tocOptions ? getHtmlToc(headings, tocOptions) : ''
  const headEnd = fullDoc.lastIndexOf('</head>')
  const bodyStart = headEnd + '</head>'.length
  const articleOpening = /^\s*<body>\s*<article class="markdown-body">/.exec(fullDoc.slice(bodyStart))
  const articleEnd = fullDoc.lastIndexOf('</article>')
  if (headEnd === -1 || !articleOpening || articleEnd < bodyStart + articleOpening[0].length) {
    throw new Error('Missing export document body')
  }
  let article = fullDoc.slice(bodyStart + articleOpening[0].length, articleEnd)

  // The engine already resolved local images to file:// URLs while sanitizing.
  // Do the same for relative local links so they still resolve after the
  // document is moved out of the source folder (#1688).
  article = rewriteAnchorHrefs(article, localDirectory)

  if (editorTheme && article) {
    const template = document.createElement('template')
    template.innerHTML = article
    applyPdfEditorClasses(template.content)
    article = template.innerHTML
  }
  article = injectHtmlToc(article, toc)

  let bodyHtml = editorTheme
    ? `<div class="editor-wrapper${editorTheme.useThemeFont ? ' use-theme-font' : ''}"><div class="mu-editor"><article class="markdown-body mu-container">${article}</article></div></div>`
    : `<article class="markdown-body">${article}</article>`
  if (appendHeaderFooter) {
    let output = HF_TABLE_START
    if (header) output += createTableHeader(header, headerFooterStyled)
    if (footer) {
      output += HF_TABLE_FOOTER
      output = createRealFooter(footer, headerFooterStyled) + output
    }
    output += createTableBody(bodyHtml)
    output += HF_TABLE_END
    bodyHtml = output
  }

  const bodyClass = editorTheme ? ` class="pdf-editor-theme${editorTheme.dark ? ' dark' : ''}"` : ''
  return `${fullDoc.slice(0, bodyStart)}\n<body${bodyClass}>\n  ${bodyHtml}\n</body>\n</html>`
}
