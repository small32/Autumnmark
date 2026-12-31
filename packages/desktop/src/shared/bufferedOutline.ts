import isEqual from 'lodash/isEqual'
import type { BufferedTextPosition } from './largeFile'
import type { ILexOption } from '@muyajs/core/utils/marked/types'
import type { ITocItem } from '@muyajs/core/state/getTOC'
import { headingLabel } from '@muyajs/core/state/getTOC'
import { getReferenceDefinition } from '@muyajs/core/inline/referenceDefinitions'
import { contentTabHeading, contentTabsMarker, findContentTabGroups, type IContentTabBlock } from '@muyajs/core/utils/contentTabs'
import { MARKDOWN_CONTEXT_CHECKPOINT_PAGES, MarkdownContextIndex, splitQuotePrefix } from './markdownContextIndex'

export interface BufferedOutlineHeading extends ITocItem {
  position: BufferedTextPosition
}

export type BufferedOutlineTitle = Pick<BufferedOutlineHeading, 'content' | 'contentHtml' | 'position'>

export interface BufferedOutlineChange {
  start: number
  previousEnd: number
  count: number
  labelsUnchanged: boolean
}

export interface BufferedOutlineStatus {
  fileId: string
  items: BufferedOutlineHeading[]
  /** Inherit the indexed row's identity until the background scan resolves document-wide anchors. */
  liveTitles?: ReadonlyMap<string, BufferedOutlineTitle>
  scannedPages: number
  pageCount: number
  projection?: number
  change?: BufferedOutlineChange & { previousProjection: number }
  /** Edits are being indexed while the published items remain available to the sidebar. */
  updating?: boolean
  failed?: boolean
}

type HeadingSource = {
  position: BufferedTextPosition; text: string; level: number; atx: boolean
  label?: ReturnType<typeof headingLabel>; item?: BufferedOutlineHeading
}
type Paragraph = { position: BufferedTextPosition; text: string }
type OutlineCheckpoint = { start: number; tabBlocks: number; inContainer: boolean; paragraph?: Paragraph }
type TabBlock = IContentTabBlock & { headingIndex?: number }
type OutlineSuffix = {
  firstPage: number
  pageCount: number
  sources: HeadingSource[]
  checkpoints: OutlineCheckpoint[]
  tabBlocks: TabBlock[]
  end: OutlineCheckpoint
  complete: boolean
}

const atxHeading = /^ {0,3}(#{1,6})(?:[ \t]|$)/
const setextUnderline = /^ {0,3}(=+|-+)[ \t]*$/
const thematicBreak = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/
const listPrefix = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]+|$)/
const paragraphLimit = 64 * 1024

class OutlineAnchors {
  private readonly _used = new Set<string>()
  private readonly _nextSuffix = new Map<string, number>()
  private readonly _history: Array<{ base: string; anchor: string; previous?: number }> = []

  add(base: string): string {
    let anchor = base
    const previous = this._nextSuffix.get(base)
    if (this._used.has(anchor)) {
      let suffix = previous ?? 1
      do {
        anchor = `${base}-${suffix++}`
      } while (this._used.has(anchor))
      this._nextSuffix.set(base, suffix)
    }
    this._used.add(anchor)
    this._history.push({ base, anchor, previous })
    return anchor
  }

  truncate(length: number): void {
    while (this._history.length > length) {
      const entry = this._history.pop()
      if (!entry) break
      this._used.delete(entry.anchor)
      if (entry.previous === undefined) this._nextSuffix.delete(entry.base)
      else this._nextSuffix.set(entry.base, entry.previous)
    }
  }
}

/** Page coordinates address the edited, LF-normalized input. */
export class BufferedOutlineScanner {
  private readonly _context: MarkdownContextIndex
  private readonly _sources: HeadingSource[] = []
  private readonly _anchors = new OutlineAnchors()
  private readonly _checkpoints: OutlineCheckpoint[] = []
  private readonly _tabBlocks: TabBlock[] = []
  private _inContainer = false
  private _paragraph: Paragraph | undefined
  private _suffix: OutlineSuffix | undefined
  private _complete = false

  constructor(private readonly _options: ILexOption) {
    this._context = new MarkdownContextIndex((line, position, kind) => {
      if (kind === 'root') this._line(line, position)
      else {
        this._paragraph = undefined
        const text = kind === 'container' ? splitQuotePrefix(line).text.replace(listPrefix, '') : ''
        this._inContainer = !!text.trim() && !atxHeading.test(text) && !thematicBreak.test(text)
        const marker = contentTabsMarker(line)
        if (marker) this._tabBlocks.push({ marker })
      }
    }, _options.frontMatter !== false, _options.texMathDollars !== false)
  }

  rewind(page: number, changedThrough?: number): { page: number; start: number } {
    const indexed = this._context.pagesIndexed
    this._context.invalidateFrom(page, changedThrough)
    const retained = this._context.retainedPageCount
    if (page >= indexed) {
      if (retained === undefined) this._suffix = undefined
      return { page: indexed, start: this._sources.length }
    }
    const resume = this._context.pagesIndexed
    const index = resume / MARKDOWN_CONTEXT_CHECKPOINT_PAGES
    const { start, paragraph, inContainer, tabBlocks } = this._checkpoints[index]
    const end = this._checkpoint()
    const checkpoints = this._checkpoints.splice(index)
    const sources = this._sources.splice(start)
    const tabs = this._tabBlocks.splice(tabBlocks)
    if (retained === undefined) this._suffix = undefined
    else if (this._suffix?.firstPage !== resume || this._suffix?.pageCount !== retained) {
      this._suffix = { firstPage: resume, pageCount: indexed, sources, checkpoints, tabBlocks: tabs, end, complete: this._complete }
    }
    this._complete = false
    this._anchors.truncate(start)
    this._paragraph = paragraph && { ...paragraph }
    this._inContainer = inContainer
    return { page: resume, start }
  }

  addPages(pages: string[], final: boolean): { start: number; items: BufferedOutlineHeading[]; scannedPages: number } {
    const start = this._sources.length
    const firstPage = this._context.pagesIndexed
    for (let index = 0; index < pages.length;) {
      if (this._context.pagesIndexed % MARKDOWN_CONTEXT_CHECKPOINT_PAGES === 0) {
        this._checkpoints.push(this._checkpoint())
      }
      this._context.addPage(pages[index], final && index === pages.length - 1)
      const suffix = this._suffix
      const next = this._context.pagesIndexed
      const point = suffix?.checkpoints[(next - suffix.firstPage) / MARKDOWN_CONTEXT_CHECKPOINT_PAGES]
      if (suffix && point && point.inContainer === this._inContainer && isEqual(point.paragraph, this._paragraph) &&
        this._context.canReuseSuffix()) {
        this._reuseSuffix(suffix, point, next)
      } else if (suffix && next >= suffix.pageCount) {
        this._suffix = undefined
      }
      index = this._context.pagesIndexed - firstPage
    }

    this._complete ||= final
    const scannedPages = this._context.pagesIndexed
    const items = this._project(start, new Map(), this._anchors)
    if (this._complete) {
      const panels = new Map<number, string>()
      for (const group of findContentTabGroups(this._tabBlocks)) {
        for (const index of group.headings) {
          const panel = this._tabBlocks[index]
          if (panel.headingIndex !== undefined && panel.heading) panels.set(panel.headingIndex, panel.heading.source)
        }
      }
      if (!panels.size && !this._sources.some(heading => heading.text.includes('['))) return { start, items, scannedPages }
      const labels = new Map<string, { href: string; title: string }>()
      for (const text of this._context.referenceLines()) {
        const { label, info } = getReferenceDefinition({ text })
        if (label && info) labels.set(label, info)
      }
      return { start: 0, items: this._project(0, labels, new OutlineAnchors(), panels), scannedPages }
    }
    return { start, items, scannedPages }
  }

  private _checkpoint(): OutlineCheckpoint {
    return {
      start: this._sources.length, tabBlocks: this._tabBlocks.length,
      inContainer: this._inContainer, paragraph: this._paragraph && { ...this._paragraph }
    }
  }

  private _reuseSuffix(suffix: OutlineSuffix, point: OutlineCheckpoint, page: number): void {
    const since = suffix.checkpoints[0]
    const headingShift = this._sources.length - point.start
    const tabShift = this._tabBlocks.length - point.tabBlocks
    for (let i = point.start - since.start; i < suffix.sources.length; i++) this._sources.push(suffix.sources[i])
    for (let i = point.tabBlocks - since.tabBlocks; i < suffix.tabBlocks.length; i++) {
      const tab = suffix.tabBlocks[i]
      this._tabBlocks.push(tab.headingIndex === undefined || !headingShift ? tab : { ...tab, headingIndex: tab.headingIndex + headingShift })
    }
    for (let i = (page - suffix.firstPage) / MARKDOWN_CONTEXT_CHECKPOINT_PAGES; i < suffix.checkpoints.length; i++) {
      const saved = suffix.checkpoints[i]
      this._checkpoints.push({ ...saved, start: saved.start + headingShift, tabBlocks: saved.tabBlocks + tabShift })
    }
    this._paragraph = suffix.end.paragraph
    this._inContainer = suffix.end.inContainer
    this._complete = suffix.complete
    this._context.reuseSuffix()
    this._suffix = undefined
  }

  private _project(
    start: number, labels: Map<string, { href: string; title: string }>, anchors: OutlineAnchors,
    panels?: ReadonlyMap<number, string>
  ): BufferedOutlineHeading[] {
    return this._sources.slice(start).map((source, index) => {
      const panel = panels?.get(start + index)
      const { position, text, level, atx } = source
      const canCache = panel === undefined && (!labels.size || !text.includes('['))
      const label = (canCache ? source.label : undefined) ?? headingLabel(panel ?? text, {
        profile: atx ? 'atx-heading' : 'setext-heading', labels, options: this._options
      }, new Set())
      if (canCache) source.label = label
      const anchor = anchors.add(label.anchor)
      if (canCache && source.item?.anchor === anchor) return source.item
      const item = { ...label, anchor, slug: `buffered-${anchor}`, lvl: level, position }
      if (canCache) source.item = item
      return item
    })
  }

  private _line(line: string, position: BufferedTextPosition): void {
    const atx = atxHeading.exec(line)
    const paragraph = this._paragraph
    const underline = paragraph && setextUnderline.exec(line)
    if (atx) {
      this._inContainer = false
      const heading = contentTabHeading(line)
      if (heading) this._tabBlocks.push({ heading, headingIndex: this._sources.length })
      this._sources.push({ position, text: line, level: atx[1].length, atx: true })
      this._paragraph = undefined
    } else if (paragraph && underline) {
      this._sources.push({
        position: paragraph.position, text: paragraph.text, level: underline[1][0] === '=' ? 1 : 2, atx: false
      })
      this._paragraph = undefined
    } else if (thematicBreak.test(line)) {
      this._inContainer = false
      this._paragraph = undefined
    } else if (paragraph) {
      if (paragraph.text.length < paragraphLimit) paragraph.text += '\n' + line
    } else if (!this._inContainer && !/^(?: {4}| {0,3}\t)/.test(line)) {
      this._paragraph = { position, text: line }
    }
  }
}
