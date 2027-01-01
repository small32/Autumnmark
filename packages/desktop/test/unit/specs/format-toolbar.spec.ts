import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CodeMirror from '@/codeMirror'
import type { Editor } from '@/codeMirror'
import { Muya, type IMuyaOptions } from '@muyajs/core'
import { createSourceFormatToolbar } from '@/components/editorWithTabs/sourceFormatToolbar'
import { applyToolbarAction, readToolbarState } from '@/components/editorWithTabs/formatToolbarCommands'

const createRange = document.createRange.bind(document)
const engines: Muya[] = []
const sources: Editor[] = []
beforeEach(() =>
  vi.spyOn(document, 'createRange').mockImplementation(() =>
    Object.assign(createRange(), {
      getBoundingClientRect: () => new DOMRect(),
      getClientRects: () => [] as unknown as DOMRectList
    })
  )
)
afterEach(() => {
  engines.splice(0).forEach(engine => engine.destroy())
  sources.splice(0).forEach(source => source.destroy())
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const rendered = (markdown: string, options: Partial<IMuyaOptions> = {}) => {
  const host = document.createElement('div')
  document.body.append(host)
  const engine = new Muya(host, { markdown, ...options })
  engine.init()
  engines.push(engine)
  return { engine, container: engine.domNode }
}

function select(engine: Muya, a: number, b: number) {
  const ready = engine.setCursorByOffset({ anchor: { line: 0, ch: a }, focus: { line: 0, ch: b } })
  expect(ready).toBe(true)
}

it('keeps existing inline and source formatting commands working', () => {
  const { engine } = rendered('hello world')
  select(engine, 0, 5)
  expect(readToolbarState(engine)?.inline).toBe(true)
  applyToolbarAction(engine, { kind: 'format', type: 'strong' })
  expect(engine.getMarkdown().trim()).toBe('**hello** world')

  const cm = CodeMirror(document.body, { value: 'hello world' })
  sources.push(cm)
  const toolbar = createSourceFormatToolbar()
  const options: Partial<IMuyaOptions> = {}
  cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 5 })
  expect(toolbar.read(cm, options, undefined)?.inline).toBe(true)
  toolbar.apply(cm, options, undefined, { kind: 'format', type: 'em' })
  expect(cm.getValue()).toBe('*hello* world')
})

it('applies, toggles, and switches superscript/subscript for chemical formulas with single-step undo', () => {
  const { engine } = rendered('H2O and Fe3+')
  select(engine, 1, 2)
  applyToolbarAction(engine, { kind: 'format', type: 'sub' })
  expect(engine.getMarkdown().trim()).toBe('H<sub>2</sub>O and Fe3+')
  expect(readToolbarState(engine)?.formats).toContain('sub')

  applyToolbarAction(engine, { kind: 'format', type: 'sub' })
  expect(engine.getMarkdown().trim()).toBe('H2O and Fe3+')
  expect(readToolbarState(engine)?.formats).not.toContain('sub')
  engine.undo()
  expect(engine.getMarkdown().trim()).toBe('H<sub>2</sub>O and Fe3+')

  const feText = engine.getMarkdown().trim()
  const chargeStart = feText.indexOf('3+')
  select(engine, chargeStart, chargeStart + 2)
  applyToolbarAction(engine, { kind: 'format', type: 'sup' })
  expect(engine.getMarkdown().trim()).toBe('H<sub>2</sub>O and Fe<sup>3+</sup>')
  expect(readToolbarState(engine)?.formats).toContain('sup')

  applyToolbarAction(engine, { kind: 'format', type: 'sub' })
  expect(engine.getMarkdown().trim()).toBe('H<sub>2</sub>O and Fe<sub>3+</sub>')
  expect(readToolbarState(engine)?.formats).toContain('sub')
  expect(readToolbarState(engine)?.formats).not.toContain('sup')
  engine.undo()
  expect(engine.getMarkdown().trim()).toBe('H<sub>2</sub>O and Fe<sup>3+</sup>')
})

function expectScriptsBlocked(engine: Muya) {
  const before = engine.getMarkdown()
  expect(readToolbarState(engine)?.script).toBe(false)
  for (const type of ['sup', 'sub'] as const) {
    applyToolbarAction(engine, { kind: 'format', type })
    expect(engine.getMarkdown()).toBe(before)
  }
}

it.each(['`H2O`', '**`H2O`**', '<sub>`H2O`</sub>', '``H2O``'])('protects inline code in %s from script tags', markdown => {
  const { engine } = rendered(markdown)
  const digit = markdown.indexOf('2')
  for (const [start, end] of [[digit, digit + 1], [digit + 1, digit], [digit - 1, digit + 2], [0, digit]]) {
    select(engine, start, end)
    expectScriptsBlocked(engine)
  }
  for (let offset = markdown.indexOf('`') + 1; offset <= markdown.lastIndexOf('`'); offset++) {
    select(engine, offset, offset)
    expectScriptsBlocked(engine)
  }
})

it('allows scripts outside code delimiters and around intact code', () => {
  const { engine } = rendered('`H2O`')
  for (const offset of [0, 5]) {
    select(engine, offset, offset)
    expect(readToolbarState(engine)?.script).toBe(true)
  }
  select(engine, 5, 0)
  applyToolbarAction(engine, { kind: 'format', type: 'sub' })
  expect(engine.getMarkdown().trim()).toBe('<sub>`H2O`</sub>')
})

it('checks both cross-block endpoints in either selection direction', () => {
  const { engine } = rendered('`H2O`\n\n`Fe`')
  for (const [a, b] of [[2, 4], [0, 2]]) {
    const anchor = { line: 0, ch: a }
    const focus = { line: 2, ch: b }
    expect(engine.setCursorByOffset({ anchor, focus })).toBe(true)
    expectScriptsBlocked(engine)
    expect(engine.setCursorByOffset({ anchor: focus, focus: anchor })).toBe(true)
    expectScriptsBlocked(engine)
  }
  expect(engine.setCursorByOffset({ anchor: { line: 0, ch: 0 }, focus: { line: 2, ch: 4 } })).toBe(true)
  expect(readToolbarState(engine)?.script).toBe(true)
})

it('switches and splits superscript/subscript cleanly at inner carets and partial selections', () => {
  const { engine } = rendered('Fe<sub>3+</sub>')
  select(engine, 9, 9)
  expect(readToolbarState(engine)?.formats).toContain('sub')
  applyToolbarAction(engine, { kind: 'format', type: 'sup' })
  expect(engine.getMarkdown().trim()).toBe('Fe<sup>3+</sup>')
  expect(readToolbarState(engine)?.formats).toContain('sup')
  engine.undo()
  expect(engine.getMarkdown().trim()).toBe('Fe<sub>3+</sub>')

  select(engine, 8, 9)
  applyToolbarAction(engine, { kind: 'format', type: 'sup' })
  expect(engine.getMarkdown().trim()).toBe('Fe<sub>3</sub><sup>+</sup>')
  engine.undo()
  expect(engine.getMarkdown().trim()).toBe('Fe<sub>3+</sub>')

  select(engine, 8, 9)
  applyToolbarAction(engine, { kind: 'format', type: 'sub' })
  expect(engine.getMarkdown().trim()).toBe('Fe<sub>3</sub>+')
  engine.undo()
  expect(engine.getMarkdown().trim()).toBe('Fe<sub>3+</sub>')
})

it('rejects partial selections that only touch tag markup or split nested inner formats', () => {
  // 只选中 `<sub>` 或 `</sub>` 标签本身而不含内容时，不能交错插入标签。
  const { engine: htmlEdge } = rendered('H<sub>2</sub>O')
  for (const [start, end] of [[0, 6], [7, 14], [1, 6], [7, 13]] as const) {
    select(htmlEdge, start, end)
    expect(readToolbarState(htmlEdge)?.script).toBe(false)
    applyToolbarAction(htmlEdge, { kind: 'format', type: 'sup' })
    applyToolbarAction(htmlEdge, { kind: 'format', type: 'sub' })
    expect(htmlEdge.getMarkdown().trim()).toBe('H<sub>2</sub>O')
  }

  const { engine: emptyEdge } = rendered('H<sub></sub>O')
  for (const [start, end] of [[0, 6], [6, 13]] as const) {
    select(emptyEdge, start, end)
    expect(readToolbarState(emptyEdge)?.script).toBe(false)
    applyToolbarAction(emptyEdge, { kind: 'format', type: 'sup' })
    expect(emptyEdge.getMarkdown().trim()).toBe('H<sub></sub>O')
  }

  // 嵌套格式内部的部分选区不能切断外层上下标标签。
  const { engine: nestedHtml } = rendered('Fe<sub><u>3+</u></sub>')
  select(nestedHtml, 11, 12)
  expect(readToolbarState(nestedHtml)?.script).toBe(false)
  applyToolbarAction(nestedHtml, { kind: 'format', type: 'sup' })
  applyToolbarAction(nestedHtml, { kind: 'format', type: 'sub' })
  expect(nestedHtml.getMarkdown().trim()).toBe('Fe<sub><u>3+</u></sub>')

  // 选中完整内层文本时仍可整体切换或移除外层上下标。
  select(nestedHtml, 10, 12)
  expect(readToolbarState(nestedHtml)?.script).toBe(true)
  applyToolbarAction(nestedHtml, { kind: 'format', type: 'sup' })
  expect(nestedHtml.getMarkdown().trim()).toBe('Fe<sup><u>3+</u></sup>')
  nestedHtml.undo()
  expect(nestedHtml.getMarkdown().trim()).toBe('Fe<sub><u>3+</u></sub>')
  select(nestedHtml, 10, 12)
  applyToolbarAction(nestedHtml, { kind: 'format', type: 'sub' })
  expect(nestedHtml.getMarkdown().trim()).toBe('Fe<u>3+</u>')

  const { engine: nestedBold } = rendered('Fe<sub>**3+**</sub>')
  select(nestedBold, 10, 11)
  expect(readToolbarState(nestedBold)?.script).toBe(false)
  applyToolbarAction(nestedBold, { kind: 'format', type: 'sup' })
  expect(nestedBold.getMarkdown().trim()).toBe('Fe<sub>**3+**</sub>')

  select(nestedBold, 9, 11)
  expect(readToolbarState(nestedBold)?.script).toBe(true)
  applyToolbarAction(nestedBold, { kind: 'format', type: 'sup' })
  expect(nestedBold.getMarkdown().trim()).toBe('Fe<sup>**3+**</sup>')
  nestedBold.undo()
  expect(nestedBold.getMarkdown().trim()).toBe('Fe<sub>**3+**</sub>')

  const { engine: crossNested } = rendered('Fe<sub><u>3+</u></sub>O')
  select(crossNested, 11, 23)
  expect(readToolbarState(crossNested)?.script).toBe(false)
  applyToolbarAction(crossNested, { kind: 'format', type: 'sup' })
  expect(crossNested.getMarkdown().trim()).toBe('Fe<sub><u>3+</u></sub>O')

  // 首次包裹不能只跨过已有成对格式的一侧边界。
  const { engine: partialUnderline } = rendered('Fe<u>3</u>+')
  for (const [start, end] of [[5, 11], [5, 10], [2, 6], [3, 6], [4, 4]] as const) {
    select(partialUnderline, start, end)
    expect(readToolbarState(partialUnderline)?.script).toBe(false)
    applyToolbarAction(partialUnderline, { kind: 'format', type: 'sup' })
    expect(partialUnderline.getMarkdown().trim()).toBe('Fe<u>3</u>+')
  }

  select(partialUnderline, 5, 6)
  expect(readToolbarState(partialUnderline)?.script).toBe(true)
  applyToolbarAction(partialUnderline, { kind: 'format', type: 'sup' })
  expect(partialUnderline.getMarkdown().trim()).toBe('Fe<u><sup>3</sup></u>+')
  partialUnderline.undo()
  expect(partialUnderline.getMarkdown().trim()).toBe('Fe<u>3</u>+')

  select(partialUnderline, 2, 11)
  expect(readToolbarState(partialUnderline)?.script).toBe(true)
  applyToolbarAction(partialUnderline, { kind: 'format', type: 'sup' })
  expect(partialUnderline.getMarkdown().trim()).toBe('Fe<sup><u>3</u>+</sup>')
  partialUnderline.undo()
  expect(partialUnderline.getMarkdown().trim()).toBe('Fe<u>3</u>+')

  const { engine: formulaUnderline } = rendered('SO<sub>4</sub><u>2</u>-')
  select(formulaUnderline, 17, 23)
  expect(readToolbarState(formulaUnderline)?.script).toBe(false)
  applyToolbarAction(formulaUnderline, { kind: 'format', type: 'sup' })
  expect(formulaUnderline.getMarkdown().trim()).toBe('SO<sub>4</sub><u>2</u>-')
})

it('inserts at collapsed carets without wrapping whole blocks or removing adjacent script tags', () => {
  const { engine } = rendered('SO<sub>4</sub>')
  // 外侧边界光标位于内容范围之外，保留相邻标签。
  select(engine, 14, 14)
  expect(readToolbarState(engine)?.script).toBe(true)
  expect(readToolbarState(engine)?.formats).not.toContain('sub')
  applyToolbarAction(engine, { kind: 'format', type: 'sup' })
  expect(engine.getMarkdown().trim()).toBe('SO<sub>4</sub><sup></sup>')
  expect(engine.getCursorOffset()?.anchor).toEqual({ line: 0, ch: 19 })
  expect(readToolbarState(engine)?.formats).toContain('sup')
  applyToolbarAction(engine, { kind: 'format', type: 'sup' })
  expect(engine.getMarkdown().trim()).toBe('SO<sub>4</sub>')

  select(engine, 14, 14)
  applyToolbarAction(engine, { kind: 'format', type: 'sub' })
  expect(engine.getMarkdown().trim()).toBe('SO<sub>4</sub><sub></sub>')
  engine.undo()

  select(engine, 2, 2)
  expect(readToolbarState(engine)?.formats).not.toContain('sub')
  applyToolbarAction(engine, { kind: 'format', type: 'sup' })
  expect(engine.getMarkdown().trim()).toBe('SO<sup></sup><sub>4</sub>')

  const { engine: adjacent } = rendered('SO<sub>4</sub>2-')
  select(adjacent, 14, 16)
  applyToolbarAction(adjacent, { kind: 'format', type: 'sub' })
  expect(adjacent.getMarkdown().trim()).toBe('SO<sub>4</sub><sub>2-</sub>')

  const { engine: whole } = rendered('<sub>all</sub>')
  select(whole, 14, 14)
  expect(readToolbarState(whole)?.formats).not.toContain('sub')
  applyToolbarAction(whole, { kind: 'format', type: 'sup' })
  expect(whole.getMarkdown().trim()).toBe('<sub>all</sub><sup></sup>')
})

it('supports empty paragraphs while guarding empty ATX headings and disabled HTML', () => {
  const { engine: emptyParagraph } = rendered('')
  select(emptyParagraph, 0, 0)
  expect(readToolbarState(emptyParagraph)?.script).toBe(true)
  applyToolbarAction(emptyParagraph, { kind: 'format', type: 'sub' })
  expect(emptyParagraph.getMarkdown().trim()).toBe('<sub></sub>')
  expect(emptyParagraph.getCursorOffset()?.anchor).toEqual({ line: 0, ch: 5 })

  const { engine: emptyHeading } = rendered('# ')
  select(emptyHeading, 2, 2)
  expect(readToolbarState(emptyHeading)?.script).toBe(false)
  applyToolbarAction(emptyHeading, { kind: 'format', type: 'sub' })
  expect(emptyHeading.getMarkdown().trim()).toBe('#')

  const { engine: heading } = rendered('# H2O')
  select(heading, 0, 0)
  expect(readToolbarState(heading)?.script).toBe(false)
  select(heading, 3, 4)
  expect(readToolbarState(heading)?.script).toBe(true)
  applyToolbarAction(heading, { kind: 'format', type: 'sub' })
  expect(heading.getMarkdown().trim()).toBe('# H<sub>2</sub>O')

  const { engine: headingFull } = rendered('# <sub>2</sub>')
  select(headingFull, 0, 14)
  expect(readToolbarState(headingFull)?.script).toBe(true)
  expect(readToolbarState(headingFull)?.formats).toContain('sub')
  applyToolbarAction(headingFull, { kind: 'format', type: 'sub' })
  expect(headingFull.getMarkdown().trim()).toBe('# 2')

  const { engine: noHtml } = rendered('H2O', { disableHtml: true })
  select(noHtml, 1, 2)
  expect(readToolbarState(noHtml)?.script).toBe(false)
  applyToolbarAction(noHtml, { kind: 'format', type: 'sub' })
  expect(noHtml.getMarkdown().trim()).toBe('H2O')
})

it('handles superscript/subscript selections, boundaries, and tag-markup guards in source mode', () => {
  const toolbar = createSourceFormatToolbar()
  const options: Partial<IMuyaOptions> = {}

  const cm = CodeMirror(document.body, { value: 'SO<sub>4</sub>' })
  sources.push(cm)
  // 光标落在原始 `<s|ub>` 标签内时禁用，避免拆坏标签。
  cm.setCursor({ line: 0, ch: 4 })
  expect(toolbar.read(cm, options, undefined)?.script).toBe(false)
  toolbar.apply(cm, options, undefined, { kind: 'format', type: 'sup' })
  expect(cm.getValue()).toBe('SO<sub>4</sub>')

  cm.setCursor({ line: 0, ch: 14 })
  expect(toolbar.read(cm, options, undefined)?.script).toBe(true)
  expect(toolbar.read(cm, options, undefined)?.formats).not.toContain('sub')
  toolbar.apply(cm, options, undefined, { kind: 'format', type: 'sup' })
  expect(cm.getValue()).toBe('SO<sub>4</sub><sup></sup>')
  expect(cm.getCursor()).toEqual({ line: 0, ch: 19 })
  cm.replaceSelection('2-')
  expect(cm.getValue()).toBe('SO<sub>4</sub><sup>2-</sup>')

  cm.setValue('SO<sub>42-</sub>')
  cm.setSelection({ line: 0, ch: 8 }, { line: 0, ch: 10 })
  toolbar.apply(cm, options, undefined, { kind: 'format', type: 'sup' })
  expect(cm.getValue()).toBe('SO<sub>4</sub><sup>2-</sup>')

  cm.setValue('H<sub>2</sub>O')
  cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 6 })
  expect(toolbar.read(cm, options, undefined)?.script).toBe(false)
  toolbar.apply(cm, options, undefined, { kind: 'format', type: 'sup' })
  expect(cm.getValue()).toBe('H<sub>2</sub>O')

  cm.setValue('')
  cm.setCursor({ line: 0, ch: 0 })
  expect(toolbar.read(cm, options, undefined)?.script).toBe(true)
  toolbar.apply(cm, options, undefined, { kind: 'format', type: 'sub' })
  expect(cm.getValue()).toBe('<sub></sub>')
  expect(cm.getCursor()).toEqual({ line: 0, ch: 5 })
})
