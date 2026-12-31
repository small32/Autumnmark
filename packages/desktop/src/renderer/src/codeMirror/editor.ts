import {
  Annotation, ChangeSet, Compartment, EditorSelection, EditorState, StateEffect, StateField, Transaction,
  type Extension, type Text, type TransactionSpec
} from '@codemirror/state'
import {
  Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap,
  lineNumbers, placeholder, ViewPlugin, WidgetType, type DecorationSet, type KeyBinding
} from '@codemirror/view'
import {
  defaultKeymap, history, historyField, historyKeymap, indentLess, insertTab, isolateHistory, redo, redoDepth,
  selectAll, undo, undoDepth
} from '@codemirror/commands'
import { bracketMatching, indentUnit, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { editorHighlight, editorLanguage, type EditorMode } from './languages'

export interface Position { line: number; ch: number; sticky?: string }
interface Range { from: Position; to: Position }
interface Selection { anchor: Position; head: Position }
interface ScrollOptions { scroll?: boolean }

export interface EditorChange extends Range {
  text: string[]
  removed: string[]
  origin?: string
}

export interface EditorChangeCancellable extends EditorChange {
  update(from?: Position, to?: Position, text?: string[]): void
  cancel(): void
}

export interface EditorOptions {
  value?: string | Doc
  mode?: EditorMode
  lineNumbers?: boolean
  readOnly?: boolean | 'nocursor'
  autofocus?: boolean
  lineWrapping?: boolean
  styleActiveLine?: boolean
  extraKeys?: readonly KeyBinding[]
  direction?: string
  theme?: string
  indentUnit?: number
  tabSize?: number
  placeholder?: string
  lineWiseCopyCut?: boolean
}

const changeOrigin = Annotation.define<string>()
const setWidgets = StateEffect.define<DecorationSet>()
const widgets = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setWidgets)) return effect.value
    }
    return value.map(transaction.changes)
  },
  provide: field => EditorView.decorations.from(field)
})

const lineClass = Decoration.line({ attributes: { class: 'CodeMirror-line' } })
const visibleLineClasses = ViewPlugin.define(view => {
  const decorations = () => Decoration.set(view.viewportLineBlocks.map(line => lineClass.range(line.from)), true)
  return {
    decorations: decorations(),
    update(update) {
      if (update.docChanged || update.viewportChanged) this.decorations = decorations()
    }
  }
}, { decorations: plugin => plugin.decorations })

const classAliases = new Map([
  ['cm-selectionBackground', 'CodeMirror-selected'],
  ['cm-cursor', 'CodeMirror-cursor'],
  ['cm-activeLine', 'CodeMirror-activeline-background'],
  ['cm-activeLineGutter', 'CodeMirror-activeline-gutter'],
  ['cm-gutters', 'CodeMirror-gutters'],
  ['cm-gutter', 'CodeMirror-gutter'],
  ['cm-lineNumbers', 'CodeMirror-linenumbers'],
  ['cm-placeholder', 'CodeMirror-placeholder']
])

// Existing themes target these names. Apply them to CM6's generated view elements.
const viewAliases = ViewPlugin.define(view => {
  const sync = () => {
    for (const [selector, alias] of classAliases) {
      for (const element of view.dom.querySelectorAll('.' + selector + ', .' + alias)) {
        const matches = element.classList.contains(selector)
        if (matches !== element.classList.contains(alias)) element.classList.toggle(alias, matches)
      }
    }
    for (const element of view.dom.querySelectorAll('.cm-lineNumbers .cm-gutterElement:not(.CodeMirror-linenumber)')) {
      element.classList.add('CodeMirror-linenumber')
    }
  }
  const observer = new MutationObserver(sync)
  observer.observe(view.dom, { childList: true, subtree: true, attributeFilter: ['class'] })
  sync()
  return { destroy: () => observer.disconnect() }
})

function indexAt(text: Text, position: Position): number {
  const line = text.line(Math.max(1, Math.min(text.lines, position.line + 1)))
  return position.line >= text.lines ? text.length : line.from + Math.max(0, Math.min(line.length, position.ch))
}

function positionAt(text: Text, offset: number): Position {
  const clamped = Math.max(0, Math.min(offset, text.length))
  const line = text.lineAt(clamped)
  return { line: line.number - 1, ch: clamped - line.from }
}

export const cmpPos = (a: Position, b: Position) => a.line - b.line || a.ch - b.ch

class InlineWidget extends WidgetType {
  constructor(readonly element: HTMLElement, readonly handleMouseEvents: boolean) { super() }
  toDOM() { return this.element }
  override eq(other: InlineWidget) { return this.element === other.element }
  override ignoreEvent() { return !this.handleMouseEvents }
}

interface MarkerOptions { replacedWith?: HTMLElement; atomic?: boolean; handleMouseEvents?: boolean }

export class TextMarker {
  constructor(
    private readonly doc: Doc, private readonly changed: () => void, public from: number, public to: number,
    readonly options: MarkerOptions = {}, readonly bookmark = false
  ) {}
  clear(): void {
    if (this.doc.markers.delete(this)) this.changed()
  }
  find(): Range | undefined {
    if (!this.doc.markers.has(this)) return undefined
    const text = this.doc.state?.doc
    if (!text) return undefined
    return { from: positionAt(text, this.from), to: positionAt(text, this.to) }
  }
}

export class Doc {
  state: EditorState | undefined
  markers = new Set<TextMarker>()

  constructor(readonly text = '', public mode: EditorMode = 'markdown') {}

  lineCount(): number {
    return this.state?.doc.lines ?? this.text.split(/\r\n?|\n/).length
  }

  getValue(): string {
    return this.state?.doc.toString() ?? this.text
  }
}

type EditorEvents = {
  changes: [EditorChange[]]
  change: [EditorChange]
  beforeChange: [EditorChangeCancellable]
  cursorActivity: []
  swapDoc: [Doc]
  modeChange: []
  focus: []
  blur: []
  scroll: []
  contextmenu: [Event]
}

type EditorListener<K extends keyof EditorEvents> = (editor: Editor, ...args: EditorEvents[K]) => void
type EditorListeners = { [K in keyof EditorEvents]: Set<EditorListener<K>> }
const userOrigin = (transaction: Transaction) => transaction.annotation(changeOrigin) ??
  (transaction.isUserEvent('input.paste') ? 'paste' : transaction.isUserEvent('delete.cut') ? 'cut' :
    transaction.isUserEvent('undo') ? 'undo' : transaction.isUserEvent('redo') ? 'redo' : '+input')

export class Editor {
  readonly view: EditorView
  readonly options: EditorOptions
  private doc: Doc
  private readonly settings = new Compartment()
  private readonly listeners: EditorListeners = {
    changes: new Set(), change: new Set(), beforeChange: new Set(), cursorActivity: new Set(),
    swapDoc: new Set(), modeChange: new Set(), focus: new Set(), blur: new Set(), scroll: new Set(), contextmenu: new Set()
  }
  private readonly extensions: Extension
  private pending: EditorChange[] = []
  private activity = false
  private markerDirty = false
  private batching = 0

  constructor(parent: HTMLElement, options: EditorOptions = {}) {
    this.doc = options.value instanceof Doc ? options.value : new Doc(options.value, options.mode)
    this.options = { mode: this.doc.mode, lineWiseCopyCut: true, ...options }
    this.extensions = [
      history(), widgets, visibleLineClasses, viewAliases, drawSelection(),
      syntaxHighlighting(editorHighlight), bracketMatching(),
      EditorState.allowMultipleSelections.of(true),
      EditorView.atomicRanges.of(view => view.state.field(widgets)),
      EditorState.transactionFilter.of(transaction => this.filterChanges(transaction)),
      this.settings.of(this.settingsExtension())
    ]
    this.doc.state = EditorState.create({ doc: this.doc.text, extensions: this.extensions })
    this.view = new EditorView({
      parent,
      state: this.doc.state,
      dispatchTransactions: (transactions, view) => this.commit(transactions, view)
    })
    const root = this.view.dom
    Object.assign(root, { CodeMirror: this })
    this.view.scrollDOM.classList.add('CodeMirror-scroll')
    this.view.contentDOM.addEventListener('focus', () => this.emit('focus'))
    this.view.contentDOM.addEventListener('blur', () => this.emit('blur'))
    root.addEventListener('contextmenu', event => this.emit('contextmenu', event))
    this.view.scrollDOM.addEventListener('scroll', () => this.emit('scroll'), { passive: true })
    if (options.autofocus) this.focus()
  }

  private settingsExtension(): Extension {
    const options = this.options
    const indent = Math.max(1, options.indentUnit ?? 2)
    return [
      editorLanguage(options.mode ?? 'markdown'),
      EditorState.readOnly.of(!!options.readOnly), EditorView.editable.of(!options.readOnly),
      EditorView.editorAttributes.of({ class: 'CodeMirror cm-s-' + (options.theme ?? 'default') }),
      EditorView.contentAttributes.of({ dir: options.direction === 'rtl' ? 'rtl' : 'ltr',
        class: 'CodeMirror-code CodeMirror-lines CodeMirror-sizer',
        tabindex: options.readOnly === 'nocursor' ? '-1' : '0' }),
      EditorState.tabSize.of(options.tabSize ?? 4), indentUnit.of(' '.repeat(indent)),
      keymap.of([...(options.extraKeys ?? []), ...historyKeymap, ...defaultKeymap]),
      options.readOnly ? [] : keymap.of([{ key: 'Tab', run: insertTab, shift: indentLess }]),
      options.lineNumbers ? lineNumbers() : [],
      options.lineWrapping ? EditorView.lineWrapping : [],
      options.styleActiveLine ? [highlightActiveLine(), highlightActiveLineGutter()] : [],
      options.placeholder ? placeholder(options.placeholder) : []
    ]
  }

  private filterChanges(transaction: Transaction): Transaction | TransactionSpec {
    if (!transaction.docChanged || !this.listeners.beforeChange?.size) return transaction
    const text = transaction.startState.doc
    const spec: { from: number; to: number; insert: string }[] = []
    const origin = userOrigin(transaction)
    let altered = false
    transaction.changes.iterChanges((from, to, _insertFrom, _insertTo, insert) => {
      const change: EditorChangeCancellable = {
        from: positionAt(text, from), to: positionAt(text, to), text: insert.toJSON(),
        removed: text.sliceString(from, to).split('\n'), origin,
        update(nextFrom, nextTo, lines) {
          if (nextFrom) this.from = nextFrom
          if (nextTo) this.to = nextTo
          if (lines) this.text = lines
          altered = true
        },
        cancel() { canceled = altered = true }
      }
      let canceled = false
      this.emit('beforeChange', change)
      if (!canceled) {
        spec.push({ from: indexAt(text, change.from), to: indexAt(text, change.to), insert: change.text.join('\n') })
      }
    })
    if (!altered) return transaction
    const changes = ChangeSet.of(spec, text.length)
    const mapping = transaction.changes.invertedDesc.composeDesc(changes.desc)
    return {
      changes, selection: transaction.selection?.map(mapping), effects: transaction.effects,
      annotations: [changeOrigin.of(origin), Transaction.userEvent.of(transaction.annotation(Transaction.userEvent) ?? ''),
        Transaction.addToHistory.of(transaction.annotation(Transaction.addToHistory) ?? true),
        isolateHistory.of(transaction.annotation(isolateHistory) ?? 'after')],
      scrollIntoView: transaction.scrollIntoView
    }
  }

  private commit(transactions: readonly Transaction[], view: EditorView): void {
    const previous = view.state
    view.update(transactions)
    this.doc.state = view.state
    for (const transaction of transactions) {
      if (!transaction.docChanged) continue
      const changes = transaction.changes
      for (const marker of this.doc.markers) {
        const start = changes.mapPos(marker.from, 1)
        const end = changes.mapPos(marker.to, marker.bookmark ? 1 : -1)
        if (!marker.bookmark && end <= start) this.doc.markers.delete(marker)
        else { marker.from = start; marker.to = end }
      }
      changes.iterChanges((from, to, _start, _end, insert) => {
        const text = transaction.startState.doc
        this.pending.push({
          from: positionAt(text, from), to: positionAt(text, to),
          text: insert.toJSON(), removed: text.sliceString(from, to).split('\n'), origin: userOrigin(transaction)
        })
      })
    }
    if (!previous.selection.eq(view.state.selection)) this.activity = true
    if (!this.batching) this.flush()
  }

  private flush(): void {
    const pending = this.pending
    this.pending = []
    const activity = this.activity
    this.activity = false
    this.batching++
    try {
      for (const change of pending) this.emit('change', change)
      if (pending.length) this.emit('changes', pending)
      if (activity) this.emit('cursorActivity')
      if (this.markerDirty) this.refreshWidgets()
    } finally {
      this.batching--
    }
    if (this.pending.length || this.activity || this.markerDirty) this.flush()
  }

  private refreshWidgets(): void {
    this.markerDirty = false
    const decorations = [...this.doc.markers].flatMap(marker => {
      const { replacedWith, handleMouseEvents } = marker.options
      return replacedWith && marker.from < marker.to
        ? [Decoration.replace({ widget: new InlineWidget(replacedWith, handleMouseEvents ?? false) }).range(marker.from, marker.to)]
        : []
    })
    this.view.dispatch({ effects: setWidgets.of(Decoration.set(decorations, true)) })
  }

  private markWidgetsDirty = () => {
    this.markerDirty = true
    if (!this.batching) this.flush()
  }

  on<K extends keyof EditorEvents>(event: K, listener: EditorListener<K>): void {
    this.listeners[event].add(listener)
  }

  off<K extends keyof EditorEvents>(event: K, listener: EditorListener<K>): void {
    this.listeners[event]?.delete(listener)
  }

  private emit<K extends keyof EditorEvents>(event: K, ...args: EditorEvents[K]): void {
    for (const listener of this.listeners[event] ?? []) listener(this, ...args)
  }

  operation<T>(perform: () => T): T {
    this.batching++
    try {
      return perform()
    } finally {
      if (!--this.batching) this.flush()
    }
  }

  getDoc() { return this.doc }
  swapDoc(doc: Doc): Doc {
    const previous = this.doc
    if (doc === previous) return previous
    this.doc = doc
    const state = doc.state ?? EditorState.create({ doc: doc.text, extensions: this.extensions })
    this.options.mode = doc.mode
    this.view.setState(state.update({ effects: this.settings.reconfigure(this.settingsExtension()) }).state)
    this.doc.state = this.view.state
    this.emit('swapDoc', previous)
    return previous
  }

  setOption<K extends keyof EditorOptions>(name: K, value: EditorOptions[K]): void {
    if (this.options[name] === value) return
    this.options[name] = value
    if (name === 'mode') {
      this.doc.mode = this.options.mode ?? 'markdown'
    }
    this.view.dispatch({ effects: this.settings.reconfigure(this.settingsExtension()) })
    if (name === 'mode') this.emit('modeChange')
  }
  getOption<K extends keyof EditorOptions>(name: K): EditorOptions[K] { return this.options[name] }

  private get text(): Text { return this.view.state.doc }
  getValue() { return this.text.toString() }
  firstLine() { return 0 }
  lastLine() { return this.text.lines - 1 }
  lineCount() { return this.text.lines }
  getLine(line: number) { return line >= 0 && line < this.text.lines ? this.text.line(line + 1).text : '' }
  posFromIndex(offset: number) { return positionAt(this.text, offset) }
  indexFromPos(position: Position) { return indexAt(this.text, position) }
  getRange(from: Position, to: Position) { return this.text.sliceString(this.indexFromPos(from), this.indexFromPos(to)) }
  getSelection() { return this.view.state.selection.ranges.map(range => this.text.sliceString(range.from, range.to)).join('\n') }
  somethingSelected() { return this.view.state.selection.ranges.some(range => !range.empty) }
  getCursor(which?: 'head' | 'anchor' | 'from' | 'to' | 'focus' | boolean) {
    const selection = this.view.state.selection.main
    const offset = which === 'anchor' ? selection.anchor : which === 'from' || which === true ? selection.from :
      which === 'to' || which === false ? selection.to : selection.head
    const position = this.posFromIndex(offset)
    if (selection.empty && selection.assoc) position.sticky = selection.assoc < 0 ? 'before' : 'after'
    return position
  }
  listSelections(): Selection[] {
    return this.view.state.selection.ranges.map(range => ({ anchor: this.posFromIndex(range.anchor), head: this.posFromIndex(range.head) }))
  }

  setCursor(position: Position | number, ch = 0, options?: ScrollOptions): void {
    const cursor = typeof position === 'number' ? { line: position, ch } : position
    this.setSelection(cursor, cursor, options)
  }
  setSelection(anchor: Position, head = anchor, options?: ScrollOptions): void {
    this.setSelections([{ anchor, head }], 0, options)
  }
  setSelections(selections: Selection[], primary = 0, options?: ScrollOptions): void {
    const ranges = selections.map(({ anchor, head }) => EditorSelection.range(
      this.indexFromPos(anchor), this.indexFromPos(head), undefined, undefined,
      head.sticky === 'before' ? -1 : head.sticky === 'after' ? 1 : undefined
    ))
    this.view.dispatch({ selection: EditorSelection.create(ranges, primary), scrollIntoView: options?.scroll !== false })
  }

  /** Keep a host edit separate from adjacent typing, even when it changes several ranges. */
  replaceRanges(changes: { from: number; to: number; insert: string }[], origin: string): void {
    if (this.options.readOnly || !changes.length) return
    this.view.dispatch({ changes, annotations: [changeOrigin.of(origin), isolateHistory.of('full')] })
  }

  replaceRange(insert: string, from: Position, to = from, origin = '+input'): void {
    if (this.options.readOnly) return
    const annotations: Annotation<unknown>[] = [changeOrigin.of(origin)]
    if (!this.batching && !origin.startsWith('+')) annotations.push(isolateHistory.of('full'))
    this.view.dispatch({
      changes: { from: this.indexFromPos(from), to: this.indexFromPos(to), insert },
      annotations
    })
  }
  replaceSelection(insert: string, collapse: 'start' | 'end' | 'around' = 'end', origin = '+input'): void {
    this.replaceSelections(this.view.state.selection.ranges.map(() => insert), collapse, origin)
  }
  replaceSelections(inserts: string[], collapse: 'start' | 'end' | 'around' = 'end', origin = '+input'): void {
    if (this.options.readOnly) return
    let index = 0
    const transaction = this.view.state.changeByRange(range => {
      const insert = inserts[index++].replace(/\r\n?/g, '\n')
      const head = collapse === 'start' ? range.from : range.from + insert.length
      const anchor = collapse === 'around' ? range.from : head
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(anchor, head) }
    })
    const annotations: Annotation<unknown>[] = [changeOrigin.of(origin)]
    if (!this.batching && !origin.startsWith('+')) annotations.push(isolateHistory.of('full'))
    this.view.dispatch({ ...transaction, scrollIntoView: true, annotations })
  }

  setValue(value: string): void {
    if (value === this.getValue()) return
    this.view.dispatch({
      changes: { from: 0, to: this.text.length, insert: value }, selection: { anchor: 0 },
      annotations: [changeOrigin.of('setValue'), isolateHistory.of('full')]
    })
  }

  findMarks(from: Position, to: Position): TextMarker[] {
    const start = this.indexFromPos(from)
    const end = this.indexFromPos(to)
    return [...this.doc.markers].filter(marker => !marker.bookmark && marker.from <= end && marker.to >= start)
  }

  markText(from: Position, to: Position, options: MarkerOptions = {}): TextMarker {
    const marker = new TextMarker(this.doc, this.markWidgetsDirty, this.indexFromPos(from), this.indexFromPos(to), options)
    this.doc.markers.add(marker)
    if (options.replacedWith) this.markWidgetsDirty()
    return marker
  }
  setBookmark(position: Position) {
    const offset = this.indexFromPos(position)
    const marker = new TextMarker(this.doc, this.markWidgetsDirty, offset, offset, {}, true)
    this.doc.markers.add(marker)
    return { clear: () => marker.clear(), find: () => marker.find()?.from }
  }

  execCommand(command: 'undo' | 'redo' | 'selectAll'): void {
    if (command === 'selectAll') selectAll(this.view)
    else if (!this.options.readOnly) {
      if (command === 'undo') undo(this.view)
      else redo(this.view)
    }
  }
  undo() { this.execCommand('undo') }
  historySize() { return { undo: undoDepth(this.view.state), redo: redoDepth(this.view.state) } }

  getHistory(): unknown { return this.view.state.toJSON({ history: historyField }).history }
  setHistory(historyData: unknown): void {
    const snapshot = this.view.state.toJSON()
    const state = EditorState.fromJSON({ ...snapshot, history: historyData }, { extensions: this.extensions }, { history: historyField })
    this.restoreState(state)
  }
  clearHistory(): void {
    const state = EditorState.create({ doc: this.text, selection: this.view.state.selection, extensions: this.extensions })
    this.restoreState(state)
  }
  private restoreState(state: EditorState): void {
    this.view.setState(state.update({ effects: this.settings.reconfigure(this.settingsExtension()) }).state)
    this.doc.state = this.view.state
    this.refreshWidgets()
  }

  isMarkdownProse(position: Position): boolean {
    for (let node = syntaxTree(this.view.state).resolve(this.indexFromPos(position), -1);;) {
      if (/^(?:FencedCode|CodeBlock|InlineCode|HTMLBlock|Comment|MathInline|MathBlock)$/.test(node.name)) return false
      if (!node.parent) return true
      node = node.parent
    }
  }

  focus() { this.view.focus() }
  hasFocus() { return this.view.hasFocus }
  getWrapperElement() { return this.view.dom }
  getScrollerElement() { return this.view.scrollDOM }
  getInputField() { return this.view.contentDOM }
  getScrollInfo() {
    const scroller = this.view.scrollDOM
    return { top: scroller.scrollTop, left: scroller.scrollLeft, height: scroller.scrollHeight,
      width: scroller.scrollWidth, clientHeight: scroller.clientHeight, clientWidth: scroller.clientWidth }
  }
  scrollTo(left: number | null, top: number | null): void {
    if (left !== null) this.view.scrollDOM.scrollLeft = left
    if (top !== null) this.view.scrollDOM.scrollTop = top
  }
  positionWindow(offset: number, inset: number): void {
    const view = this.view
    const anchor = Math.min(Math.max(0, offset), view.state.doc.length)
    // setState starts with estimated heights. Resolve the new visible lines before the old scroll offset can paint.
    view.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: 'start', yMargin: inset }) })
    view.lineBlockAtHeight(view.scrollDOM.scrollTop)
    view.scrollDOM.scrollTop = view.lineBlockAt(anchor).top + view.documentPadding.top - inset
  }
  scrollIntoView(position: Position, margin = 0) {
    this.view.dispatch({ effects: EditorView.scrollIntoView(this.indexFromPos(position), { yMargin: margin }) })
  }
  heightAtLine(line: number, space: 'local' | 'window' = 'local') {
    const top = this.view.lineBlockAt(this.indexFromPos({ line, ch: 0 })).top
    return top + (space === 'window' ? this.view.documentTop : this.view.documentPadding.top)
  }
  lineAtHeight(top: number, space: 'local' | 'window' = 'local') {
    const origin = space === 'window' ? this.view.documentTop : this.view.documentPadding.top
    return this.posFromIndex(this.view.lineBlockAtHeight(top - origin).from).line
  }
  coordsChar(point: { left: number; top: number }, _space: 'window' = 'window') {
    const offset = this.view.posAtCoords({ x: point.left, y: point.top }, false)
    return this.posFromIndex(offset ?? this.view.state.selection.main.head)
  }
  charCoords(position: Position, _space: 'window' = 'window') {
    const offset = this.indexFromPos(position)
    const coords = this.view.coordsAtPos(offset, 1)
    if (coords) return coords
    const { left } = this.view.contentDOM.getBoundingClientRect()
    const line = this.view.lineBlockAt(offset)
    return { left, right: left, top: this.view.documentTop + line.top, bottom: this.view.documentTop + line.bottom }
  }
  cursorCoords(position = this.getCursor(), space: 'window' = 'window') { return this.charCoords(position, space) }
  refresh() { this.view.requestMeasure() }
  destroy() { this.view.destroy() }
}
