/// <reference lib="webworker" />

import type { ILexOption } from '@muyajs/core/utils/marked/types'
import { BufferedOutlineScanner, type BufferedOutlineChange, type BufferedOutlineHeading } from '@shared/bufferedOutline'
import { applyMarkdownEdits, type MarkdownEdit } from '@shared/markdownEdits'

export type BufferedOutlinePage = { text: string; edit?: MarkdownEdit }

export type BufferedOutlineRequest =
  | { type: 'rewind'; page: number; pageCount: number; changedThrough?: number; projection?: number; options: ILexOption }
  | { type: 'scan'; pages: BufferedOutlinePage[]; final: boolean }

export type BufferedOutlineUpdate = {
  start: number
  items: BufferedOutlineHeading[]
  scannedPages: number
  projection?: number
  change?: BufferedOutlineChange
  replacesProjection?: boolean
}

export type BufferedOutlineResponse =
  | { type: 'rewind'; page: number; start: number }
  | ({ type: 'scan' } & BufferedOutlineUpdate)
  | { type: 'error' }

type Projection = { id: number; items: BufferedOutlineHeading[] }

const worker = self as unknown as DedicatedWorkerGlobalScope
let scanner: BufferedOutlineScanner | undefined
let pageCount = 0
let items: BufferedOutlineHeading[] = []
let baseline: Projection | undefined
let latest: Projection | undefined

function sameLabel(a: BufferedOutlineHeading, b: BufferedOutlineHeading): boolean {
  return a === b || (a.slug === b.slug && a.githubSlug === b.githubSlug && a.lvl === b.lvl &&
    a.content === b.content && a.contentHtml === b.contentHtml)
}

function sameHeading(a: BufferedOutlineHeading, b: BufferedOutlineHeading): boolean {
  return a === b || (a.position.page === b.position.page && a.position.offset === b.position.offset && sameLabel(a, b))
}

function outlineChange(previous: BufferedOutlineHeading[], current: BufferedOutlineHeading[]): BufferedOutlineChange {
  let start = 0
  let previousEnd = previous.length
  let end = current.length
  while (start < Math.min(previousEnd, end) && sameHeading(previous[start], current[start])) start++
  while (start < Math.min(previousEnd, end) && sameHeading(previous[previousEnd - 1], current[end - 1])) {
    previousEnd--
    end--
  }
  let labelsUnchanged = previousEnd === end
  for (let index = start; labelsUnchanged && index < end; index++) labelsUnchanged = sameLabel(previous[index], current[index])
  return { start, previousEnd, count: end - start, labelsUnchanged }
}

worker.onmessage = ({ data }: MessageEvent<BufferedOutlineRequest & { id: number }>) => {
  let response: BufferedOutlineResponse
  try {
    if (data.type === 'rewind') {
      scanner ??= new BufferedOutlineScanner(data.options)
      const resume = scanner.rewind(data.page, data.changedThrough)
      pageCount = data.pageCount
      items = items.slice(0, resume.start)
      // An aborted scan may have finished on the worker before the renderer accepted it.
      baseline = [baseline, latest].find(projection => projection && projection.id === data.projection)
      response = { type: 'rewind', ...resume }
    } else if (scanner) {
      const pages = data.pages.map(({ text, edit }) => (edit ? applyMarkdownEdits(text, [edit]) : text).replace(/\r\n?/g, '\n'))
      const batch = scanner.addPages(pages, data.final)
      items.length = batch.start
      for (const item of batch.items) items.push(item)
      if (batch.scannedPages === pageCount) {
        latest = { id: data.id, items }
        const change = baseline ? outlineChange(baseline.items, items) : undefined
        // The renderer already has the preceding batches after a long rescan.
        const patch = change && change.count <= batch.items.length ? {
          start: change.start, items: items.slice(change.start, change.start + change.count), replacesProjection: true
        } : undefined
        response = { type: 'scan', ...batch, ...patch, change, projection: data.id }
      } else response = { type: 'scan', ...batch }
    } else response = { type: 'error' }
  } catch {
    response = { type: 'error' }
  }
  worker.postMessage({ id: data.id, ...response })
}
