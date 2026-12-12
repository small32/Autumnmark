import type * as CodeMirror from '@/codeMirror'
import { getReferenceDefinitionParagraphs, Muya, parseMarkdownWithSourceOffsets, type IMuyaOptions, type TState } from '@muyajs/core'
import { applyMarkdownEdits } from '@shared/markdownEdits'
import { mapCanonicalOffset, textChanges } from '@shared/reversibleText'
import { applyToolbarAction, readToolbarState, type ToolbarAction } from './formatToolbarCommands'

interface SourceBounds {
  startsDocument: boolean
  end: boolean
  endsDocument?: boolean
}

function positionAt(text: string, offset: number): CodeMirror.Position {
  const lines = text.slice(0, offset).split('\n')
  return { line: lines.length - 1, ch: lines[lines.length - 1].length }
}

function offsetAt(text: string, position: CodeMirror.Position): number {
  const lines = text.split('\n')
  return lines.slice(0, position.line).reduce((offset, line) => offset + line.length + 1, position.ch)
}

export function createSourceFormatToolbar() {
  let cachedSource: {
    markdown: string
    options: Partial<IMuyaOptions>
    starts: number[]
    definitions: Array<{ offset: number; block: TState }>
  } | undefined

  function withSelection<T>(
    cm: CodeMirror.Editor,
    options: Partial<IMuyaOptions>,
    bounds: SourceBounds | undefined,
    run: (muya: Muya, source: string, canonical: string, start: number) => T
  ): T | undefined {
    if (cm.listSelections().length !== 1) return
    const markdown = cm.getValue()
    const anchor = cm.indexFromPos(cm.getCursor('anchor'))
    const head = cm.indexFromPos(cm.getCursor('head'))
    if (cachedSource?.markdown !== markdown || cachedSource.options !== options) {
      const { state, offsets } = parseMarkdownWithSourceOffsets(markdown, options)
      const starts = [...new Set(offsets.filter((offset): offset is number => offset !== null))]
      const definitions = state.flatMap((root, index) => {
        const offset = offsets[index]
        return offset == null ? [] : getReferenceDefinitionParagraphs(root).map(block => ({ offset, block }))
      })
      cachedSource = { markdown, options, starts, definitions }
    }
    const { starts, definitions } = cachedSource
    const firstAfterStart = starts.findIndex(offset => offset > Math.min(anchor, head))
    const firstAfterEnd = starts.findIndex(offset => offset > Math.max(anchor, head))
    const firstSelected = (firstAfterStart < 0 ? starts.length : firstAfterStart) - 1
    // The blocks at a window edge can continue into Markdown that CodeMirror has not loaded.
    const endsDocument = bounds?.endsDocument ?? bounds?.end ?? true
    if (bounds && ((!bounds.startsDocument && firstSelected <= 0) || (!endsDocument && firstAfterEnd < 0))) return
    // The adjacent blocks retain any separators required when a conversion changes the selected block's type.
    const start = firstSelected > 0 ? starts[firstSelected - 1] : 0
    const end = firstAfterEnd >= 0 ? starts[firstAfterEnd + 1] ?? markdown.length : markdown.length
    const source = markdown.slice(start, end)
    const fragmentOptions = {
      ...options,
      frontMatter: options.frontMatter && start === 0,
      preserveLeadingEmptyParagraphs: start === 0 && (bounds?.startsDocument ?? true),
      preserveTrailingEmptyParagraphs: end === markdown.length && endsDocument
    }
    const muya = new Muya(document.createElement('div'), { ...fragmentOptions, markdown: source })
    try {
      muya.editor.setViewportSuspended(true)
      // Links in the snapshot can refer to definitions outside its neighboring blocks.
      if (definitions.length) {
        muya.editor.inlineEngine.setViewportReferenceDefinitions(
          definitions.filter(item => item.offset < start).map(item => item.block),
          definitions.filter(item => item.offset >= end).map(item => item.block)
        )
      }
      muya.init({ focus: false, plugins: false })
      const canonical = muya.getMarkdown()
      const projection = textChanges(canonical, source)
      // A collapsed caret at EOF belongs before any newline added by the serializer.
      const atEnd = anchor === head && head === end && !source.endsWith('\n')
      const a = mapCanonicalOffset(projection, anchor - start, atEnd || anchor > head)
      const h = mapCanonicalOffset(projection, head - start, atEnd || head > anchor)
      const ready = muya.setCursorByOffset(
        { anchor: positionAt(canonical, a), focus: positionAt(canonical, h) },
        { preserveFocus: true }
      )
      if (ready) return run(muya, source, canonical, start)
    } finally {
      muya.destroy()
    }
  }

  function edit(cm: CodeMirror.Editor, options: Partial<IMuyaOptions>, bounds: SourceBounds | undefined, run: (muya: Muya) => void, origin: string): void {
    const result = withSelection(cm, options, bounds, (muya, source, canonical, start) => {
      run(muya)
      muya.flush()
      const updated = muya.getMarkdown()
      if (updated === canonical) return

      // Project only the command's edits so source-only whitespace survives the Muya round trip.
      const projection = textChanges(source, canonical)
      const edits = textChanges(canonical, updated).map(edit => {
        const from = mapCanonicalOffset(projection, edit.start, false)
        const to = edit.start === edit.end ? from : mapCanonicalOffset(projection, edit.end, true)
        return { start: from, end: to, text: edit.text }
      })
      if (edits.some((edit, index) => edit.end < edit.start || edit.start < (edits[index - 1]?.end ?? 0))) return
      const modified = applyMarkdownEdits(source, edits)
      const selection = muya.getCursorOffset()
      const after = textChanges(modified, updated)
      const anchor = selection?.anchor && start + mapCanonicalOffset(after, offsetAt(updated, selection.anchor), false)
      const head = selection?.focus && start + mapCanonicalOffset(after, offsetAt(updated, selection.focus), false)
      return { start, edits, anchor, head }
    })
    if (!result) return

    cm.operation(() => {
      for (const edit of result.edits.reverse()) {
        cm.replaceRange(edit.text, cm.posFromIndex(result.start + edit.start),
          cm.posFromIndex(result.start + edit.end), origin)
      }
      if (result.anchor != null && result.head != null) {
        cm.setSelection(cm.posFromIndex(result.anchor), cm.posFromIndex(result.head))
      }
    })
    cm.focus()
  }

  return {
    withSelection,
    edit,
    read: (cm: CodeMirror.Editor, options: Partial<IMuyaOptions>, bounds: SourceBounds | undefined) =>
      withSelection(cm, options, bounds, readToolbarState) ?? null,
    apply: (cm: CodeMirror.Editor, options: Partial<IMuyaOptions>, bounds: SourceBounds | undefined, action: ToolbarAction) =>
      edit(cm, options, bounds, muya => applyToolbarAction(muya, action), 'format-toolbar')
  }
}
