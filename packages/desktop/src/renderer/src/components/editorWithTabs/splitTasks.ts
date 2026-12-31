import { taskMarkerEdits, type ITaskToggle, type TState } from '@muyajs/core'
import type { IMarkdownToStateOptions } from '@muyajs/core/state/markdownToState'
import { adjustTrailingNewlines } from '@/util/markdown'

export interface SplitTaskRequest {
  paneId: string
  documentId: string
  revision?: number
  startsDocument: boolean
  endsDocument: boolean
  markdown: string
  prefix: string
  offsets: readonly (number | null)[]
  root: TState
  target: ITaskToggle
  options: IMarkdownToStateOptions
}

export function splitTaskChanges(
  request: SplitTaskRequest, source: string, trimTrailingNewline: number, autoCheck: boolean
) {
  const { markdown, offsets, target, prefix, options, root } = request
  const snapshot = markdown.replace(/\r\n?/g, '\n')
  if (source !== snapshot && (request.revision !== undefined ||
    adjustTrailingNewlines(source, trimTrailingNewline) !== adjustTrailingNewlines(snapshot, trimTrailingNewline))) return

  const index = target.path[0]
  const start = offsets[index]
  const end = index + 1 < offsets.length ? offsets[index + 1] : prefix.length + snapshot.length
  if (start == null || end == null || start >= end) return

  // A clipped list can omit an ancestor, a sibling needed for its state, or a child.
  if (autoCheck && ((!request.startsDocument && start <= prefix.length) ||
    (!request.endsDocument && end === prefix.length + snapshot.length))) return 'partial'

  const block = (prefix + snapshot).slice(start, end)
  const edits = taskMarkerEdits(block, target, options, autoCheck, root)
  const changes = []
  for (const edit of edits) {
    const from = start + edit.from - prefix.length
    if (from < 0 || source[from] !== block[edit.from]) return
    changes.push({ from, to: from + 1, insert: edit.insert })
  }
  return changes
}
