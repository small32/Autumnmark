/// <reference lib="webworker" />

import {
  DocumentSearchScanner, SearchLineTooLong, type DocumentSearchRequest, type DocumentSearchResponse
} from '@shared/documentSearch'

const worker = self as unknown as DedicatedWorkerGlobalScope
let scanner: DocumentSearchScanner

worker.onmessage = ({ data }: MessageEvent<DocumentSearchRequest>) => {
  try {
    const setup = data.setup
    if (setup) scanner = new DocumentSearchScanner(setup.options, setup.checkpoint, setup.target)
    worker.postMessage(scanner.scan(data.text, data.final, data.origin) satisfies DocumentSearchResponse)
  } catch (error) {
    worker.postMessage({ error: error instanceof SearchLineTooLong ? 'lineTooLong' : 'failed' } satisfies DocumentSearchResponse)
  }
}
