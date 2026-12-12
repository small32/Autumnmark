import { isolateHistory } from '@codemirror/commands'
import { StateEffect } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view'
import type { IReplaceOption, ISearchOption } from '@muyajs/core'
import { buildRegexValue, matchString, type IStringMatch } from '@muyajs/core/utils/search'
import findLastIndex from 'lodash/findLastIndex'
import { shallowRef } from 'vue'
import type { Editor } from '@/codeMirror'

const highlight = Decoration.mark({ class: 'cm-searchMatch' })
const activeHighlight = Decoration.mark({ class: 'cm-searchMatch-selected' })
const setHighlights = StateEffect.define<{ all: DecorationSet; active: DecorationSet }>()

// View plugins are recreated on swapDoc, so a cached tab cannot restore old highlights.
const searchHighlights = ViewPlugin.define(() => ({
  all: Decoration.none,
  active: Decoration.none,
  update(update) {
    for (const transaction of update.transactions) {
      if (transaction.docChanged) this.all = this.active = Decoration.none
      for (const effect of transaction.effects) {
        if (effect.is(setHighlights)) {
          this.all = effect.value.all
          this.active = effect.value.active
        }
      }
    }
  }
}), {
  decorations: plugin => plugin.all,
  provide: plugin => EditorView.decorations.of(view => view.plugin(plugin)?.active ?? Decoration.none)
})

const endOf = (match: IStringMatch) => match.index + match.match.length

function sourceMatches(cm: Editor, query: string, options: ISearchOption): IStringMatch[] {
  if (!query) return []
  const matches = matchString(cm.getValue(), query, options)
  // Editing any part of an atomic media chip replaces the entire attachment.
  const chips = [...cm.getDoc().markers].filter(marker => marker.options.replacedWith)
    .sort((a, b) => a.from - b.from)
  let chip = 0
  return matches.filter(match => {
    while (chip < chips.length && chips[chip].to <= match.index) chip++
    return match.match.length > 0 && (chip === chips.length || endOf(match) <= chips[chip].from)
  })
}

export class SourceSearch {
  readonly status = shallowRef({ index: -1, count: 0 })
  private matches: IStringMatch[] = []
  private highlights = Decoration.none
  private query = ''
  private options: ISearchOption = {}
  private origin = 0

  constructor(private readonly cm: Editor) {
    cm.on('changes', this.refresh)
    cm.on('swapDoc', this.refresh)
  }

  destroy() {
    this.cm.off('changes', this.refresh)
    this.cm.off('swapDoc', this.refresh)
  }

  getSelection() {
    return this.cm.getSelection()
  }

  focus() {
    this.cm.focus()
  }

  setVisible(visible: boolean) {
    if (visible) {
      this.origin = this.cm.view.state.selection.main.from
      return
    }
    this.clear()
    if (document.activeElement?.closest('.search-bar')) this.focus()
  }

  clear() {
    this.query = ''
    this.matches = []
    this.highlights = Decoration.none
    this.paint(-1, false)
  }

  private refresh = () => {
    if (!this.query) return
    this.origin = this.cm.view.state.selection.main.from
    this.search(this.query, { ...this.options, selectHighlight: false })
  }

  search(query: string, options: ISearchOption) {
    this.query = query
    this.options = options
    this.matches = sourceMatches(this.cm, query, options)
    this.highlights = Decoration.set(this.matches.map(match => highlight.range(match.index, endOf(match))))
    const index = this.matches.findIndex(match => match.index >= this.origin)
    this.paint(this.matches.length ? Math.max(0, index) : -1, !!options.selectHighlight)
  }

  private paint(index: number, select: boolean) {
    const view = this.cm.view
    const match = this.matches[index]
    this.status.value = { index, count: this.matches.length }
    if (!view.plugin(searchHighlights)) {
      if (!match) return
      view.dispatch({ effects: StateEffect.appendConfig.of(searchHighlights) })
    }
    const active = match ? Decoration.set(activeHighlight.range(match.index, endOf(match))) : Decoration.none
    const effects: StateEffect<unknown>[] = [setHighlights.of({ all: this.highlights, active })]
    if (match && select) {
      effects.push(EditorView.scrollIntoView(match.index, { y: 'center' }))
      view.dispatch({ effects, selection: { anchor: match.index, head: endOf(match) } })
    } else {
      view.dispatch({ effects })
    }
  }

  selectMatch(index: number) {
    if (this.matches[index]) this.paint(index, true)
  }

  find(action: 'previous' | 'next') {
    if (!this.matches.length) return
    const { from, to } = this.cm.view.state.selection.main
    if (action === 'next') {
      const index = this.matches.findIndex(match => match.index >= to)
      this.selectMatch(Math.max(0, index))
    } else {
      const index = findLastIndex(this.matches, match => endOf(match) <= from)
      this.selectMatch(index < 0 ? this.matches.length - 1 : index)
    }
  }

  replace(value: string, options: IReplaceOption) {
    const view = this.cm.view
    if (view.state.readOnly || !this.matches.length) return
    const { from, to } = view.state.selection.main
    let targets = this.matches
    if (options.isSingle) {
      const match = this.matches.find(item => item.index === from && endOf(item) === to)
      if (!match) {
        this.find('next')
        return
      }
      targets = [match]
    }
    const changes = targets.map(match => ({
      from: match.index, to: endOf(match), insert: options.isRegexp ? buildRegexValue(match, value) : value
    }))
    view.dispatch({
      changes,
      selection: options.isSingle ? { anchor: from + changes[0].insert.length } : undefined,
      annotations: isolateHistory.of('full')
    })
    if (options.isSingle) this.find('next')
  }
}
