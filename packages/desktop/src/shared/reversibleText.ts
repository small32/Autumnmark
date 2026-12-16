import diff from 'fast-diff'
import type { MarkdownEdit } from './markdownEdits'

export function textChanges(before: string, after: string): MarkdownEdit[] {
  const edits: MarkdownEdit[] = []
  let offset = 0
  let edit: MarkdownEdit | undefined
  for (const [operation, text] of diff(before, after)) {
    if (operation === diff.EQUAL) {
      if (edit) edits.push(edit)
      edit = undefined
      offset += text.length
    } else {
      edit ??= { start: offset, end: offset, text: '' }
      if (operation === diff.INSERT) edit.text += text
      else {
        offset += text.length
        edit.end = offset
      }
    }
  }
  if (edit) edits.push(edit)
  return edits
}

export function mapCanonicalOffset(projection: readonly MarkdownEdit[], offset: number, end: boolean): number {
  let shift = 0
  for (const edit of projection) {
    const left = edit.start + shift
    const right = left + edit.text.length
    if (offset < left || end && offset === left) return offset - shift
    if (offset < right) return end ? edit.end : edit.start
    shift += edit.text.length - (edit.end - edit.start)
  }
  return offset - shift
}
