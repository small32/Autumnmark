import { describe, expect, it } from 'vitest'
import {
  formatCount,
  formatCountPair,
  formatTimestamp
} from '@/components/titleBar/documentStatisticsFormat'

describe('document statistics formatting', () => {
  it('puts the selection before the document count', () => {
    expect(formatCountPair(5, 3, 'en')).toBe('3 / 5')
  })

  it('omits the selection when there is no selection', () => {
    expect(formatCountPair(5, undefined, 'en')).toBe('5')
  })

  it('localizes number grouping', () => {
    expect(formatCount(1024, 'en')).toBe('1,024')
    expect(formatCount(1024, 'de')).toBe('1.024')
  })

  it('formats a valid timestamp and rejects unavailable values', () => {
    const formatted = formatTimestamp(Date.UTC(2026, 9, 19, 10, 23), 'en')
    expect(formatted).toContain('2026')
    expect(formatTimestamp(0, 'en')).toBeNull()
    expect(formatTimestamp(Number.NaN, 'en')).toBeNull()
  })
})
