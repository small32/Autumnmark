import type { IMuyaOptions } from '@muyajs/core'
import type { ExportStyledHtmlOptions } from '@shared/types/pdfExport'
import { DEFAULT_EDITOR_FONT_FAMILY, THEME_STYLE_ID } from '@/editorStyleConfig'
import pdfEditorThemeCss from '@/assets/styles/pdfEditorTheme.css?inline'
import githubAlertCss from '@muyajs/core/assets/styles/githubAlerts.css?inline'

export function capturePdfEditorTheme(useThemeFont: boolean): ExportStyledHtmlOptions['editorTheme'] {
  const css = document.getElementById(THEME_STYLE_ID)?.textContent
  if (!css) return
  return { css, dark: document.body.classList.contains('dark'), useThemeFont }
}

export function getPdfEditorThemeCss(theme: NonNullable<ExportStyledHtmlOptions['editorTheme']>, options: Partial<IMuyaOptions>): string {
  const { fontSize = 16, lineHeight = 1.6, codeFontSize, editorFontFamily } = options
  const fontFamily = editorFontFamily || DEFAULT_EDITOR_FONT_FAMILY
  return `${pdfEditorThemeCss}
    ${githubAlertCss}
    body.pdf-editor-theme {
      --mu-font-family: "Noto Music", "Noto Sans Math", ${fontFamily};
      --mu-font-size: ${fontSize}px;
      --mu-line-height: ${lineHeight};
      --mu-code-font-size: ${codeFontSize ? `${codeFontSize}px` : '90%'};
    }
    ${theme.css}`
}

const proseClasses: [string, string][] = [
  ['p:not(.markdown-alert-title)', 'mu-paragraph'],
  ['h1, h2, h3, h4, h5, h6', 'mu-atx-heading'],
  ['blockquote', 'mu-block-quote'],
  ['.markdown-alert', 'mu-block-quote mu-github-alert'],
  ['.markdown-alert-title', 'mu-alert-title'],
  ['hr', 'mu-thematic-break'],
  ['a', 'mu-inline-rule mu-link'],
  ['code:not(pre > code)', 'mu-inline-rule'],
  ['pre:has(> code)', 'mu-code-block mu-code-panel'],
  ['pre > code', 'mu-code'],
  ['figure.mu-export-code > figcaption', 'mu-code-block-title'],
  ['ul', 'mu-bullet-list'],
  ['ol', 'mu-order-list'],
  ['li', 'mu-list-item'],
  ['img', 'mu-inline-image']
]

// Keep the HTML semantic while exposing the same hooks used by editor theme selectors.
export function applyPdfEditorClasses(fragment: DocumentFragment): void {
  const renderedMedia = '.katex, .mermaid, .vega-lite, .plantuml, .flowchart, .sequence, svg'
  for (const [selector, classes] of proseClasses) {
    for (const element of fragment.querySelectorAll(selector)) {
      if (!element.closest(renderedMedia)) element.classList.add(...classes.split(' '))
    }
  }
  for (const heading of fragment.querySelectorAll('.mu-atx-heading')) {
    const content = document.createElement('span')
    content.className = 'mu-content'
    content.append(...heading.childNodes)
    heading.append(content)
  }
  for (const alert of fragment.querySelectorAll('.mu-github-alert')) {
    const type = [...alert.classList].find(name => name.startsWith('markdown-alert-'))
    if (type) alert.setAttribute('data-alert-type', type.slice('markdown-alert-'.length))
  }
  for (const table of fragment.querySelectorAll('table')) {
    if (table.closest(renderedMedia)) continue
    table.classList.add('mu-table-inner')
    const figure = document.createElement('figure')
    figure.className = 'mu-table'
    table.before(figure)
    figure.append(table)
  }
  for (const list of fragment.querySelectorAll('.mu-bullet-list, .mu-order-list')) {
    if (!list.querySelector(':scope > li > p')) list.classList.add('mu-tight-list')
    for (const input of list.querySelectorAll(':scope > li > input[type="checkbox"]')) {
      list.classList.add('mu-task-list')
      input.parentElement?.classList.add('mu-task-list-item')
      input.classList.add('mu-task-list-checkbox')
      if (input.hasAttribute('checked')) input.classList.add('mu-checkbox-checked')
    }
  }
}
