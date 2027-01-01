import { SelectionType, type InlineStyleProperty, type ITextSelection, type Muya, type TInlineStyleSelection } from '@muyajs/core'

export const toolbarBlockTypes = [
  ['paragraph', 'paragraph'],
  ['heading 1', 'heading1'],
  ['heading 2', 'heading2'],
  ['heading 3', 'heading3'],
  ['heading 4', 'heading4'],
  ['heading 5', 'heading5'],
  ['heading 6', 'heading6'],
  ['blockquote', 'quoteBlock'],
  ['ul-bullet', 'bulletList'],
  ['ol-order', 'orderedList'],
  ['ul-task', 'taskList'],
  ['pre', 'codeFences']
] as const

type BlockType = typeof toolbarBlockTypes[number][0]
type ScriptFormat = 'sup' | 'sub'
type InlineFormat = 'strong' | 'em' | 'del' | 'link' | ScriptFormat
type FormatToken = NonNullable<ReturnType<Muya['getInlineBlockSelection']>>['formats'][number]

interface ScriptToken {
  tag: ScriptFormat
  start: number
  end: number
  contentStart: number
  contentEnd: number
  openTag: string
  closeTag: string
}

type ScriptPlan =
  | { kind: 'multi' }
  | {
    kind: 'single'
    start: number
    end: number
    reversed: boolean
    enclosing: ScriptToken | null
    wholeEnclosing: boolean
    overlapping: readonly FormatToken[]
  }

export type ToolbarAction =
  | { kind: 'symbol'; value: string }
  | { kind: 'block'; type: BlockType }
  | { kind: 'format'; type: InlineFormat }
  | { kind: 'style'; property: InlineStyleProperty; value: string | null }

export interface ToolbarState {
  block: BlockType | null
  blockTypes: readonly BlockType[]
  formats: readonly string[]
  inline: boolean
  script: boolean
  symbols?: boolean
  link: boolean
  styles: TInlineStyleSelection | null
}

const typesByBlock: Readonly<Record<string, BlockType>> = {
  'block-quote': 'blockquote',
  'bullet-list': 'ul-bullet',
  'order-list': 'ol-order',
  'task-list': 'ul-task',
  'code-block': 'pre'
}
const blockTypes = toolbarBlockTypes.map(([type]) => type)
const wrapperTypes: readonly BlockType[] = ['blockquote', 'ul-bullet', 'ol-order', 'ul-task', 'pre']
const inlineLeaves = new Set(['paragraph.content', 'atxheading.content', 'setextheading.content', 'table.cell.content'])
const isHeadingType = (type: BlockType) => type.startsWith('heading ')
const isScriptFormat = (type: InlineFormat): type is ScriptFormat => type === 'sup' || type === 'sub'

function toScriptToken(token: FormatToken): ScriptToken | null {
  if (token.type !== 'html_tag' || !token.closeTag) return null
  const tag = token.tag.toLowerCase()
  if (tag !== 'sup' && tag !== 'sub') return null
  const { start, end } = token.range
  const contentStart = start + token.openTag.length
  const contentEnd = end - token.closeTag.length
  if (contentStart > contentEnd) return null
  return { tag, start, end, contentStart, contentEnd, openTag: token.openTag, closeTag: token.closeTag }
}

function tokenContentRange(token: FormatToken): [number, number] | null {
  const { start, end } = token.range
  if (token.type === 'link') {
    const from = start + 1
    return [from, from + token.anchor.length]
  }
  if (token.type === 'html_tag' && token.closeTag) {
    return [start + token.openTag.length, end - token.closeTag.length]
  }
  if (['strong', 'em', 'del', 'mark', 'inline_math', 'inline_code'].includes(token.type) && 'marker' in token) {
    return [start + token.marker.length, end - token.marker.length]
  }
  return null
}

function insideTagMarkup(token: ScriptToken, offset: number): boolean {
  return (offset > token.start && offset < token.contentStart)
    || (offset > token.contentEnd && offset < token.end)
}

function cutsScriptMarkup(token: ScriptToken, start: number, end: number): boolean {
  if (start === end) return insideTagMarkup(token, start)
  if (token.end <= start || token.start >= end) return false
  if (insideTagMarkup(token, start) || insideTagMarkup(token, end)) return true
  const coversWhole = start <= token.start && end >= token.end
  const touchesContent = start < token.contentEnd && end > token.contentStart
  return !coversWhole && !touchesContent
}

// 成对的 <sup>/<sub> 按内层内容边界判断，避免把 `SO<sub>4</sub>|` 这类外侧光标误判为处于标签内。
function enclosesScriptRange(token: ScriptToken, start: number, end: number): boolean {
  if (start === end) return token.contentStart <= start && start <= token.contentEnd
  return (token.contentStart <= start && end <= token.contentEnd)
    || (start === token.start && end === token.end)
}

function findEnclosingScript(tokens: readonly FormatToken[], start: number, end: number): ScriptToken | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const script = toScriptToken(tokens[i])
    if (script && enclosesScriptRange(script, start, end)) return script
  }
  return null
}

// 内层嵌套格式（如 `<sub><u>3+</u></sub>` 中的 `3+`）也算覆盖整个上下标内容。
function coversFullEnclosingContent(
  enclosing: ScriptToken,
  tokens: readonly FormatToken[],
  selStart: number,
  selEnd: number
): boolean {
  let left = selStart
  let right = selEnd
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i]
    if (token.range.start < enclosing.contentStart || token.range.end > enclosing.contentEnd) continue
    if (token.range.start === enclosing.start && token.range.end === enclosing.end) continue
    const inner = tokenContentRange(token)
    if (inner && inner[0] === left && inner[1] === right) {
      left = token.range.start
      right = token.range.end
    }
  }
  return left === enclosing.contentStart && right === enclosing.contentEnd
}

function splitsInnerFormat(
  tokens: readonly FormatToken[],
  containerStart: number,
  containerEnd: number,
  boundaries: readonly number[]
): boolean {
  return tokens.some(token => {
    const { start, end } = token.range
    if (start < containerStart || end > containerEnd) return false
    return boundaries.some(offset => start < offset && offset < end)
  })
}

function crossesOtherFormat(token: FormatToken, start: number, end: number): boolean {
  if (toScriptToken(token) !== null) return false
  const content = tokenContentRange(token)
  if (!content) return false
  const [from, to] = content
  const { start: tokenStart, end: tokenEnd } = token.range
  if (start === end) {
    return start > tokenStart && start < tokenEnd && (start < from || start > to)
  }
  if (tokenEnd <= start || tokenStart >= end) return false
  const coversWhole = start <= tokenStart && end >= tokenEnd
  const insideContent = from <= start && end <= to
  return !coversWhole && !insideContent
}

function replaceScriptTag(markup: string, tag: ScriptFormat): string {
  return markup.replace(/^(<\/?)(?:sup|sub)\b/i, `$1${tag}`)
}

type InlineFormatReader = {
  getFormatsInRange(cursor: { start: { offset: number }; end: { offset: number } }): { neighbors: FormatToken[] }
}

function inlineFormatsInRange(leaf: ITextSelection['context']['anchorBlock'], start: number, end = start): FormatToken[] {
  const block = leaf as Partial<InlineFormatReader>
  if (typeof block.getFormatsInRange !== 'function') return []
  return block.getFormatsInRange({ start: { offset: start }, end: { offset: end } }).neighbors
}

function insideInlineCode(tokens: readonly FormatToken[], offset: number): boolean {
  return tokens.some(token => token.type === 'inline_code' && token.range.start < offset && offset < token.range.end)
}

function readToolbarContext(muya: Muya) {
  if (!muya.canMutate || muya.editor.isComposing) return null
  const selection = muya.getSelection()
  if (selection?.kind !== SelectionType.TEXT) return null
  const { anchorBlock, focusBlock, affiliation, isCollapsed, isSelectionInSameBlock, formats } = selection.context
  const inline = inlineLeaves.has(anchorBlock.blockName) && inlineLeaves.has(focusBlock.blockName)
  const inTable = affiliation.some(entry => entry.blockName === 'table')
  const sameRoot = selection.anchor.path[0] === selection.focus.path[0]
  const ancestors = [...affiliation].reverse()
  const heading = ancestors.find(entry => /^h[1-6]$/.test(entry.type))
  const container = ancestors.find(entry => typesByBlock[entry.blockName])
  const block = heading
    ? blockTypes[Number(heading.type[1])]
    : container ? typesByBlock[container.blockName] : sameRoot && inline && !inTable ? 'paragraph' : null
  let availableTypes: readonly BlockType[] = []
  if (block === 'pre') {
    availableTypes = ['paragraph', 'pre']
  } else if (inline && !inTable) {
    const blockOperations = isSelectionInSameBlock
      ? blockTypes.filter(type => type === block || type === 'paragraph' || muya.canConvertParagraph(type))
      : sameRoot ? [] : wrapperTypes
    if (isCollapsed) {
      availableTypes = blockOperations
    } else {
      const canMakeHeading = muya.canMakeHeadingFromSelection(selection)
      availableTypes = blockTypes.filter(type => isHeadingType(type) ? canMakeHeading : blockOperations.includes(type))
    }
  }
  const inlineBlock = inline && isCollapsed ? muya.getInlineBlockSelection(anchorBlock) : null
  const canFormatInline = inline && (!isCollapsed || inlineBlock !== null)
  const headingBody = inline && isSelectionInSameBlock && anchorBlock.blockName === 'atxheading.content'
    ? (isCollapsed ? inlineBlock : muya.getInlineBlockSelection(anchorBlock))
    : null
  const rawStart = Math.min(selection.anchor.offset, selection.focus.offset)
  const rawEnd = Math.max(selection.anchor.offset, selection.focus.offset)
  const reversed = selection.anchor.offset > selection.focus.offset
  const scriptStart = headingBody ? Math.max(rawStart, headingBody.selection.anchor.offset) : rawStart
  const scriptEnd = headingBody ? Math.min(rawEnd, headingBody.selection.focus.offset) : rawEnd
  const scriptTokens: readonly FormatToken[] = isSelectionInSameBlock
    ? (isCollapsed ? formats as readonly FormatToken[] : inlineFormatsInRange(anchorBlock, rawStart, rawEnd))
    : []
  const validHeadingScript = anchorBlock.blockName !== 'atxheading.content' || (
    headingBody !== null && (isCollapsed
      ? rawStart >= headingBody.selection.anchor.offset && rawStart <= headingBody.selection.focus.offset
      : scriptStart < scriptEnd)
  )
  const enclosingScript = isSelectionInSameBlock && validHeadingScript
    ? findEnclosingScript(scriptTokens, scriptStart, scriptEnd)
    : null
  let scriptPlan: ScriptPlan | null = null
  if (inline && !muya.options?.disableHtml) {
    if (!isSelectionInSameBlock) {
      const { anchor, focus } = selection
      if (!isCollapsed
        && !insideInlineCode(inlineFormatsInRange(anchorBlock, anchor.offset), anchor.offset)
        && !insideInlineCode(inlineFormatsInRange(focusBlock, focus.offset), focus.offset)) {
        scriptPlan = { kind: 'multi' }
      }
    } else if (validHeadingScript) {
      const cutsMarkup = scriptTokens.some(token => {
        const script = toScriptToken(token)
        return script !== null && cutsScriptMarkup(script, scriptStart, scriptEnd)
      })
      if (!cutsMarkup && !insideInlineCode(scriptTokens, scriptStart) && !insideInlineCode(scriptTokens, scriptEnd)) {
        if (enclosingScript) {
          if (scriptStart === scriptEnd) {
            scriptPlan = {
              kind: 'single',
              start: scriptStart,
              end: scriptEnd,
              reversed,
              enclosing: enclosingScript,
              wholeEnclosing: true,
              overlapping: []
            }
          } else {
            const selStart = scriptStart === enclosingScript.start && scriptEnd === enclosingScript.end
              ? enclosingScript.contentStart
              : scriptStart
            const selEnd = scriptStart === enclosingScript.start && scriptEnd === enclosingScript.end
              ? enclosingScript.contentEnd
              : scriptEnd
            const wholeEnclosing = coversFullEnclosingContent(enclosingScript, scriptTokens, selStart, selEnd)
            const breaksInner = !wholeEnclosing
              && splitsInnerFormat(scriptTokens, enclosingScript.contentStart, enclosingScript.contentEnd, [selStart, selEnd])
            if (!breaksInner) {
              scriptPlan = {
                kind: 'single',
                start: selStart,
                end: selEnd,
                reversed,
                enclosing: enclosingScript,
                wholeEnclosing,
                overlapping: []
              }
            }
          }
        } else if (scriptStart === scriptEnd) {
          if (!scriptTokens.some(token => crossesOtherFormat(token, scriptStart, scriptEnd))) {
            scriptPlan = {
              kind: 'single',
              start: scriptStart,
              end: scriptEnd,
              reversed,
              enclosing: null,
              wholeEnclosing: false,
              overlapping: []
            }
          }
        } else {
          if (!scriptTokens.some(token => crossesOtherFormat(token, scriptStart, scriptEnd))) {
            const overlapping = scriptTokens.filter(token => {
              const script = toScriptToken(token)
              return script !== null && script.end > scriptStart && script.start < scriptEnd
            })
            scriptPlan = {
              kind: 'single',
              start: scriptStart,
              end: scriptEnd,
              reversed,
              enclosing: null,
              wholeEnclosing: false,
              overlapping
            }
          }
        }
      }
    }
  }
  const rawFormats: readonly { type: string; tag?: string }[] = isCollapsed ? inlineBlock?.formats ?? [] : formats
  const nonScriptFormats = rawFormats
    .map(token => token.type === 'html_tag' ? token.tag?.toLowerCase() : token.type)
    .filter((name): name is string => !!name && name !== 'sup' && name !== 'sub')
  const state: ToolbarState = {
    block,
    blockTypes: availableTypes,
    formats: enclosingScript ? [...nonScriptFormats, enclosingScript.tag] : nonScriptFormats,
    inline: canFormatInline,
    script: scriptPlan !== null,
    symbols: inline && isSelectionInSameBlock,
    link: canFormatInline && isSelectionInSameBlock,
    styles: isCollapsed ? inlineBlock?.styles ?? null : inline ? muya.getInlineStyleSelection() : null
  }
  return { selection, inlineBlock, scriptPlan, state }
}

export function readToolbarState(muya: Muya): ToolbarState | null {
  return readToolbarContext(muya)?.state ?? null
}

export function applyToolbarAction(muya: Muya, action: ToolbarAction): void {
  const target = readToolbarContext(muya)
  if (!target) return
  const { selection, inlineBlock, scriptPlan, state } = target

  if (action.kind === 'format' && isScriptFormat(action.type)) {
    if (muya.options.disableHtml || !scriptPlan) return
    applyScriptFormat(muya, selection, scriptPlan, action.type)
    return
  }

  if (action.kind === 'symbol') {
    if (!state.symbols) return
    const block = selection.context.anchorBlock
    const start = Math.min(selection.anchor.offset, selection.focus.offset)
    const end = Math.max(selection.anchor.offset, selection.focus.offset)
    const caret = start + action.value.length
    muya.transact(() => {
      block.text = block.text.slice(0, start) + action.value + block.text.slice(end)
      block.setCursor(caret, caret, true)
    })
    return
  }

  if (action.kind === 'block') {
    if (action.type === state.block || !state.blockTypes.includes(action.type)) return
    if (isHeadingType(action.type) && !selection.context.isCollapsed) {
      muya.makeHeadingFromSelection(Number(action.type.slice('heading '.length)))
      return
    }
    const unwrap = action.type === 'paragraph' && state.block !== null && wrapperTypes.includes(state.block)
    if (unwrap) {
      const targetName = Object.keys(typesByBlock).find(name => typesByBlock[name] === state.block)
      const wrapper = targetName ? selection.context.anchorBlock.closestBlock(targetName) : null
      if (wrapper?.isParent()) muya.withPreservedSelection(() => muya.resetToParagraph(wrapper))
    } else {
      muya.updateParagraph(action.type, { toggle: false })
    }
    return
  }

  const enabled = action.kind === 'style' ? state.styles !== null : action.type === 'link' ? state.link : state.inline
  if (!enabled) return

  muya.transact(() => {
    if (inlineBlock) {
      const selected = muya.setSelection(inlineBlock.selection, { preserveFocus: true })
      if (!selected) return
    }
    if (action.kind === 'style') {
      muya.setInlineStyle(action.property, action.value)
    } else {
      muya.format(action.type)
    }
  })
}

// 单块上下标直接按内层标签边界改写，避免 Muya.format 在边界光标处误拆相邻标签。
function applyScriptFormat(
  muya: Muya,
  selection: NonNullable<ReturnType<typeof readToolbarContext>>['selection'],
  plan: ScriptPlan,
  type: ScriptFormat
): void {
  if (plan.kind === 'multi') {
    muya.format(type)
    return
  }

  const block = selection.context.anchorBlock
  const { start, end, reversed, enclosing, wholeEnclosing, overlapping } = plan
  const text = block.text
  const open = `<${type}>`
  const close = `</${type}>`

  let nextText: string
  let nextStart: number
  let nextEnd: number

  if (start === end && !enclosing) {
    nextText = text.slice(0, start) + open + close + text.slice(start)
    nextStart = start + open.length
    nextEnd = nextStart
  } else if (enclosing && wholeEnclosing) {
    const fullContent = text.slice(enclosing.contentStart, enclosing.contentEnd)
    if (enclosing.tag === type) {
      nextText = text.slice(0, enclosing.start) + fullContent + text.slice(enclosing.end)
      nextStart = start - enclosing.openTag.length
      nextEnd = end - enclosing.openTag.length
    } else {
      const nextOpen = replaceScriptTag(enclosing.openTag, type)
      const nextClose = replaceScriptTag(enclosing.closeTag, type)
      nextText = text.slice(0, enclosing.start) + nextOpen + fullContent + nextClose + text.slice(enclosing.end)
      const delta = nextOpen.length - enclosing.openTag.length
      nextStart = start + delta
      nextEnd = end + delta
    }
  } else if (enclosing) {
    const left = text.slice(enclosing.contentStart, start)
    const middle = text.slice(start, end)
    const right = text.slice(end, enclosing.contentEnd)
    const prefix = left ? enclosing.openTag + left + enclosing.closeTag : ''
    const suffix = right ? enclosing.openTag + right + enclosing.closeTag : ''
    if (enclosing.tag === type) {
      nextText = text.slice(0, enclosing.start) + prefix + middle + suffix + text.slice(enclosing.end)
      nextStart = enclosing.start + prefix.length
      nextEnd = nextStart + middle.length
    } else {
      nextText = text.slice(0, enclosing.start) + prefix + open + middle + close + suffix + text.slice(enclosing.end)
      nextStart = enclosing.start + prefix.length + open.length
      nextEnd = nextStart + middle.length
    }
  } else {
    const base = overlapping.length ? clearRange(text, start, end, overlapping) : { text, start, end }
    let wrapStart = base.start
    let wrapEnd = base.end
    const selected = base.text.slice(wrapStart, wrapEnd)
    if (selected.trim().length > 0) {
      wrapStart += selected.length - selected.trimStart().length
      wrapEnd -= selected.length - selected.trimEnd().length
    }
    nextText = base.text.slice(0, wrapStart) + open + base.text.slice(wrapStart, wrapEnd) + close + base.text.slice(wrapEnd)
    nextStart = wrapStart + open.length
    nextEnd = wrapEnd + open.length
  }

  if (nextText !== text) {
    muya.transact(() => {
      block.text = nextText
      block.setCursor(reversed ? nextEnd : nextStart, reversed ? nextStart : nextEnd, true)
    })
  }
}

function clearRange(text: string, start: number, end: number, formats: readonly FormatToken[]) {
  let beforeEnd = start
  let afterStart = end
  let leading = ''
  let trailing = ''
  let selected = text.slice(start, end)
  let close = ''
  let open = ''
  const remove: Array<[number, number]> = []
  // Muya 先访问父级：先剥离内层标记，再判断外层是否仍含文本。
  for (const token of [...formats].reverse()) {
    const { start: left, end: right } = token.range
    if (right <= start || left >= end) continue
    const range = tokenContentRange(token)
    if (!range) continue
    const [from, to] = range
    if (start >= to || end <= from) continue
    const remainingLeft = text.slice(from, beforeEnd)
    if (remainingLeft.trim()) {
      close += text.slice(to, right)
    } else {
      leading = remainingLeft + leading
      beforeEnd = Math.min(beforeEnd, left)
      if (start < from) remove.push([Math.max(left, start), from])
    }
    const remainingRight = text.slice(afterStart, to)
    if (remainingRight.trim()) {
      open = text.slice(left, from) + open
    } else {
      trailing += remainingRight
      afterStart = Math.max(afterStart, right)
      if (end > to) remove.push([to, Math.min(end, right)])
    }
  }
  for (const [a, b] of remove.sort(([a], [b]) => b - a)) {
    selected = selected.slice(0, a - start) + selected.slice(b - start)
  }
  const before = text.slice(0, beforeEnd) + leading
  const after = trailing + text.slice(afterStart)
  const prefix = close ? before.trimEnd() + close + before.slice(before.trimEnd().length) : before
  const suffix = open ? after.slice(0, after.length - after.trimStart().length) + open + after.trimStart() : after
  return { text: prefix + selected + suffix, start: prefix.length, end: prefix.length + selected.length }
}
