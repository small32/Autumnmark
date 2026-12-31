// @vitest-environment node
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PICLIST_URL,
  effectivePiclistUrl,
  isValidPiclistUrl,
  normalizeUploadedImageUrl,
  redactPiclistUrl,
  resolvePiclistHeartbeatUrl,
  resolvePiclistUploadUrl
} from '@shared/piclist'
import type { UploaderSettings } from 'main_renderer/ipc/uploader'

type Handler = (event: unknown, req: unknown) => Promise<unknown>
const handlers = new Map<string, Handler>()
const netFetchSpy = vi.fn((input: string, init?: RequestInit) => fetch(input, init))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => handlers.set(channel, fn)
  },
  net: {
    fetch: netFetchSpy
  }
}))

const {
  checkPiclistServer,
  parsePiclistUploadResponse,
  registerUploaderHandlers,
  setPiclistSecretSource,
  uploadByPiclist
} = await import(
  'main_renderer/ipc/uploader'
)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

interface RecordedRequest {
  method: string
  url: string
  contentType: string
  body: Buffer
}

let server: ReturnType<typeof createServer>
let baseUrl: string
let requests: RecordedRequest[] = []
let requestHandler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void

// The handler only ever reads settings through this getter; the renderer
// request is free to carry spoofed preferences that must be ignored.
let settings: UploaderSettings

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

const invoke = <T = unknown>(channel: string, payload: unknown): Promise<T> => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`${channel} was not registered`)
  return handler(null, payload) as Promise<T>
}

// Preferences shaped like the renderer's but hostile: none of these values may
// reach the main-process upload path.
const spoofedPreferences = {
  currentUploader: 'picgo',
  cliScript: '/tmp/evil-uploader.sh',
  piclistUrl: 'http://spoofed.example.com',
  piclistPicbed: 'spoofed-picbed',
  piclistConfigName: 'spoofed-config',
  piclistServerKey: 'spoofed-renderer-key'
}

beforeAll(async() => {
  registerUploaderHandlers(async() => settings)
  server = createServer(async(req, res) => {
    const body = await readBody(req)
    requests.push({
      method: req.method || '',
      url: req.url || '',
      contentType: String(req.headers['content-type'] || ''),
      body
    })
    requestHandler(req, res, body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}`
})

afterAll(async() => {
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => resolve()))
})

beforeEach(() => {
  setPiclistSecretSource(null)
  netFetchSpy.mockClear()
  requests = []
  settings = { currentUploader: 'piclist', cliScript: '' }
  requestHandler = (req, res) => {
    const [pathname] = (req.url || '').split('?')
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && pathname === '/heartbeat') {
      res.end(JSON.stringify({ success: true, result: 'alive' }))
      return
    }
    if (req.method === 'POST' && pathname === '/upload') {
      res.end(JSON.stringify({ success: true, result: ['https://cdn.example.com/piclist.png'] }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ success: false }))
  }
})

describe('PicList URL helpers', () => {
  it('validates HTTP(S) URLs and rejects unsafe or malformed addresses', () => {
    expect(isValidPiclistUrl(DEFAULT_PICLIST_URL)).toBe(true)
    expect(isValidPiclistUrl('http://localhost:36677')).toBe(true)
    expect(isValidPiclistUrl('https://piclist.example.com/proxy/upload?picbed=s3')).toBe(true)

    expect(isValidPiclistUrl('')).toBe(false)
    expect(isValidPiclistUrl('   ')).toBe(false)
    expect(isValidPiclistUrl('127.0.0.1:36677')).toBe(false)
    expect(isValidPiclistUrl('ftp://127.0.0.1:36677/upload')).toBe(false)
    expect(isValidPiclistUrl('file:///etc/passwd')).toBe(false)
    expect(isValidPiclistUrl('http://user:pass@127.0.0.1:36677/upload')).toBe(false)
    expect(isValidPiclistUrl('http://127.0.0.1:36677/upload#frag')).toBe(false)
  })

  it('normalizes upload URLs and merges picbed, configName, and key parameters', () => {
    expect(resolvePiclistUploadUrl({ piclistUrl: 'http://127.0.0.1:36677' }))
      .toBe('http://127.0.0.1:36677/upload')
    expect(resolvePiclistUploadUrl({ piclistUrl: 'https://img.example.com/piclist/' }))
      .toBe('https://img.example.com/piclist/upload')
    expect(resolvePiclistUploadUrl({ piclistUrl: 'http://127.0.0.1:36677/heartbeat' }))
      .toBe('http://127.0.0.1:36677/upload')

    const merged = new URL(resolvePiclistUploadUrl({
      piclistUrl: 'http://127.0.0.1:36677/upload?picbed=old&extra=1',
      piclistPicbed: 'aws-s3',
      piclistConfigName: 'Docs',
      piclistServerKey: 'secret-token'
    }))
    expect(merged.pathname).toBe('/upload')
    expect(merged.searchParams.get('picbed')).toBe('aws-s3')
    expect(merged.searchParams.get('configName')).toBe('Docs')
    expect(merged.searchParams.get('key')).toBe('secret-token')
    expect(merged.searchParams.get('extra')).toBe('1')
  })

  it('derives sibling heartbeat URLs without forwarding query parameters or keys', () => {
    expect(resolvePiclistHeartbeatUrl('http://127.0.0.1:36677/upload?key=secret&picbed=s3'))
      .toBe('http://127.0.0.1:36677/heartbeat')
    expect(resolvePiclistHeartbeatUrl('https://img.example.com/piclist/upload'))
      .toBe('https://img.example.com/piclist/heartbeat')
    expect(resolvePiclistHeartbeatUrl('https://img.example.com/piclist/'))
      .toBe('https://img.example.com/piclist/heartbeat')
  })

  it('masks server keys in redacted URLs including malformed addresses', () => {
    expect(redactPiclistUrl('https://img.example.com/upload?picbed=s3&key=super-secret'))
      .toBe('https://img.example.com/upload?picbed=s3&key=***')
    expect(redactPiclistUrl('http://user:pass@img.example.com/upload?key=secret#frag'))
      .toBe('http://***@img.example.com/upload?key=***#frag')
    expect(redactPiclistUrl('ftp://img.example.com/upload?picbed=s3&key=leak'))
      .toBe('ftp://img.example.com/upload?picbed=s3&key=***')
  })

  it('normalizes effective PicList URLs and uploaded image URLs safely', () => {
    expect(effectivePiclistUrl('')).toBe(DEFAULT_PICLIST_URL)
    expect(effectivePiclistUrl('   ')).toBe(DEFAULT_PICLIST_URL)
    expect(effectivePiclistUrl(undefined)).toBe(DEFAULT_PICLIST_URL)
    expect(effectivePiclistUrl(' https://img.example.com/upload ')).toBe('https://img.example.com/upload')

    expect(normalizeUploadedImageUrl('https://cdn.example.com/my photo (1).png'))
      .toBe('https://cdn.example.com/my%20photo%20%281%29.png')
    expect(normalizeUploadedImageUrl("https://cdn.example.com/a'b.png"))
      .toBe('https://cdn.example.com/a%27b.png')
    expect(normalizeUploadedImageUrl('https://user:pass@cdn.example.com/a.png')).toBeNull()
    expect(normalizeUploadedImageUrl('https://cdn.example.com/a.png\nbad')).toBeNull()
    expect(normalizeUploadedImageUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('parsePiclistUploadResponse', () => {
  it('extracts and normalizes URLs from result arrays and fullResult fallbacks', () => {
    expect(parsePiclistUploadResponse({
      success: true,
      result: ['https://cdn.example.com/my shot (1).png']
    })).toEqual({ ok: true, url: 'https://cdn.example.com/my%20shot%20%281%29.png' })

    expect(parsePiclistUploadResponse({
      success: true,
      fullResult: [{ imgUrl: 'https://cdn.example.com/full.png' }]
    })).toEqual({ ok: true, url: 'https://cdn.example.com/full.png' })

    expect(parsePiclistUploadResponse({
      success: true,
      result: ['javascript:alert(1)']
    })).toEqual({ ok: false, message: '' })

    expect(parsePiclistUploadResponse({
      success: true,
      result: ['https://user:pass@cdn.example.com/a.png']
    })).toEqual({ ok: false, message: '' })
  })

  it('extracts server error messages from message or msg', () => {
    expect(parsePiclistUploadResponse({
      success: false,
      message: 'server key is uncorrect'
    })).toEqual({ ok: false, message: 'server key is uncorrect' })

    expect(parsePiclistUploadResponse({
      success: false,
      msg: 'Unauthorized access'
    })).toEqual({ ok: false, message: 'Unauthorized access' })
  })
})

describe('PicList IPC heartbeat and upload integration', () => {
  it('checks /heartbeat via GET without forwarding URL query keys', async() => {
    const result = await invoke<{ available: boolean; endpoint?: string }>(
      'mt::uploader::check-piclist',
      `${baseUrl}/upload?picbed=github&key=do-not-send`
    )
    expect(result).toEqual({
      available: true,
      endpoint: `${baseUrl}/heartbeat`
    })
    expect(requests).toHaveLength(1)
    expect(netFetchSpy).toHaveBeenCalledTimes(1)
    expect(requests[0].method).toBe('GET')
    expect(requests[0].url).toBe('/heartbeat')
  })

  it('reports unavailable for non-string heartbeat URLs and invalid URLs', async() => {
    expect(await invoke('mt::uploader::check-piclist', 42)).toMatchObject({ available: false })
    expect(await checkPiclistServer('not-a-url')).toMatchObject({ available: false })

    requestHandler = (_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true }))
    }
    expect(await checkPiclistServer(`${baseUrl}/upload`)).toMatchObject({ available: false })

    requestHandler = (_req, res) => {
      res.statusCode = 302
      res.setHeader('Location', `${baseUrl}/other`)
      res.end()
    }
    expect(await checkPiclistServer(`${baseUrl}/upload`)).toMatchObject({ available: false })
  })

  it('uploads buffer images as multipart/form-data with routing params and unique names for generic clipboard images', async() => {
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: baseUrl,
      piclistPicbed: 'aws-s3',
      piclistConfigName: 'Docs'
    }
    setPiclistSecretSource(async() => 'top-secret')

    const [url1, url2] = await Promise.all([
      invoke<string>('mt::uploader::upload', {
        pathname: '/tmp/notes/a.md',
        image: { data: new Uint8Array(PNG), name: 'image.png' },
        isPath: false,
        preferences: spoofedPreferences
      }),
      invoke<string>('mt::uploader::upload', {
        pathname: '/tmp/notes/a.md',
        image: { data: new Uint8Array(PNG), name: 'image.png' },
        isPath: false,
        preferences: spoofedPreferences
      })
    ])

    expect(url1).toBe('https://cdn.example.com/piclist.png')
    expect(url2).toBe('https://cdn.example.com/piclist.png')
    expect(requests).toHaveLength(2)

    const filenames: string[] = []
    for (const req of requests) {
      expect(req.method).toBe('POST')
      const reqUrl = new URL(req.url, baseUrl)
      expect(reqUrl.pathname).toBe('/upload')
      expect(reqUrl.searchParams.get('picbed')).toBe('aws-s3')
      expect(reqUrl.searchParams.get('configName')).toBe('Docs')
      expect(reqUrl.searchParams.get('key')).toBe('top-secret')
      expect(req.contentType).toMatch(/^multipart\/form-data; boundary=/)
      expect(req.body.includes(PNG)).toBe(true)
      const match = /filename="([^"]+)"/.exec(req.body.toString('latin1'))
      expect(match?.[1]).toMatch(/^\d+-\d+\.png$/)
      if (match?.[1]) filenames.push(match[1])
    }
    expect(new Set(filenames).size).toBe(2)
  })

  it('uploads local image files preserving the original filename and exact bytes', async() => {
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: `${baseUrl}/upload`
    }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mt-piclist-src-'))
    const imageFile = path.join(dir, 'architecture-diagram.png')
    await fs.writeFile(imageFile, PNG)
    try {
      const url = await invoke<string>('mt::uploader::upload', {
        pathname: path.join(dir, 'note.md'),
        image: 'architecture-diagram.png',
        isPath: true,
        preferences: spoofedPreferences
      })
      expect(url).toBe('https://cdn.example.com/piclist.png')
      expect(requests).toHaveLength(1)
      expect(requests[0].body.toString('latin1')).toContain('filename="architecture-diagram.png"')
      expect(requests[0].body.includes(PNG)).toBe(true)
    } finally {
      await fs.remove(dir)
    }
  })

  it('ignores renderer-supplied preferences and uses only the main-process settings', async() => {
    // Settings say piclist against baseUrl; the spoofed payload asks for picgo
    // and a different server, and must have no effect.
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: baseUrl
    }
    const url = await invoke<string>('mt::uploader::upload', {
      pathname: '/tmp/notes/a.md',
      image: { data: new Uint8Array(PNG), name: 'photo.png' },
      isPath: false,
      preferences: spoofedPreferences
    })
    expect(url).toBe('https://cdn.example.com/piclist.png')
    expect(requests).toHaveLength(1)
    expect(requests[0].url.startsWith('/upload')).toBe(true)
  })

  it('sends no key parameter when no main-process secret source is configured', async() => {
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: baseUrl
    }
    await invoke<string>('mt::uploader::upload', {
      pathname: '/tmp/notes/a.md',
      image: { data: new Uint8Array(PNG), name: 'photo.png' },
      isPath: false,
      preferences: spoofedPreferences
    })
    expect(requests).toHaveLength(1)
    const reqUrl = new URL(requests[0].url, baseUrl)
    expect(reqUrl.searchParams.get('key')).toBeNull()
    expect(reqUrl.searchParams.get('picbed')).toBeNull()
  })

  it('surfaces PicList JSON errors even on HTTP 200 responses and never leaks server keys on network errors', async() => {
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: `${baseUrl}/upload`
    }
    setPiclistSecretSource(async() => 'wrong-key')
    requestHandler = (_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ success: false, message: 'server key is uncorrect' }))
    }
    await expect(invoke('mt::uploader::upload', {
      pathname: '/tmp/notes/a.md',
      image: { data: new Uint8Array(PNG), name: 'photo.png' },
      isPath: false,
      preferences: spoofedPreferences
    })).rejects.toThrow('PicList upload error: server key is uncorrect')

    // Point at a closed local port so fetch fails and verify key is redacted.
    const deadServer = createServer()
    await new Promise<void>(resolve => deadServer.listen(0, '127.0.0.1', resolve))
    const deadPort = (deadServer.address() as AddressInfo).port
    await new Promise<void>(resolve => deadServer.close(() => resolve()))
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: `http://127.0.0.1:${deadPort}/upload`
    }
    setPiclistSecretSource(async() => 'super-secret-do-not-leak')

    let caughtError = ''
    try {
      await invoke('mt::uploader::upload', {
        pathname: '/tmp/notes/a.md',
        image: { data: new Uint8Array(PNG), name: 'photo.png' },
        isPath: false,
        preferences: spoofedPreferences
      })
    } catch (error) {
      caughtError = error instanceof Error ? error.message : String(error)
    }
    expect(caughtError).toContain('PicList upload failed')
    expect(caughtError).not.toContain('super-secret-do-not-leak')
    expect(caughtError).toContain('key=***')
  })

  it('uses the main-process secret source instead of renderer-provided keys', async() => {
    settings = {
      currentUploader: 'piclist',
      cliScript: '',
      piclistUrl: baseUrl
    }
    setPiclistSecretSource(async() => 'main-encrypted-secret')
    try {
      const url = await invoke<string>('mt::uploader::upload', {
        pathname: '/tmp/notes/a.md',
        image: { data: new Uint8Array(PNG), name: 'photo.png' },
        isPath: false,
        preferences: spoofedPreferences
      })
      expect(url).toBe('https://cdn.example.com/piclist.png')
      expect(requests).toHaveLength(1)
      const reqUrl = new URL(requests[0].url, baseUrl)
      expect(reqUrl.searchParams.get('key')).toBe('main-encrypted-secret')
    } finally {
      setPiclistSecretSource(null)
    }
  })

  it('rejects oversized heartbeat and upload responses', async() => {
    requestHandler = (_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end('x'.repeat(20 * 1024))
    }
    const heartbeat = await checkPiclistServer(`${baseUrl}/upload`)
    expect(heartbeat.available).toBe(false)
    expect(heartbeat.error).toContain('size limit')

    const oversizedFetch = async() =>
      new Response('x'.repeat(1024 * 1024 + 64), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    await expect(
      uploadByPiclist(PNG, 'photo.png', { piclistUrl: `${baseUrl}/upload` }, oversizedFetch)
    ).rejects.toThrow('size limit')
  })

  it('aborts stalled upload response bodies under the upload timeout', async() => {
    vi.useFakeTimers()
    try {
      const stalledFetch = async(_input: string, init?: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('The operation was aborted')
              err.name = 'AbortError'
              controller.error(err)
            })
          }
        })
        return new Response(stream, { status: 200 })
      }
      const pending = uploadByPiclist(
        PNG,
        'photo.png',
        { piclistUrl: `${baseUrl}/upload`, piclistServerKey: 'secret-during-stall' },
        stalledFetch
      )
      const handled = pending.then(() => null, error => error as Error)
      await vi.advanceTimersByTimeAsync(60_000)
      const error = await handled
      expect(error).toBeInstanceOf(Error)
      expect(error?.message).toContain('Connection timed out')
      expect(error?.message).not.toContain('secret-during-stall')
    } finally {
      vi.useRealTimers()
    }
  })
})