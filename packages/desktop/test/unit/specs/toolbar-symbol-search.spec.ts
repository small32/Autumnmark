import { expect, it } from 'vitest'
import { searchEmoji } from '@/components/editorWithTabs/emojiSearch'

it('matches localized keywords and exact aliases', () => {
  expect(searchEmoji('点赞').length).toBeGreaterThan(0)
  expect(searchEmoji(':grinning:')[0]?.title).toContain('grinning')
})

it('filters symbols by category and matches multiple terms', () => {
  const results = searchEmoji('箭头 arrows', 'arrows')
  expect(results.length).toBeGreaterThan(0)
  expect(results.every(item => item.category === 'arrows')).toBe(true)
  expect(searchEmoji('箭头 arrows', 'math')).toEqual([])
})
