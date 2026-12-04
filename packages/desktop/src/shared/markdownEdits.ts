export interface MarkdownEdit {
  start: number
  end: number
  text: string
}

export type EditMarkdown = (
  id: string,
  prepare: (markdown: string) => MarkdownEdit[],
  options?: { preventScroll?: boolean; preserveFocus?: boolean }
) => void

export function* changedPageEdits(
  before: ReadonlyMap<number, MarkdownEdit>, after: ReadonlyMap<number, MarkdownEdit>
): Generator<number> {
  for (const [page, edit] of before) {
    const next = after.get(page)
    if (!next || (next !== edit && (next.start !== edit.start || next.end !== edit.end || next.text !== edit.text))) yield page
  }
  for (const page of after.keys()) {
    if (!before.has(page)) yield page
  }
}

const isLowSurrogate = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff
}

export function pageTextEdit(original: string, edited: string): MarkdownEdit | undefined {
  if (original === edited) return undefined
  let start = 0
  const sharedLength = Math.min(original.length, edited.length)
  while (start < sharedLength && original[start] === edited[start]) start++
  if (isLowSurrogate(original, start) || isLowSurrogate(edited, start)) start--
  let suffix = 0
  const suffixLimit = sharedLength - start
  while (suffix < suffixLimit && original.at(-suffix - 1) === edited.at(-suffix - 1)) suffix++
  if (isLowSurrogate(original, original.length - suffix) || isLowSurrogate(edited, edited.length - suffix)) suffix--
  return { start, end: original.length - suffix, text: edited.slice(start, edited.length - suffix) }
}

export function rawMarkdownOffset(text: string, normalizedOffset: number): number {
  let shift = 0
  for (const match of text.matchAll(/\r\n/g)) {
    if (match.index - shift >= normalizedOffset) break
    shift++
  }
  return normalizedOffset + shift
}

export function applyMarkdownEdits(markdown: string, edits: readonly MarkdownEdit[]): string {
  const parts: string[] = []
  let offset = 0
  for (const { start, end, text } of edits) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < offset || end < start || end > markdown.length) {
      throw new Error('Invalid Markdown edit range')
    }
    parts.push(markdown.slice(offset, start), text)
    offset = end
  }
  parts.push(markdown.slice(offset))
  return parts.join('')
}
