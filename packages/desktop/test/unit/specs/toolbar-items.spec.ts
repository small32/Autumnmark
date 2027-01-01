import { describe, expect, it } from 'vitest'
import { defaultToolbarItems, normalizeToolbarItems, toolbarItems } from '@shared/preferences/toolbar'

describe('toolbar item preferences', () => {
  it('places superscript and subscript between strike and link only for new defaults', () => {
    expect(defaultToolbarItems).toHaveLength(10)
    expect(toolbarItems).toHaveLength(15)
    const delIndex = defaultToolbarItems.indexOf('del')
    expect(defaultToolbarItems.slice(delIndex, delIndex + 4)).toEqual(['del', 'sup', 'sub', 'link'])
    const oldWithoutScripts = defaultToolbarItems.filter(id => id !== 'sup' && id !== 'sub')
    expect(normalizeToolbarItems(oldWithoutScripts)).toEqual(oldWithoutScripts)
  })

  it('keeps the chosen order and ignores unknown or duplicate items', () => {
    expect(normalizeToolbarItems(['symbols', 'no', 'symbols', 'link'])).toEqual(['symbols', 'link'])
    expect(normalizeToolbarItems([])).toEqual([])
  })

  it('restores defaults for invalid or obsolete configurations', () => {
    expect(normalizeToolbarItems(null)).toEqual(defaultToolbarItems)
    expect(normalizeToolbarItems(['obsolete'])).toEqual(defaultToolbarItems)
  })
})
