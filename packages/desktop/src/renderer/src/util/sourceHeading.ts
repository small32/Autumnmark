import type * as CodeMirror from '@/codeMirror'

export type SourceHeadingAction =
  | 'heading 1'
  | 'heading 2'
  | 'heading 3'
  | 'heading 4'
  | 'heading 5'
  | 'heading 6'
  | 'paragraph'
  | 'upgrade heading'
  | 'degrade heading'

export interface SourceHeadingBounds {
  startsDocument?: boolean
  prefix?: string
}

export interface SourceHeadingSelection {
  anchor: CodeMirror.Position
  head: CodeMirror.Position
}

export interface SourceHeadingChange {
  from: CodeMirror.Position
  to: CodeMirror.Position
  text: string
}

export interface SourceHeadingEdit {
  changes: SourceHeadingChange[]
  selections: SourceHeadingSelection[]
}

const SOURCE_HEADING_ACTIONS: ReadonlySet<string> = new Set<SourceHeadingAction>([
  'heading 1',
  'heading 2',
  'heading 3',
  'heading 4',
  'heading 5',
  'heading 6',
  'paragraph',
  'upgrade heading',
  'degrade heading'
])

const FRONT_MATTER_OPEN_RE = /^(---|(\+\+\+)|;;;)[ \t]*$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const BLOCK_PREFIX_RE = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$))/
const BLOCKQUOTE_PREFIX_RE = /^((?: {0,3}>[ \t]?)+)/
const ATX_HEADING_RE = /^( {0,3})(#{1,6})(?:([ \t]+)|(?=[ \t]*$))/
const LEADING_INDENT_RE = /^ {0,3}(?=\S)/

interface FenceState {
  char: string
  length: number
}

interface LinePrefixEdit {
  oldPrefixStart: number
  oldPrefixEnd: number
  newPrefix: string
  newLineLength: number
}

export function isSourceHeadingAction(type: unknown): type is SourceHeadingAction {
  return typeof type === 'string' && SOURCE_HEADING_ACTIONS.has(type)
}

function stepFence(line: string, open: FenceState | null): { next: FenceState | null; isFenceLine: boolean } {
  if (open === null) {
    const match = line.match(FENCE_OPEN_RE)
    if (!match) return { next: null, isFenceLine: false }
    const marker = match[1]
    const info = match[2]
    if (marker[0] === '`' && info.includes('`')) return { next: null, isFenceLine: false }
    return { next: { char: marker[0], length: marker.length }, isFenceLine: true }
  }

  const closeMatch = line.match(FENCE_CLOSE_RE)
  if (closeMatch && closeMatch[1][0] === open.char && closeMatch[1].length >= open.length) {
    return { next: null, isFenceLine: true }
  }
  return { next: open, isFenceLine: false }
}

function findFrontMatterEnd(lines: readonly string[]): number {
  if (lines.length < 2) return -1
  const openMatch = lines[0].match(FRONT_MATTER_OPEN_RE)
  if (!openMatch) return -1
  const opener = openMatch[1]
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trimEnd()
    if (opener === '---' && (trimmed === '---' || trimmed === '...')) return i
    if (opener !== '---' && trimmed === opener) return i
  }
  return -1
}

function findProtectedLines(lines: readonly string[], bounds?: SourceHeadingBounds): Set<number> {
  const protectedLines = new Set<number>()
  let startIndex = 0
  let fence: FenceState | null = null

  if (bounds?.prefix) {
    for (const prefixLine of bounds.prefix.split('\n')) {
      fence = stepFence(prefixLine, fence).next
    }
  } else if (bounds?.startsDocument !== false) {
    const frontMatterEnd = findFrontMatterEnd(lines)
    if (frontMatterEnd > 0) {
      for (let i = 0; i <= frontMatterEnd; i++) {
        protectedLines.add(i)
      }
      startIndex = frontMatterEnd + 1
    }
  }

  for (let i = startIndex; i < lines.length; i++) {
    const { next, isFenceLine } = stepFence(lines[i], fence)
    if (isFenceLine || fence !== null) {
      protectedLines.add(i)
    }
    fence = next
  }

  return protectedLines
}

function canBeSetextHeadingText(line: string): boolean {
  return (
    line.trim() !== '' &&
    !/^(?: {4}|\t)/.test(line) &&
    !THEMATIC_BREAK_RE.test(line) &&
    !BLOCK_PREFIX_RE.test(line)
  )
}

function getSetextLevel(
  lines: readonly string[],
  lineIndex: number,
  protectedLines: ReadonlySet<number>
): number {
  const underlineIndex = lineIndex + 1
  if (
    underlineIndex >= lines.length ||
    protectedLines.has(lineIndex) ||
    protectedLines.has(underlineIndex) ||
    !canBeSetextHeadingText(lines[lineIndex])
  ) {
    return 0
  }
  const match = lines[underlineIndex].match(SETEXT_UNDERLINE_RE)
  if (!match) return 0
  return match[1][0] === '=' ? 1 : 2
}

function isSetextUnderline(
  lines: readonly string[],
  lineIndex: number,
  protectedLines: ReadonlySet<number>
): boolean {
  return lineIndex > 0 && getSetextLevel(lines, lineIndex - 1, protectedLines) > 0
}

function resolveTargetLevel(currentLevel: number, action: SourceHeadingAction): number | null {
  if (action === 'paragraph') {
    return currentLevel === 0 ? null : 0
  }
  if (action === 'upgrade heading') {
    if (currentLevel === 0) return 6
    if (currentLevel === 1) return null
    return currentLevel - 1
  }
  if (action === 'degrade heading') {
    if (currentLevel === 0) return null
    return currentLevel === 6 ? 0 : currentLevel + 1
  }
  const requested = Number(action.slice('heading '.length))
  return currentLevel === requested ? 0 : requested
}

function comparePositions(a: CodeMirror.Position, b: CodeMirror.Position): number {
  return a.line !== b.line ? a.line - b.line : a.ch - b.ch
}

function mapColumn(ch: number, edit: LinePrefixEdit | undefined): number {
  if (!edit) return ch
  const newPrefixEnd = edit.oldPrefixStart + edit.newPrefix.length
  if (ch >= edit.oldPrefixEnd) {
    return ch + (newPrefixEnd - edit.oldPrefixEnd)
  }
  if (ch <= edit.oldPrefixStart) {
    return ch
  }
  return newPrefixEnd
}

export function computeSourceHeadingEdit(
  markdown: string,
  selections: readonly SourceHeadingSelection[],
  action: SourceHeadingAction,
  bounds?: SourceHeadingBounds
): SourceHeadingEdit | null {
  if (selections.length === 0) return null
  const lines = markdown.split('\n')
  const protectedLines = findProtectedLines(lines, bounds)
  const targetLines = new Set<number>()

  for (const selection of selections) {
    const ordered = comparePositions(selection.anchor, selection.head) <= 0
    const from = ordered ? selection.anchor : selection.head
    const to = ordered ? selection.head : selection.anchor
    const startLine = Math.max(0, Math.min(from.line, lines.length - 1))
    const rawEndLine = to.line > from.line && to.ch === 0 ? to.line - 1 : to.line
    const endLine = Math.max(startLine, Math.min(rawEndLine, lines.length - 1))
    const multiLine = endLine > startLine

    for (let line = startLine; line <= endLine; line++) {
      if (protectedLines.has(line)) continue
      if (isSetextUnderline(lines, line, protectedLines)) {
        targetLines.add(line - 1)
        continue
      }
      if (multiLine && lines[line].trim() === '') continue
      targetLines.add(line)
    }
  }

  const prefixEdits = new Map<number, LinePrefixEdit>()
  const removedUnderlines = new Set<number>()

  for (const lineIndex of targetLines) {
    const line = lines[lineIndex]
    const setextLevel = getSetextLevel(lines, lineIndex, protectedLines)
    let currentLevel = setextLevel
    let oldPrefixStart = 0
    let oldPrefixEnd: number
    let needsQuoteSpace = false

    if (setextLevel > 0) {
      oldPrefixEnd = line.match(LEADING_INDENT_RE)?.[0].length ?? 0
    } else {
      const quoteMatch = line.match(BLOCKQUOTE_PREFIX_RE)
      const quoteLen = quoteMatch ? quoteMatch[1].length : 0
      const rest = line.slice(quoteLen)
      const atxMatch = rest.match(ATX_HEADING_RE)
      oldPrefixStart = quoteLen
      needsQuoteSpace = quoteLen > 0 && line[quoteLen - 1] === '>'
      if (atxMatch) {
        currentLevel = atxMatch[2].length
        oldPrefixEnd = quoteLen + atxMatch[0].length
      } else {
        oldPrefixEnd = quoteLen + (rest.trim() === '' ? rest.length : (rest.match(LEADING_INDENT_RE)?.[0].length ?? 0))
      }
    }

    const targetLevel = resolveTargetLevel(currentLevel, action)
    if (targetLevel === null) continue

    const newPrefix = targetLevel > 0
      ? `${needsQuoteSpace ? ' ' : ''}${'#'.repeat(targetLevel)} `
      : ''
    const newLineLength = line.length - (oldPrefixEnd - oldPrefixStart) + newPrefix.length

    if (setextLevel > 0) {
      removedUnderlines.add(lineIndex + 1)
    }
    if (newPrefix !== line.slice(oldPrefixStart, oldPrefixEnd)) {
      prefixEdits.set(lineIndex, { oldPrefixStart, oldPrefixEnd, newPrefix, newLineLength })
    }
  }

  if (prefixEdits.size === 0 && removedUnderlines.size === 0) return null

  const changes: SourceHeadingChange[] = []
  const affectedLines = [...new Set([...prefixEdits.keys(), ...[...removedUnderlines].map(index => index - 1)])]
    .sort((a, b) => b - a)

  for (const lineIndex of affectedLines) {
    if (removedUnderlines.has(lineIndex + 1)) {
      changes.push({
        from: { line: lineIndex, ch: lines[lineIndex].length },
        to: { line: lineIndex + 1, ch: lines[lineIndex + 1].length },
        text: ''
      })
    }
    const prefixEdit = prefixEdits.get(lineIndex)
    if (prefixEdit) {
      changes.push({
        from: { line: lineIndex, ch: prefixEdit.oldPrefixStart },
        to: { line: lineIndex, ch: prefixEdit.oldPrefixEnd },
        text: prefixEdit.newPrefix
      })
    }
  }

  const removedList = [...removedUnderlines].sort((a, b) => a - b)
  const mapPosition = (pos: CodeMirror.Position): CodeMirror.Position => {
    let removedBefore = 0
    for (const removed of removedList) {
      if (removed < pos.line) removedBefore++
      else break
    }
    if (removedUnderlines.has(pos.line)) {
      const headingLine = pos.line - 1
      const edit = prefixEdits.get(headingLine)
      return {
        line: headingLine - removedBefore,
        ch: edit ? edit.newLineLength : lines[headingLine].length
      }
    }
    return {
      line: pos.line - removedBefore,
      ch: mapColumn(pos.ch, prefixEdits.get(pos.line))
    }
  }

  const mappedSelections = selections.map(({ anchor, head }) => ({
    anchor: mapPosition(anchor),
    head: mapPosition(head)
  }))

  return { changes, selections: mappedSelections }
}

export function applySourceHeadingAction(
  cm: CodeMirror.Editor,
  action: SourceHeadingAction,
  bounds?: SourceHeadingBounds
): void {
  const plan = computeSourceHeadingEdit(cm.getValue(), cm.listSelections(), action, bounds)
  if (!plan) return

  cm.operation(() => {
    for (const change of plan.changes) {
      cm.replaceRange(change.text, change.from, change.to, 'paragraph')
    }
    cm.setSelections(plan.selections)
  })
  cm.focus()
}