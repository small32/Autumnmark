import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { RecoveryStatus, type RecoveryRecord } from '@shared/types/applicationState'
import type { AtomicJsonCodec } from './atomicJsonFile'

const markdownKey = ',"_streamedMarkdown":true,"markdown":"'
const chunkSize = 64 * 1024

export interface RecoveryMarkdownSink {
  append(text: string): Promise<void>
  finish(): Promise<unknown>
  abort(): Promise<void>
}

async function* encode(record: RecoveryRecord | null): AsyncGenerator<Uint8Array> {
  if (record?.status !== RecoveryStatus.DIRTY) {
    yield Buffer.from(JSON.stringify(record))
    return
  }
  const { markdown, ...metadata } = record
  yield Buffer.from(JSON.stringify(metadata).slice(0, -1) + markdownKey)
  for (let offset = 0; offset < markdown.length; offset += chunkSize)
    yield Buffer.from(JSON.stringify(markdown.slice(offset, offset + chunkSize)).slice(1, -1))
  yield Buffer.from('"}')
}

/** The old record format remains readable. New records put the Markdown string last. */
export async function decodeRecoveryJson(
  pathname: string,
  start?: (metadata: Record<string, unknown>) => Promise<RecoveryMarkdownSink | undefined>
): Promise<unknown> {
  let header = ''
  let metadata: Record<string, unknown> | undefined
  let escapeTail = ''
  let closed = false
  let suffix = ''
  const parts: string[] = []
  let sink: RecoveryMarkdownSink | undefined
  try {
    for await (const chunk of createReadStream(pathname, {
      encoding: 'utf8',
      highWaterMark: chunkSize
    })) {
      let body = String(chunk)
      if (!metadata) {
        header += body
        const separator = header.indexOf(markdownKey)
        if (separator < 0) {
          if (header.length > chunkSize) break
          continue
        }
        metadata = JSON.parse(header.slice(0, separator) + '}') as Record<string, unknown>
        sink = await start?.(metadata)
        body = header.slice(separator + markdownKey.length)
        header = ''
      }
      if (closed) {
        suffix += body
        if (suffix.length > chunkSize) throw new SyntaxError('Invalid suffix in recovery record')
        continue
      }

      const text = escapeTail + body
      let offset = 0
      while (offset < text.length) {
        if (text[offset] === '"') {
          closed = true
          suffix = text.slice(offset + 1)
          break
        }
        if (text[offset] === '\\') {
          if (offset + 1 === text.length) break
          const size = text[offset + 1] === 'u' ? 6 : 2
          if (offset + size > text.length) break
          offset += size
        } else offset++
      }
      if (offset) {
        const content = JSON.parse('"' + text.slice(0, offset) + '"') as string
        if (sink) await sink.append(content)
        else parts.push(content)
      }
      escapeTail = closed ? '' : text.slice(offset)
    }
    if (!metadata) return JSON.parse(await readFile(pathname, 'utf8'))
    if (!closed || !/^\s*}\s*$/.test(suffix))
      throw new SyntaxError('Incomplete Markdown in recovery record')
    return sink ? await sink.finish() : { ...metadata, markdown: parts.join('') }
  } catch (error) {
    await sink?.abort()
    throw error
  }
}

export const recoveryJsonCodec: AtomicJsonCodec<RecoveryRecord | null> = {
  read: decodeRecoveryJson,
  write: encode
}
