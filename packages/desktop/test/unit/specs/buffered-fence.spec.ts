import { describe, expect, it } from 'vitest'
import {
  FenceEndScanner, fenceBodyRange, fenceReplacementEdit, findOpeningFenceAtPrefix, formatFenceReplacement,
  parseFenceOpener, resolveFenceBoundsInWindow, unformatFenceBody
} from '@shared/bufferedFence'
import { MarkdownContextIndex } from '@shared/markdownContextIndex'
import { readBufferedTextRange } from '@shared/bufferedEdit'

function requireValue<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Expected non-null value')
  return value
}

describe('bufferedFence shared helpers', () => {
  it('protects whitespace after compact quote markers and counts separators in the caret', () => {
    const opener = requireValue(parseFenceOpener('>~~~python'))
    const scanner = new FenceEndScanner(opener, { page: 0, offset: 0 })
    const bounds = requireValue(scanner.feed(0, '>~~~python\n>old\n>~~~\n'))
    const text = '    x\n\ty\nz'
    const edit = fenceReplacementEdit(bounds, text, 'crlf')
    expect(edit.replacement).toBe('>     x\r\n> \ty\r\n>z\r\n')
    expect(unformatFenceBody(edit.replacement.slice(0, -2), opener)).toBe(text)
    expect(edit.target.offset).toBe('>~~~python\n>     x\n> \ty\n>z'.length)
  })

  it('widens split fences without replacing the original closing run, whitespace or tail', () => {
    const opener = requireValue(parseFenceOpener('>~~~md title'))
    const scanner = new FenceEndScanner(opener, { page: 0, offset: 2 })
    scanner.feed(0, 'x\n>~~', 2)
    scanner.feed(1, '~md title\n>old\n>')
    scanner.feed(2, '  ~~')
    const bounds = requireValue(scanner.feed(3, '~ \t\nTail'))
    const edit = fenceReplacementEdit(bounds, 'a\n~~~\nb\n  ~~~~~ \t', 'crlf')
    expect(edit.range).toEqual({ start: { page: 0, offset: 2 }, end: { page: 2, offset: 2 } })
    const inserted = '>~~~~~~md title\r\n>a\r\n>~~~\r\n>b\r\n>   ~~~~~ \t'
    expect(edit.replacement + '~~~ \t\r\nTail').toBe(inserted + '\r\n>  ~~~~~~ \t\r\nTail')
    expect(edit.target).toEqual({ page: 0, offset: 2 + inserted.replaceAll('\r', '').length })
  })

  it.each([
    ['~~~md\nold\n~~~\nTail', 'a\n~~~\nb', '~~~~md\na\n~~~\nb\n~~~~\nTail'],
    ['```md\nold', 'a\n```\nb', '````md\na\n```\nb'],
    ['~~~md', 'a', '~~~md\na'],
    ['>~~~md\nTail', '~~~', '>~~~~md\n>~~~\nTail'],
    ['~~~md\nold\n~~~~~', '~~~', '~~~~md\n~~~\n~~~~~'],
    ['~~~md\nold\n~~~', '    ~~~\n~~~x\n```', '~~~md\n    ~~~\n~~~x\n```\n~~~']
  ])('preserves termination when replacing %s', (doc, text, expected) => {
    const opener = requireValue(parseFenceOpener(doc.split('\n')[0]))
    const scanner = new FenceEndScanner(opener, { page: 0, offset: 0 })
    scanner.feed(0, doc)
    const edit = fenceReplacementEdit(scanner.finish(), text, 'lf')
    expect(doc.slice(0, edit.range.start.offset) + edit.replacement + doc.slice(edit.range.end.offset)).toBe(expected)
  })

  it('parses backtick, tilde, indented, longer and blockquoted fence openers', () => {
    expect(parseFenceOpener('```sql')).toMatchObject({
      marker: '`', length: 3, indent: 0, quoteDepth: 0, quotePrefix: '', linePrefix: ''
    })
    expect(parseFenceOpener('   ~~~~sql title="a"')).toMatchObject({
      marker: '~', length: 4, indent: 3, quoteDepth: 0, quotePrefix: '', linePrefix: '   '
    })
    expect(parseFenceOpener('> >   ````sql')).toMatchObject({
      marker: '`', length: 4, indent: 2, quoteDepth: 2, quotePrefix: '> > ', linePrefix: '> >   '
    })
    expect(parseFenceOpener('```foo`bar')).toBeNull()
    expect(parseFenceOpener('~~~foo`bar')).not.toBeNull()
  })

  it('unformats and formats body lines while preserving quote prefixes, indentation and line endings', () => {
    const opener = requireValue(parseFenceOpener('>   ````sql'))
    const raw = '>   SELECT 1;\r\n>  SELECT 2;\r\n>     SELECT 3;'
    expect(unformatFenceBody(raw, opener)).toBe('SELECT 1;\nSELECT 2;\n  SELECT 3;')
    expect(formatFenceReplacement('SELECT 9;\nSELECT 10;', opener, 'crlf', true)).toBe('>   SELECT 9;\r\n>   SELECT 10;\r\n')
    expect(formatFenceReplacement('', opener, 'lf', true)).toBe('> \n')
    expect(formatFenceReplacement('', opener, 'lf', false)).toBe('')
    const plainOpener = requireValue(parseFenceOpener('~~~sql'))
    expect(formatFenceReplacement('', plainOpener, 'lf', true)).toBe('\n')
  })

  it('scans multi-page fences accurately including inner shorter fences, blank lines and page-boundary closers', async() => {
    const p0 = '# Before\n\n````sql\nSELECT 1;\n```\nnot closed\n'
    const p1 = 'SELECT 2;\n\n'
    const p2 = '````\n\n# After\n'
    const pages = [p0, p1, p2]
    const openerOffset = p0.indexOf('````sql')
    const opener = requireValue(parseFenceOpener('````sql'))
    const scanner = new FenceEndScanner(opener, { page: 0, offset: openerOffset })
    expect(scanner.feed(0, p0, openerOffset)).toBeUndefined()
    expect(scanner.feed(1, p1, 0)).toBeUndefined()
    const bounds = requireValue(scanner.feed(2, p2, 0))
    expect(bounds.closedByFence).toBe(true)
    expect(bounds.bodyStart).toEqual({ page: 0, offset: p0.indexOf('SELECT 1;') })
    expect(bounds.bodyEnd).toEqual({ page: 1, offset: p1.length - 1 })
    expect(bounds.replaceEnd).toEqual({ page: 2, offset: 0 })
    expect(bounds.blockEnd).toEqual({ page: 2, offset: 5 })

    const body = await readBufferedTextRange(fenceBodyRange(bounds), pages.length, i => pages[i], 1024 * 1024)
    expect(body).toBe('SELECT 1;\n```\nnot closed\nSELECT 2;\n')
  })

  it('handles blockquote termination, unclosed EOF fences and lines crossing page boundaries', async() => {
    const quoted = '> ```sql\n> SELECT 1;\nOutside quote\n'
    const qOpener = requireValue(parseFenceOpener('> ```sql'))
    const qBounds = requireValue(resolveFenceBoundsInWindow([{ index: 0, normalized: quoted }], qOpener, { page: 0, offset: 0 }, true))
    expect(qBounds.closedByFence).toBe(false)
    expect(qBounds.blockEnd).toEqual({ page: 0, offset: quoted.indexOf('Outside quote') })
    expect(unformatFenceBody(quoted.slice(qBounds.bodyStart.offset, qBounds.bodyEnd.offset), qOpener)).toBe('SELECT 1;')

    const unclosed = '```sql\nSELECT 1;\nSELECT 2;'
    const uOpener = requireValue(parseFenceOpener('```sql'))
    const uBounds = requireValue(resolveFenceBoundsInWindow([{ index: 0, normalized: unclosed }], uOpener, { page: 0, offset: 0 }, true))
    expect(uBounds.closedByFence).toBe(false)
    expect(uBounds.hadTrailingNewline).toBe(false)
    expect(unclosed.slice(uBounds.bodyStart.offset, uBounds.bodyEnd.offset)).toBe('SELECT 1;\nSELECT 2;')

    const split0 = '~~~sql\nSELECT 1;\n~~'
    const split1 = '~\n# Tail\n'
    const sOpener = requireValue(parseFenceOpener('~~~sql'))
    const sBounds = requireValue(resolveFenceBoundsInWindow([
      { index: 0, normalized: split0 },
      { index: 1, normalized: split1 }
    ], sOpener, { page: 0, offset: 0 }, true))
    expect(sBounds.closedByFence).toBe(true)
    expect(sBounds.replaceEnd).toEqual({ page: 0, offset: split0.lastIndexOf('~~') })
    expect(sBounds.blockEnd).toEqual({ page: 1, offset: 2 })
  })

  it('tracks openingFenceStart and openingFenceBodyStart in MarkdownContextIndex across pages', () => {
    const index = new MarkdownContextIndex(undefined, true)
    const p0 = '# Intro\n\n~~~sql\nSELECT 1;\n'
    const p1 = 'SELECT 2;\n'
    const p2 = 'SELECT 3;\n~~~\n\n# After\n'
    index.addPage(p0, false)
    index.addPage(p1, false)
    index.addPage(p2, true)

    const ctx1 = index.context(1, 2, [], 3)
    expect(ctx1.openingFence).toBe('~~~sql')
    expect(ctx1.openingFenceStart).toEqual({ page: 0, offset: p0.indexOf('~~~sql') })
    expect(ctx1.openingFenceBodyStart).toEqual({ page: 0, offset: p0.indexOf('SELECT 1;') })

    const found = findOpeningFenceAtPrefix(
      [{ index: 1, normalized: p1 }, { index: 2, normalized: p2 }],
      p1.length,
      {
        opening: requireValue(ctx1.openingFence),
        start: requireValue(ctx1.openingFenceStart),
        bodyStart: requireValue(ctx1.openingFenceBodyStart)
      }
    )
    expect(found?.blockStart).toEqual(ctx1.openingFenceStart)
    expect(found?.bodyStart).toEqual(ctx1.openingFenceBodyStart)
  })

  it.each(['', '~', 'x'])('keeps the context index consistent after an oversized closer ending with %s', suffix => {
    const index = new MarkdownContextIndex()
    index.addPage('> ~~~sql\n> code\n> ' + '~'.repeat(65536))
    index.addPage(' '.repeat(65536))
    index.addPage(suffix + '\n')
    index.addPage('> after\n', true)
    expect(index.context(3, 3, []).openingFence).toBe(suffix ? '> ~~~sql' : null)
  })

  it('defers to async resolution when a resumed cross-page window closes on line 0', () => {
    const opener = requireValue(parseFenceOpener('```sql'))
    const result = resolveFenceBoundsInWindow(
      [{ index: 1, normalized: '```\n# After\n' }],
      opener,
      { page: 0, offset: 0 },
      true,
      { page: 0, offset: 7 }
    )
    expect(result).toBeNull()
  })

  it('streams arbitrarily long closing fences, trailing whitespace, page splits and non-blank suffixes', () => {
    const longSpaceCloser = `~~~${' '.repeat(4110)}`
    const doc = `# Before\n\n~~~sql\nSELECT 1;\nSELECT 2;\n${longSpaceCloser}\n\n# After\n`
    const opener = requireValue(parseFenceOpener('~~~sql'))
    const openerOffset = doc.indexOf('~~~sql')
    const bounds = requireValue(resolveFenceBoundsInWindow(
      [{ index: 0, normalized: doc }],
      opener,
      { page: 0, offset: openerOffset },
      true
    ))
    expect(bounds.closedByFence).toBe(true)
    expect(doc.slice(bounds.bodyStart.offset, bounds.bodyEnd.offset)).toBe('SELECT 1;\nSELECT 2;')
    expect(doc.slice(bounds.blockEnd.offset)).toBe('\n# After\n')

    const p0 = `~~~~sql\nSELECT 1;\n${'~'.repeat(3000)}`
    const p1 = `${'~'.repeat(2500)}${' '.repeat(3000)}`
    const p2 = `${' '.repeat(2500)}\t\n# Tail\n`
    const longOpener = requireValue(parseFenceOpener('~~~~sql'))
    const splitBounds = requireValue(resolveFenceBoundsInWindow([
      { index: 0, normalized: p0 },
      { index: 1, normalized: p1 },
      { index: 2, normalized: p2 }
    ], longOpener, { page: 0, offset: 0 }, true))
    expect(splitBounds.closedByFence).toBe(true)
    expect(splitBounds.bodyEnd).toEqual({ page: 0, offset: p0.indexOf('SELECT 1;') + 'SELECT 1;'.length })
    expect(splitBounds.replaceEnd).toEqual({ page: 0, offset: p0.indexOf('~', 8) })
    expect(splitBounds.blockEnd).toEqual({ page: 2, offset: p2.indexOf('# Tail') })

    const fakeCloser = `~~~${' '.repeat(5000)}x`
    const nonCloserDoc = `~~~sql\nSELECT 1;\n${fakeCloser}\nSELECT 2;\n~~~\n# End\n`
    const nonCloserBounds = requireValue(resolveFenceBoundsInWindow(
      [{ index: 0, normalized: nonCloserDoc }],
      opener,
      { page: 0, offset: 0 },
      true
    ))
    expect(nonCloserBounds.closedByFence).toBe(true)
    expect(nonCloserDoc.slice(nonCloserBounds.bodyStart.offset, nonCloserBounds.bodyEnd.offset))
      .toBe(`SELECT 1;\n${fakeCloser}\nSELECT 2;`)

    const qOpener = requireValue(parseFenceOpener('> >   ~~~~sql'))
    const qDoc = `> >   ~~~~sql\n> >   SELECT 1;\n> >   ~~~~${' '.repeat(4500)}\n> > After\n`
    const qBounds = requireValue(resolveFenceBoundsInWindow(
      [{ index: 0, normalized: qDoc }],
      qOpener,
      { page: 0, offset: 0 },
      true
    ))
    expect(qBounds.closedByFence).toBe(true)
    expect(unformatFenceBody(qDoc.slice(qBounds.bodyStart.offset, qBounds.bodyEnd.offset), qOpener)).toBe('SELECT 1;')
    expect(qDoc.slice(qBounds.blockEnd.offset)).toBe('> > After\n')
  })
})
