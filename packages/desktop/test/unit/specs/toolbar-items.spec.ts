import { describe, expect, it } from 'vitest'
import { defaultToolbarItems, normalizeToolbarItems } from '@shared/preferences/toolbar'

describe('toolbar item preferences', () => {
  it('keeps the chosen order and ignores unknown or duplicate items', () => {
    expect(normalizeToolbarItems(['symbols', 'no', 'symbols', 'link'])).toEqual(['symbols', 'link'])
    expect(normalizeToolbarItems([])).toEqual([])
  })

  it('restores defaults for invalid or obsolete configurations', () => {
    expect(normalizeToolbarItems(null)).toEqual(defaultToolbarItems)
    expect(normalizeToolbarItems(['obsolete'])).toEqual(defaultToolbarItems)
  })
})
