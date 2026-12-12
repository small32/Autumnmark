import type * as CodeMirror from '@/codeMirror'
import { Muya, ParagraphQuickInsertMenu, TableChessboard, type IMuyaOptions } from '@muyajs/core'
import { replaceBlockByLabel } from '@muyajs/core/block/blockTransforms'
import { checkQuickInsert, inlineBlankQuery } from '@muyajs/core/ui/paragraphQuickInsertMenu/index'
import { EMPTY_BLANK } from '@muyajs/core/utils/documentFields'
import type { createSourceFormatToolbar } from './sourceFormatToolbar'

interface SourceContext {
  options: Partial<IMuyaOptions>
  bounds?: { startsDocument: boolean; end: boolean }
}

function quickInsertAtCaret(muya: Muya) {
  const selection = muya.editor.selection.getTextSelection()
  const content = selection?.anchor.block
  const block = content?.parent
  if (!selection?.isCollapsed || content?.blockName !== 'paragraph.content' || !block) return

  const end = selection.anchor.offset
  const text = content.text
  const whole = end === text.length && checkQuickInsert(text)
  const range = whole ? { query: text.slice(1), start: 0, end } : inlineBlankQuery(text, end)
  if (!range) return

  const topLevel = !!block.parent?.isScrollPage
  return {
    content, block, range, topLevel, inline: !whole,
    frontMatter: muya.options.frontMatter && topLevel && !block.prev
  }
}

export function createSourceQuickInsert(
  cm: CodeMirror.Editor,
  source: ReturnType<typeof createSourceFormatToolbar>,
  context: () => SourceContext | undefined
) {
  let tools: ReturnType<typeof createTools> | undefined
  let target: { doc: CodeMirror.Doc; caret: CodeMirror.Position } | undefined

  function close(): void {
    tools?.menu.hide()
    tools?.table.hide()
    target = undefined
  }

  function insidePopup(node: EventTarget | null): boolean {
    return node instanceof Node && !!(tools?.menu.container?.contains(node) || tools?.table.container?.contains(node))
  }

  function createTools(options: Partial<IMuyaOptions>) {
    // CodeMirror owns the text and selection. This Muya instance only hosts the floating menus.
    const host = new Muya(document.createElement('div'), options)
    const menu = new ParagraphQuickInsertMenu(host, { keyboardShortcuts: false, getShortcut: () => '' })
    const table = new TableChessboard(host)
    menu.container?.addEventListener('mousedown', event => event.preventDefault())
    table.container?.addEventListener('keydown', event => {
      if (event instanceof KeyboardEvent && event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        close()
        cm.focus()
      }
    })
    host.eventCenter.attachDOMEvent(document, 'pointerdown', event => {
      if (!insidePopup(event.target)) close()
    }, true)
    window.addEventListener('blur', close)
    return { host, menu, table }
  }

  function sameTarget(): boolean {
    if (!target || cm.getDoc() !== target.doc || cm.somethingSelected() || cm.listSelections().length !== 1) return false
    const caret = cm.getCursor()
    return caret.line === target.caret.line && caret.ch === target.caret.ch
  }

  const reference = {
    contextElement: cm.getScrollerElement(),
    getBoundingClientRect() {
      const { left, top, bottom } = cm.cursorCoords(undefined, 'window')
      return new DOMRect(left, top, 0, bottom - top)
    }
  }

  function apply(label: string, dimensions?: { rows: number; columns: number }): void {
    const active = sameTarget() ? context() : undefined
    close()
    if (!active) return
    source.edit(cm, active.options, active.bounds, muya => {
      const selected = quickInsertAtCaret(muya)
      if (!selected) return
      const { content, block, range, inline } = selected
      if (label === 'inline-blank') {
        content.replaceTextRange(range.start, range.end, EMPTY_BLANK)
        const caret = range.start + EMPTY_BLANK.length
        content.setCursor(caret, caret, true)
      } else if (dimensions) {
        muya.createTable(dimensions, { replace: true, block })
      } else if (!inline) {
        replaceBlockByLabel({ block, muya, label })
      }
    }, 'quick-insert')
  }

  function update(changes: CodeMirror.EditorChange[]): void {
    const continuing = tools?.menu.status
    if (!changes.every(change =>
      change.origin === '+input' || change.origin === '*compose' || (continuing && change.origin === '+delete'))) {
      close()
      return
    }
    refresh()
  }

  function compositionEnd(text: string): void {
    // CodeMirror may have already applied the same text while the IME candidates were open.
    if (text && !sameTarget()) refresh()
  }

  function refresh(): void {
    const active = cm.hasFocus() ? context() : undefined
    if (!active || cm.somethingSelected()) {
      close()
      return
    }
    const caret = cm.getCursor()
    if (!/[/、]\S*$/.test(cm.getLine(caret.line).slice(0, caret.ch))) {
      close()
      return
    }
    const selected = source.withSelection(cm, active.options, active.bounds, quickInsertAtCaret)
    if (!selected) {
      close()
      return
    }

    const { range, inline, topLevel, frontMatter } = selected
    const { host, menu, table } = tools ??= createTools(active.options)
    table.hide()
    host.setOptions({ githubAlerts: active.options.githubAlerts, texMathDollars: active.options.texMathDollars })
    if (active.options.locale) host.i18n.locale(active.options.locale)
    target = { doc: cm.getDoc(), caret }
    menu.showForSource(reference, range.query, { topLevel, frontMatter, inline }, label => {
      if (label === 'table') {
        host.eventCenter.emit('muya-table-picker', { row: -1, column: -1 }, reference, (row: number, column: number) => {
          apply(label, { rows: row + 1, columns: column + 1 })
        })
      } else {
        apply(label)
      }
    })
  }

  function keydown(event: KeyboardEvent): void {
    if (!tools || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const { menu, table } = tools
    if (!menu.status && !table.status) return
    if (!sameTarget() || !context()) {
      close()
      return
    }
    if (event.key === 'Escape') {
      close()
    } else if (table.status) {
      table.handleKeydown(event)
      return
    } else if (menu.activeItem && event.key === 'Enter') {
      menu.selectItem(menu.activeItem)
    } else if (menu.activeItem && ['ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) {
      menu.step(event.key === 'ArrowUp' ? 'previous' : 'next')
    } else {
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return {
    close, update, compositionEnd, keydown,
    cursorActivity() {
      if (target) queueMicrotask(() => {
        if (target && !sameTarget()) close()
      })
    },
    blur() {
      queueMicrotask(() => {
        if (!cm.hasFocus() && !insidePopup(document.activeElement)) close()
      })
    },
    destroy() {
      close()
      window.removeEventListener('blur', close)
      tools?.menu.destroy()
      tools?.table.destroy()
      tools?.host.destroy()
      tools = undefined
    }
  }
}
