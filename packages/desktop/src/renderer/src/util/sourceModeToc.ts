import type * as CodeMirror from '@/codeMirror'

type ISourceEditor = Pick<CodeMirror.Editor, 'setCursor' | 'heightAtLine'>

/**
 * Scroll the Source Code editor so `line` sits at the TOP of the viewport,
 * animated.
 *
 * The host supplies whichever scroll container owns this document's viewport.
 * Moving the caret without scrolling lets the heading animate to the top.
 */
export function scrollSourceEditorToLine(
  editor: ISourceEditor,
  line: number,
  scrollContainer: HTMLElement | null | undefined
): void {
  // `ch` is a positional filler: CodeMirror ignores it when `pos` is an object.
  editor.setCursor({ line, ch: 0 }, undefined, { scroll: false })

  if (!scrollContainer) return
  const top = editor.heightAtLine(line, 'local')
  scrollContainer.scrollTo({ top, behavior: 'smooth' })
}
