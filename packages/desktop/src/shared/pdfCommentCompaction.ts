import { contentTabsMarker } from '@muyajs/core/utils/contentTabs'

const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/
const mathLine = /^ {0,3}\$\$[ \t]*$/
const rawTextTag = /^ {0,3}<(script|pre|style|textarea|xmp|plaintext)(?=[\s>]|$)/i

/** Standalone HTML comments still form Markdown blocks after their inert payload is removed. */
export function compactPdfComments(markdown: string): string {
  const pieces: string[] = []
  let cursor = 0
  let copyFrom = 0
  let fence = ''
  let rawEnd = ''
  let math = false
  let frontMatter = false
  while (cursor < markdown.length) {
    const lineEnd = markdown.indexOf('\n', cursor)
    const end = lineEnd < 0 ? markdown.length : lineEnd
    const line = markdown.slice(cursor, end)
    if (cursor === 0 && /^(?:---|\+\+\+|;;;)[ \t]*$/.test(line)) {
      frontMatter = true
    } else if (frontMatter) {
      if (/^(?:---|\+\+\+|;;;)[ \t]*$/.test(line)) frontMatter = false
    } else if (rawEnd) {
      if (line.toLowerCase().includes(rawEnd)) rawEnd = ''
    } else if (math) {
      if (mathLine.test(line)) math = false
    } else if (fence) {
      const match = fenceLine.exec(line)
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = ''
    } else {
      const tag = rawTextTag.exec(line)
      const match = fenceLine.exec(line)
      if (tag) {
        const closing = '</' + tag[1].toLowerCase() + '>'
        if (!line.toLowerCase().includes(closing)) rawEnd = closing
      } else if (match && (match[1][0] === '~' || !match[2].includes('`'))) {
        fence = match[1]
      } else if (mathLine.test(line)) {
        math = true
      } else if (line.startsWith('<!--') && !contentTabsMarker(line)) {
        const closing = markdown.indexOf('-->', cursor + 4)
        if (closing >= 0) {
          pieces.push(markdown.slice(copyFrom, cursor), '<!-- -->')
          copyFrom = closing + 3
          const nextLine = markdown.indexOf('\n', copyFrom)
          cursor = nextLine < 0 ? markdown.length : nextLine + 1
          continue
        }
      }
    }
    cursor = end + 1
  }
  if (!pieces.length) return markdown
  pieces.push(markdown.slice(copyFrom))
  return pieces.join('')
}
