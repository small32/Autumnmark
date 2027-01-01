import { expect, it } from 'vitest'
import { prepareBufferedEdit, sourceEditsByPage } from '@shared/bufferedEdit'
import { BufferedOutlineScanner } from '@shared/bufferedOutline'
import { MarkdownContextIndex, MARKDOWN_CONTEXT_CHECKPOINT_PAGES } from '@shared/markdownContextIndex'
import { applyMarkdownEdits } from '@shared/markdownEdits'
import { compactPdfComments } from '@shared/pdfCommentCompaction'
import { applyRenderedRangeEdits } from '@/components/editorWithTabs/largeFileText'
import { parseMarkdownWithSourceOffsets } from '@muyajs/core/state/markdownToState'

it.each(['missing', 'needle'])('reads sparse replacement pages once for %s', async query => {
  const texts = ['prefix', '\u{20000}\r\nnee', 'dle\r\n', 'no hit', '\r\nneedle\n'.repeat(2000), 'tail']
  const reads: number[] = []
  const result = await prepareBufferedEdit({ kind: 'replace', query, replacement: '好', caseSensitive: true, wholeWord: false },
    texts.length, index => {
      reads.push(index)
      const text = texts[index]
      return { index, text, count: texts.length, startByte: 0, endByte: text.length, sizeBytes: text.length, version: 'test' }
    }, new Map(), [], value => value.length, new AbortController().signal)
  expect(reads).toEqual(texts.map((_, i) => i))
  if (result.status !== 'ready') throw new Error('Replacement failed')
  const updated = [...texts]
  for (const { basis, edit } of result.changes) {
    if (edit) updated[basis.index] = applyMarkdownEdits(texts[basis.index], [edit])
  }
  expect(updated.join('')).toBe(texts.join('').replaceAll(query, '好'))
  expect(result.count).toBe(query === 'needle' ? 2001 : 0)
})

it('streams all unmodified archive pages before and after sorted edits', async() => {
  const texts = ['head\n', 'a\r\nb\r\nc\rd', '', 'tail']
  async function* changes() {
    yield { start: 6, end: 7, text: '-' }
    yield { start: 7, end: 8, text: 'B' }
    yield { start: 11, end: 11, text: '!' }
  }
  const output = []
  for await (const { page, changes: edits } of sourceEditsByPage(texts.length, i => ({ text: texts[i] }), changes())) {
    output.push(applyMarkdownEdits(page.text, edits))
  }
  expect(output).toEqual(['head\n', 'a-B\r\nc\r!d', '', 'tail'])
})

it.each(['name | value', '中文 | 文字', '123 | 45', '1. list', '10. list', '   > quote', '    indented', '# heading', '<hr>', '---', '~~~'])(
  'uses Muya table boundaries for a page starting with %s', line => {
    const header = 'a\\|b | c\n---|:--:\n'
    const table = parseMarkdownWithSourceOffsets(header + line + '\n', {}).state[0]
    if (table.name !== 'table') throw new Error('Invalid table fixture')
    const index = new MarkdownContextIndex()
    index.addPage(header)
    index.addPage(line + '\n')
    expect(index.context(1, 1, []).openingTable).toBe(table.children.length > 1 ? header : null)
  }
)

it.each([0, 2, 3, 6])('writes into an emptied slice at normalized offset %i', offset => {
  const source = 'abcdef'
  const text = source.slice(0, offset) + 'X' + source.slice(offset)
  const pages = [text.slice(0, 3), text.slice(3)]
  const cleared = applyRenderedRangeEdits(pages, 'X', '', false, { startOffset: offset, endOffset: offset + 1 })
  expect(cleared.pages.join('')).toBe(source)
  const result = applyRenderedRangeEdits(cleared.pages, '', 'new', false, { startOffset: offset, endOffset: cleared.endOffset })
  expect(result.pages.join('')).toBe(text.replace('X', 'new'))
  expect(result.endOffset).toBe(offset + 3)
})

it.each(['# Heading', '***'])('keeps the first definition directly after %s', line => {
  const index = new MarkdownContextIndex()
  index.addPage(line + '\n[ref]: /first\n')
  index.addPage('\n[ref]: /second\n', true)
  expect(index.referenceLines()).toEqual(['[ref]: /first'])
})

it('replaces a normalized newline across a lone CR and retains surrounding CRLF', async() => {
  const text = 'a\r\nb\rc\r\nd'
  const result = await prepareBufferedEdit({ kind: 'replace', query: 'b\nc', replacement: 'ok', caseSensitive: true, wholeWord: false },
    1, index => ({ index, text, count: 1, startByte: 0, endByte: text.length, sizeBytes: text.length, version: 'test' }),
    new Map(), [], value => value.length, new AbortController().signal)
  expect(result).toMatchObject({ status: 'ready', count: 1 })
  if (result.status !== 'ready' || !result.changes[0].edit) throw new Error('Missing edit')
  expect(applyMarkdownEdits(text, [result.changes[0].edit])).toBe('a\r\nok\r\nd')
})

it('recognizes a dedented fence after a list', () => {
  const index = new MarkdownContextIndex()
  index.addPage('- item\n\n ```js\n')
  index.addPage('code\n ```\n')
  index.addPage('# after\n', true)
  expect(index.context(1, 1, []).openingFence).toBe(' ```js')
  expect(index.context(2, 2, []).openingFence).toBeNull()
})

it('resumes inside dollar math and ignores headings and references until its close', () => {
  const pages = Array<string>(MARKDOWN_CONTEXT_CHECKPOINT_PAGES).fill('\n')
  pages[0] = '$$\n'
  const tail = '# hidden\n\n[x]: /hidden\n```\n$$\n# visible\n'
  const scanner = new BufferedOutlineScanner({})
  scanner.addPages([...pages, tail], true)
  scanner.rewind(pages.length)
  expect(scanner.addPages([tail], true).items.map(item => item.content)).toEqual(['visible'])
  const index = new MarkdownContextIndex()
  index.addPage('$$\n')
  index.addPage(tail, true)
  expect(index.referenceLines()).toEqual([])
  const disabled = new BufferedOutlineScanner({ texMathDollars: false })
  expect(disabled.addPages(['$$\n# visible\n$$\n'], true).items.map(item => item.content)).toEqual(['visible'])
})

it('detects a comment terminator split across pages on an oversized line', () => {
  const scanner = new BufferedOutlineScanner({})
  const pages = ['<!--\n', 'x'.repeat(65536), 'x--', '>\n# visible\n']
  expect(scanner.addPages(pages, true).items.map(item => item.content)).toEqual(['visible'])
})

it('discards a pending Setext candidate when a table is confirmed', () => {
  const scanner = new BufferedOutlineScanner({})
  expect(scanner.addPages(['| a | b |\n', '|---|---|\n| c | d |\n---\n# real\n'], true).items.map(item => item.content)).toEqual(['real'])
})

it('retains content tab markers when compacting PDF comments', () => {
  const tabs = '<!-- tabs -->\n## | One\nBody\n<!-- /tabs -->\n'
  expect(compactPdfComments('<!-- note -->\n' + tabs)).toBe('<!-- -->\n' + tabs)
})
