import { describe, expect, it, vi } from 'vitest'
import { SelectionType } from '@muyajs/core'
import type { Muya } from '@muyajs/core'
import { applyToolbarAction, readToolbarState } from '@/components/editorWithTabs/formatToolbarCommands'

const inlineAffiliation = [{ type: 'p', blockName: 'paragraph.content' }]

function fakeMuya(text: string, start: number, end: number) {
  const setCursor = vi.fn()
  const block = { blockName: 'paragraph.content', text, setCursor, closestBlock: () => null }
  const selection = {
    kind: SelectionType.TEXT,
    context: {
      anchorBlock: block,
      focusBlock: block,
      affiliation: inlineAffiliation,
      isCollapsed: false,
      isSelectionInSameBlock: true,
      formats: []
    },
    anchor: { offset: start, path: [0, 0] },
    focus: { offset: end, path: [0, 0] }
  }
  const muya = {
    canMutate: true,
    canConvertParagraph: () => true,
    canMakeHeadingFromSelection: () => false,
    editor: { isComposing: false },
    getSelection: () => selection,
    getInlineStyleSelection: () => null,
    transact: (action: () => void) => action()
  }
  return { muya: muya as unknown as Muya, block, setCursor }
}

describe('symbol toolbar action', () => {
  it('replaces the selection with the symbol and moves the caret after it', () => {
    const { muya, block, setCursor } = fakeMuya('Hello world', 2, 5)
    applyToolbarAction(muya, { kind: 'symbol', value: '✓' })
    expect(block.text).toBe('He✓ world')
    expect(setCursor).toHaveBeenCalledWith(3, 3, true)
  })

  it('keeps the caret when inserting at a collapsed position and reports availability', () => {
    const { muya, block } = fakeMuya('abc', 1, 1)
    expect(readToolbarState(muya)?.symbols).toBe(true)
    applyToolbarAction(muya, { kind: 'symbol', value: '→' })
    expect(block.text).toBe('a→bc')
  })
})