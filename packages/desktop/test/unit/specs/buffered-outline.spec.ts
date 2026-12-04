import { describe, expect, it } from 'vitest'
import { getMarkdownOutline } from '@muyajs/core/state/markdownOutline'
import { BufferedOutlineScanner, type BufferedOutlineHeading } from '@shared/bufferedOutline'
import { MARKDOWN_CONTEXT_CHECKPOINT_PAGES } from '@shared/markdownContextIndex'
import { OutlineHeights, OutlineRows } from '@/util/virtualOutline'

describe('buffered heading index', () => {
  it('keeps cross-page headings, definitions and document-wide anchors', () => {
    const pages = [
      '# Same\n\n```md\n# Not a heading\n',
      '```\n\n<!--\n## Not a heading\n',
      '-->\n\n## Same\n\nA *long* title\n',
      'continues\n-----------\n\n## [Link][ref]\n',
      '\n[ref]: /target\n\n### Same\n'
    ]
    const scanner = new BufferedOutlineScanner({})
    const headings: BufferedOutlineHeading[] = []
    for (const [page, text] of pages.entries()) {
      const batch = scanner.addPages([text], page === pages.length - 1)
      headings.length = batch.start
      headings.push(...batch.items)
    }
    const actual = headings.map(({ lvl, anchor, content, contentHtml, position }) => ({
      lvl, anchor, content, contentHtml,
      offset: pages.slice(0, position.page).join('').length + position.offset
    }))
    const expected = getMarkdownOutline(pages.join('')).headings.map(({ lvl, anchor, content, contentHtml, offset }) => ({
      lvl, anchor, content, contentHtml, offset
    }))
    expect(actual).toEqual(expected)
  })

  it('resumes at an unaffected checkpoint and reassigns duplicate anchors', () => {
    const scanner = new BufferedOutlineScanner({})
    const prefix = Array.from({ length: MARKDOWN_CONTEXT_CHECKPOINT_PAGES }, () => '# Same\n\n')
    const first = scanner.addPages([...prefix, '# Extra\n', '## Same\n'], false)
    expect(first.items.at(-1)?.anchor).toBe(`same-${prefix.length}`)
    expect(scanner.rewind(prefix.length + 1)).toEqual({ page: prefix.length, start: prefix.length })
    const next = scanner.addPages(['# Same\n', '## Same\n'], true)
    expect(next.items.map(heading => heading.anchor)).toEqual([`same-${prefix.length}`, `same-${prefix.length + 1}`])
  })

  it('reuses the indexed suffix while updating duplicate anchors and offsets', () => {
    const interval = MARKDOWN_CONTEXT_CHECKPOINT_PAGES
    const pages = Array.from({ length: interval * 3 }, () => 'Ordinary text\n\n')
    pages[0] = '# Same\n\n## Nearby\n\n'
    pages[interval + 1] = '# Same\n\n'
    pages[interval * 2] = '# Tail\n\n'
    const scanner = new BufferedOutlineScanner({})
    scanner.addPages(pages, true)

    pages[0] = '# Renamed\n\n## Nearby\n\n'
    scanner.rewind(0, 0)
    const updated = scanner.addPages(pages.slice(0, interval), false)
    expect(updated.scannedPages).toBe(pages.length)
    expect(updated.items).toEqual(new BufferedOutlineScanner({}).addPages(pages, true).items)
    expect(updated.items.map(item => item.anchor)).toEqual(['renamed', 'nearby', 'same', 'tail'])
  })

  it('keeps scanning when an edit changes the syntax that enters a previously indexed page', () => {
    const interval = MARKDOWN_CONTEXT_CHECKPOINT_PAGES
    const pages = Array.from({ length: interval * 3 }, () => '# Ordinary title\n\n')
    pages[interval + 1] = '~~~\n'
    const scanner = new BufferedOutlineScanner({})
    scanner.addPages(pages, true)

    pages[0] = '~~~\n'
    scanner.rewind(0, 0)
    expect(scanner.addPages(pages.slice(0, interval), false)).toMatchObject({ scannedPages: interval, items: [] })
    const updated = scanner.addPages(pages.slice(interval), true)
    expect(updated.items).toEqual(new BufferedOutlineScanner({}).addPages(pages, true).items)
  })

  it('extends an interrupted rescan through newly changed pages before reusing the suffix', () => {
    const interval = MARKDOWN_CONTEXT_CHECKPOINT_PAGES
    const pages = Array.from({ length: interval * 3 }, () => 'Ordinary text\n\n')
    pages[0] = '# Initial\n\n'
    const scanner = new BufferedOutlineScanner({})
    scanner.addPages(pages, true)

    pages[0] = '# Changed\n\n'
    scanner.rewind(0, 0)
    scanner.addPages(pages.slice(0, 4), false)
    pages[interval + 1] = '# Added during the rescan\n\n'
    scanner.rewind(0, interval + 1)
    const first = scanner.addPages(pages.slice(0, interval), false)
    expect(first.scannedPages).toBe(interval)
    const finished = scanner.addPages(pages.slice(interval, interval * 2), false)
    expect(finished.scannedPages).toBe(pages.length)
    expect([...first.items, ...finished.items]).toEqual(new BufferedOutlineScanner({}).addPages(pages, true).items)
  })

  it('keeps container titles out of the outline and resolves tab labels across pages', () => {
    const pages = [
      '> # Quoted\nquoted paragraph\n===\n\n- # Nested\n  ## Also nested\n\n',
      '<!-- tabs -->\n\n## | **Tab title**\n\nSample\n\n',
      '<!-- /tabs -->\n\n<custom-element>\n# Inside HTML\n</custom-element>\n\n# Outside the tabs\n'
    ]
    const scanner = new BufferedOutlineScanner({})
    scanner.addPages(pages.slice(0, 2), false)
    const final = scanner.addPages(pages.slice(2), true)
    expect(final.start).toBe(0)
    expect(final.items.map(heading => heading.content)).toEqual(
      getMarkdownOutline(pages.join('')).headings.map(heading => heading.content)
    )
  })
})

it('virtualizes flat rows and measures wrapped offsets through collapsed ranges', () => {
  const model = new OutlineRows()
  const roots = { lvl: 1, slug: 'root', githubSlug: 'root' }
  const child = { lvl: 3, slug: 'child', githubSlug: 'child' }
  model.append([roots, child])
  model.append([roots, child, { ...roots, slug: 'next' }])
  const rootKey = model.rows[0].key
  const visible = model.visible(key => key === rootKey)
  expect(visible.map(row => row.index)).toEqual([0, 2])
  expect(visible[1].key).not.toBe(rootKey)
  const heights = new OutlineHeights(100000, 34)
  heights.set(0, 50)
  heights.set(99999, 64)
  expect(heights.offset(100000)).toBe(3400046)
  expect(heights.indexAt(49)).toBe(0)
  expect(heights.indexAt(50)).toBe(1)
  expect(heights.indexAt(3400045)).toBe(99999)
})
