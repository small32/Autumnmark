import { SelectionType, type InlineStyleProperty, type Muya, type TInlineStyleSelection } from '@muyajs/core'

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
type InlineFormat = 'strong' | 'em' | 'del' | 'link'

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
  const state: ToolbarState = {
    block,
    blockTypes: availableTypes,
    formats: (isCollapsed ? inlineBlock?.formats ?? [] : formats).map(token => token.type),
    inline: canFormatInline,
    symbols: inline && isSelectionInSameBlock,
    link: canFormatInline && isSelectionInSameBlock,
    styles: isCollapsed ? inlineBlock?.styles ?? null : inline ? muya.getInlineStyleSelection() : null
  }
  return { selection, inlineBlock, state }
}

export function readToolbarState(muya: Muya): ToolbarState | null {
  return readToolbarContext(muya)?.state ?? null
}

export function applyToolbarAction(muya: Muya, action: ToolbarAction): void {
  const target = readToolbarContext(muya)
  if (!target) return
  const { selection, inlineBlock, state } = target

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
