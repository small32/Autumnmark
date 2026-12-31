/// <reference lib="webworker" />

import type { IMarkdownToStateOptions } from '@muyajs/core/state/markdownToState'
import { parseMarkdownWithSourceOffsets } from '@muyajs/core/state/markdownToState'
import ExportMarkdown from '@muyajs/core/state/stateToMarkdown'
import type { TState } from '@muyajs/core/state/types'
import { buildRegexValue, createStringMatcher } from '@muyajs/core/utils/search'
import { DocumentSearchScanner } from '@shared/documentSearch'
import { applyMarkdownEdits, type MarkdownEdit } from '@shared/markdownEdits'
import { mapCanonicalOffset, textChanges } from '@shared/reversibleText'
import { completedMarkdownBlocks } from '@shared/markdownBlockCut'
import { LARGE_FILE_REPLACE_BLOCK_MAX_UNITS } from '@shared/largeFile'

export type BufferedReplaceRequest =
  | { type: 'page'; text: string }
  | {
    type: 'begin'; query: string; replacement: string; caseSensitive: boolean; wholeWord: boolean; regexp: boolean; crlf: boolean
    sourceMode?: boolean
    options: IMarkdownToStateOptions
  }
  | { type: 'prepare' }

export type BufferedReplaceResponse =
  | { accepted: true }
  | { edits: MarkdownEdit[]; completed: number; parseMs: number }
  | { error: string }

type Replacement = Extract<BufferedReplaceRequest, { type: 'begin' }>
type MatchScan = { query: Replacement; match: ReturnType<typeof createStringMatcher> }
type Scan = MatchScan | { query: Replacement; scanner: DocumentSearchScanner }
let scan: Scan | undefined
let pending = ''
let consumed = 0
const output: MarkdownEdit[] = []
const worker = self as unknown as DedicatedWorkerGlobalScope

function prepare(markdown: string, { query, match }: MatchScan, final: boolean): { completed: number; parseMs: number } {
  const started = performance.now()
  const { state, offsets } = parseMarkdownWithSourceOffsets(markdown, {
    ...query.options,
    frontMatter: !consumed && query.options.frontMatter,
    preserveLeadingEmptyParagraphs: !consumed,
    preserveTrailingEmptyParagraphs: final
  })
  const parseMs = performance.now() - started
  const safe = final ? null : completedMarkdownBlocks(offsets, markdown.length)
  if (!final && !safe) return { completed: 0, parseMs }
  const limit = safe?.index ?? state.length
  function replacements(text: string): MarkdownEdit[] {
    const edits: MarkdownEdit[] = []
    let offset = 0
    for (;;) {
      const newline = query.regexp ? text.indexOf('\n', offset) : -1
      const line = text.slice(offset, newline === -1 ? text.length : newline)
      for (const result of match(line)) {
        edits.push({
          start: offset + result.index, end: offset + result.index + result.match.length,
          text: query.regexp ? buildRegexValue(result, query.replacement) : query.replacement
        })
      }
      if (newline === -1) return edits
      offset = newline + 1
    }
  }

  function emit(start: number, end: number, text: string) {
    const last = output.at(-1)
    if (end < start || last && start < last.end)
      throw new Error('The replacement overlaps a Markdown structural boundary')
    output.push({ start, end, text: query.crlf ? text.replaceAll('\n', '\r\n') : text })
  }

  function replaceNode(node: TState): TState {
    if ('children' in node) {
      const children = node.children.map(replaceNode)
      return children.some((child, index) => child !== node.children[index]) ? { ...node, children } as TState : node
    }
    const edits = replacements(node.text)
    return edits.length ? { ...node, text: applyMarkdownEdits(node.text, edits) } : node
  }
  for (let first = 0; first < limit;) {
    const start = offsets[first] ?? 0
    let last = first + 1
    while (last < limit && (offsets[last] === null || Number(offsets[last]) <= start)) last++
    const node = state[first]
    if (last === first + 1 && (node.name === 'paragraph' || node.name === 'atx-heading' || node.name === 'setext-heading') &&
      markdown.startsWith(node.text, start)) {
      for (const edit of replacements(node.text)) emit(consumed + start + edit.start, consumed + start + edit.end, edit.text)
      first = last
      continue
    }
    const before = state.slice(first, last)
    const after = before.map(replaceNode)
    if (after.some((node, index) => node !== before[index])) {
      const raw = markdown.slice(start, offsets[last] ?? markdown.length)
      const previous = new ExportMarkdown().generate(before)
      const modified = new ExportMarkdown().generate(after)
      const projection = textChanges(raw, previous)
      for (const edit of textChanges(previous, modified)) {
        const left = consumed + start + mapCanonicalOffset(projection, edit.start, false)
        const right = edit.start === edit.end ? left : consumed + start + mapCanonicalOffset(projection, edit.end, true)
        if (left < consumed + start) throw new Error('The replacement overlaps a Markdown structural boundary')
        emit(left, right, edit.text)
      }
    }
    first = last
  }
  return { completed: safe?.offset ?? markdown.length, parseMs }
}

worker.onmessage = ({ data }: MessageEvent<BufferedReplaceRequest>) => {
  try {
    if (data.type === 'begin') {
      // Parsing by block changes source anchors and splits literal matches across adjacent blocks.
      if (data.sourceMode || (!data.regexp && data.query.includes('\n'))) {
        scan = { query: data, scanner: new DocumentSearchScanner(data, { index: 0, start: 0, context: 0 }) }
      } else {
        scan = { query: data, match: createStringMatcher(data.query, {
          isCaseSensitive: data.caseSensitive, isWholeWord: data.wholeWord, isRegexp: data.regexp
        }) }
      }
      worker.postMessage({ accepted: true } satisfies BufferedReplaceResponse)
      return
    }
    if (!scan) throw new Error('Missing replacement settings')
    if ('scanner' in scan) {
      const { query, scanner } = scan
      const page = data.type === 'page' ? data.text : ''
      const edits: MarkdownEdit[] = []
      scanner.scan(page, data.type === 'prepare', undefined, (start, end, match) => {
        const text = query.regexp && match
          ? buildRegexValue({ match: match[0], subMatches: match.slice(1) }, query.replacement)
          : query.replacement
        edits.push({ start, end, text: query.crlf ? text.replaceAll('\n', '\r\n') : text })
      })
      worker.postMessage({ edits, completed: page.length, parseMs: 0 } satisfies BufferedReplaceResponse)
      return
    }
    if (data.type === 'page') {
      if (pending.length + data.text.length > LARGE_FILE_REPLACE_BLOCK_MAX_UNITS) {
        worker.postMessage({ error: 'block-too-large' } satisfies BufferedReplaceResponse)
        return
      }
      pending += data.text
    }
    const result = prepare(pending, scan, data.type === 'prepare')
    consumed += result.completed
    pending = pending.slice(result.completed)
    worker.postMessage({ edits: output.splice(0), ...result } satisfies BufferedReplaceResponse)
  } catch (error) {
    worker.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies BufferedReplaceResponse)
  }
}
