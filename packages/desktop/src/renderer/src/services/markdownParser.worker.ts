/// <reference lib="webworker" />

import { MarkdownToState, parseMarkdownWithSourceOffsets, type IMarkdownToStateOptions } from '@muyajs/core/state/markdownToState'
import { getMarkdownOutline } from '@muyajs/core/state/markdownOutline'
import type { TState } from '@muyajs/core/state/types'

export interface MarkdownParseRequest {
  id: number
  markdown: string
  options: IMarkdownToStateOptions
  projection?: 'preview' | 'outline'
}

export interface MarkdownParseReply {
  id: number
  state?: TState[] | null
  offsets?: Array<number | null>
  outline?: ReturnType<typeof getMarkdownOutline>
}

const worker = self as unknown as DedicatedWorkerGlobalScope

worker.onmessage = ({ data }: MessageEvent<MarkdownParseRequest>) => {
  const { id, markdown, options, projection } = data
  try {
    const result = projection === 'preview' ? parseMarkdownWithSourceOffsets(markdown, options)
      : projection === 'outline' ? { outline: getMarkdownOutline(markdown, options) }
        : { state: new MarkdownToState(options).generate(markdown) }
    worker.postMessage({ id, ...result } satisfies MarkdownParseReply)
  } catch {
    worker.postMessage({ id, state: null } satisfies MarkdownParseReply)
  }
}
