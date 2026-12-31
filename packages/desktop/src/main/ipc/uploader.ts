import path from 'path'
import { tmpdir } from 'os'
import { exec, execFile } from 'child_process'
import fs from 'fs-extra'
import { ipcMain, net } from 'electron'
import { isImageFile } from 'common/filesystem/paths'
import { mimeFromImagePath } from '@shared/embeddedImage'
import {
  effectivePiclistUrl,
  isValidPiclistUrl,
  normalizeUploadedImageUrl,
  redactPiclistUrl,
  resolvePiclistHeartbeatUrl,
  resolvePiclistUploadUrl,
  type BufferImagePayload,
  type PiclistCheckResult,
  type PiclistConfig,
  type UploadImageRequest
} from '@shared/piclist'
import { ensureShellEnvPath } from '../app/envPath'
import { resolveCommand } from '../utils/resolveCommand'

// Strip ANSI SGR color codes (CSI parameter ... 'm') from picgo output before
// trying to parse it. \x1b is the ESC byte.
const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g // eslint-disable-line no-control-regex

const PICLIST_HEARTBEAT_TIMEOUT_MS = 3_000
const PICLIST_UPLOAD_TIMEOUT_MS = 60_000
const PICLIST_MAX_HEARTBEAT_BYTES = 16 * 1024
const PICLIST_MAX_UPLOAD_RESPONSE_BYTES = 1024 * 1024

let uploadFilenameSeq = 0
let piclistSecretSource: (() => Promise<string>) | null = null

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

// Prefer Electron's Chromium network stack so remote PicList HTTPS servers
// honor OS proxy settings and system certificate trust stores; fall back to
// global fetch in Node-only test environments where `electron.net` is absent.
const resolveDefaultFetch = (): FetchLike =>
  typeof net?.fetch === 'function' ? (input, init) => net.fetch(input, init) : fetch

/** Supplies the decrypted PicList server key from main-process storage. */
export const setPiclistSecretSource = (source: (() => Promise<string>) | null): void => {
  piclistSecretSource = source
}

const errorDetail = (error: unknown): string => {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'Connection timed out'
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause
    if (cause?.code) return `${error.message} (${cause.code})`
    if (cause?.message && cause.message !== error.message) return `${error.message} (${cause.message})`
    return error.message
  }
  return String(error)
}

const readBoundedText = async(response: Response, maxBytes: number): Promise<string> => {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Response body exceeded size limit')
  }
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Response body exceeded size limit')
    }
    return text
  }
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return text + decoder.decode()
      size += value.byteLength
      if (size > maxBytes) {
        throw new Error('Response body exceeded size limit')
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

const piclistBufferFilename = (name: string): string => {
  const base = path.basename((name || '').trim())
  const ext = path.extname(base)
  const stem = ext ? base.slice(0, -ext.length) : base
  // Clipboard bitmaps and converted data URLs share the generic `image.<ext>`
  // name; timestamping avoids overwriting earlier uploads on hosts that keep
  // the incoming filename.
  if (!stem || stem.toLowerCase() === 'image') {
    uploadFilenameSeq = (uploadFilenameSeq + 1) % 1000
    return `${Date.now()}-${uploadFilenameSeq}${ext || '.png'}`
  }
  return ext ? base : `${base}.png`
}

export const parsePiclistUploadResponse = (
  payload: unknown
): { ok: true; url: string } | { ok: false; message: string } => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, message: '' }
  }
  const body = payload as Record<string, unknown>
  if (body.success === true) {
    if (Array.isArray(body.result)) {
      for (const item of body.result) {
        const normalized = normalizeUploadedImageUrl(item)
        if (normalized) return { ok: true, url: normalized }
      }
    } else {
      const normalized = normalizeUploadedImageUrl(body.result)
      if (normalized) return { ok: true, url: normalized }
    }
    if (Array.isArray(body.fullResult)) {
      for (const item of body.fullResult) {
        if (!item || typeof item !== 'object') continue
        const record = item as Record<string, unknown>
        const imgUrl = normalizeUploadedImageUrl(record.imgUrl)
        if (imgUrl) return { ok: true, url: imgUrl }
        const fallbackUrl = normalizeUploadedImageUrl(record.url)
        if (fallbackUrl) return { ok: true, url: fallbackUrl }
      }
    }
    return { ok: false, message: '' }
  }
  const serverMessage =
    typeof body.message === 'string' && body.message.trim()
      ? body.message.trim()
      : typeof body.msg === 'string' && body.msg.trim()
        ? body.msg.trim()
        : ''
  return { ok: false, message: serverMessage }
}

/**
 * Probes the PicList HTTP server `/heartbeat` endpoint and confirms it answers
 * with PicList's `{ success: true, result: 'alive' }` contract.
 */
export const checkPiclistServer = async(
  rawUrl: string,
  fetchImpl: FetchLike = resolveDefaultFetch()
): Promise<PiclistCheckResult> => {
  if (!isValidPiclistUrl(rawUrl)) {
    return { available: false, error: 'Invalid PicList server URL' }
  }
  const endpoint = resolvePiclistHeartbeatUrl(rawUrl)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PICLIST_HEARTBEAT_TIMEOUT_MS)
  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return { available: false, endpoint, error: `HTTP ${response.status}` }
    }
    const text = await readBoundedText(response, PICLIST_MAX_HEARTBEAT_BYTES)
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      return { available: false, endpoint, error: 'Unexpected non-JSON response from PicList server' }
    }
    const body = payload as { success?: unknown; result?: unknown } | null
    if (body && body.success === true && body.result === 'alive') {
      return { available: true, endpoint }
    }
    return { available: false, endpoint, error: 'Unexpected heartbeat response from PicList server' }
  } catch (error) {
    return { available: false, endpoint, error: errorDetail(error) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Uploads raw image bytes to a PicList HTTP server as `multipart/form-data`
 * (compatible with both the local PicList desktop app and remote `picgo-server`).
 */
export const uploadByPiclist = async(
  bytes: Uint8Array,
  filename: string,
  config: PiclistConfig,
  fetchImpl: FetchLike = resolveDefaultFetch()
): Promise<string> => {
  const uploadUrl = resolvePiclistUploadUrl(config)
  const safeEndpoint = redactPiclistUrl(uploadUrl)
  const payloadBytes = new Uint8Array(bytes.byteLength)
  payloadBytes.set(bytes)
  const mime = mimeFromImagePath(filename) || 'application/octet-stream'
  const form = new FormData()
  form.append('file', new File([payloadBytes], filename, { type: mime }))

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PICLIST_UPLOAD_TIMEOUT_MS)
  let response: Response
  let text: string
  try {
    response = await fetchImpl(uploadUrl, {
      method: 'POST',
      body: form,
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal
    })
    text = await readBoundedText(response, PICLIST_MAX_UPLOAD_RESPONSE_BYTES)
  } catch (error) {
    throw new Error(`PicList upload failed (${safeEndpoint}): ${errorDetail(error)}`, { cause: error })
  } finally {
    clearTimeout(timer)
  }

  let parsed: unknown = null
  if (text.trim()) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }

  const result = parsePiclistUploadResponse(parsed)
  if (response.ok && result.ok) return result.url
  if (!result.ok && result.message) {
    throw new Error(`PicList upload error: ${result.message}`)
  }
  if (!response.ok) {
    throw new Error(`PicList upload failed (HTTP ${response.status})`)
  }
  throw new Error('PicList upload error: server did not return a valid image URL')
}

const parsePicgoOutput = (text: unknown): string | null => {
  const raw = String(text || '')
  const cleaned = raw.replace(ANSI_SGR_RE, '')
  try {
    const lines = cleaned
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    for (const line of lines) {
      if (
        (line.startsWith('{') && line.endsWith('}')) ||
        (line.startsWith('[') && line.endsWith(']'))
      ) {
        try {
          const obj = JSON.parse(line)
          if (obj) {
            if (obj.success === true && typeof obj.imgUrl === 'string') return obj.imgUrl
            if (obj.success === true && Array.isArray(obj.result) && obj.result.length > 0) {
              return String(obj.result[obj.result.length - 1])
            }
            if (obj.success === true && typeof obj.url === 'string') return obj.url
          }
        } catch {
          /* not JSON */
        }
      }
      const kv = line.match(/(?:success|succeeded|uploaded)\s*:?\s*(https?:\/\/\S+)/i)
      if (kv && kv[1]) return kv[1]
    }
  } catch {
    /* outer parse failed */
  }
  const marker = cleaned.split('[PicGo SUCCESS]:')
  if (marker.length >= 2) {
    const candidate = marker[marker.length - 1].trim()
    if (/^https?:\/\//i.test(candidate)) return candidate
  }
  return null
}

const uploadByPicgo = async(localPath: string): Promise<string> => {
  const cmd = await resolveCommand('picgo')
  if (!cmd) throw new Error('PicGo command not found in PATH')
  return new Promise((resolve, reject) => {
    const done = (err: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      if (err) return reject(err)
      const text = String(stdout || '') + (stderr ? `\n${String(stderr)}` : '')
      const url = parsePicgoOutput(text)
      if (url) resolve(url)
      else reject(new Error(`PicGo upload error: cannot parse output\n${text.slice(0, 400)}`))
    }
    if (process.platform === 'win32') {
      // Left exactly as it was, and still a shell: `picgo` here is a .cmd shim,
      // which execFile cannot start without a shell, and `shell: true` would be
      // worse (node joins argv with spaces and escapes nothing). A Windows
      // filename cannot contain `"`, so the quoting holds against the injection
      // this branch's POSIX sibling had; `%VAR%` still expands inside quotes
      // though, so a name like `%TEMP%.png` is mangled. Fixing that needs real
      // .exe-vs-.cmd resolution and a Windows machine to verify on.
      exec(`${cmd} u "${localPath}"`, done)
    } else {
      // Elsewhere the path goes through as its own argv entry, so quotes, `$`
      // and backticks in a filename reach picgo verbatim instead of being
      // re-interpreted by the shell.
      execFile(cmd, ['u', localPath], done)
    }
  })
}

const uploadByCli = async(cliScript: string, localPath: string): Promise<string> => {
  if (!cliScript) throw new Error('No CLI uploader script is configured')
  // The script may call tools only the user's login shell can reach (#5518).
  await ensureShellEnvPath()
  return new Promise((resolve, reject) => {
    execFile(cliScript, [localPath], (err, data) => {
      if (err) return reject(err)
      resolve(String(data || '').trim())
    })
  })
}

// The file is written into a directory of its own: two clipboard images pasted
// in the same millisecond would otherwise land on the same `Date.now()` path,
// so one upload would send the other's bytes and the first one to finish would
// delete the file the second still needs. The basename stays timestamped
// because uploaders derive the remote filename from it.
const writeBinaryToTmp = async(
  data: Uint8Array | number[] | null | undefined,
  suffix: string = ''
): Promise<string> => {
  const buf = data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(data || [])
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'marktext-upload-'))
  const tmpPath = path.join(dir, `${Date.now()}${suffix}`)
  await fs.writeFile(tmpPath, buf)
  return tmpPath
}

// The server key only ever comes from main-process storage wired through
// setPiclistSecretSource; it is never taken from the settings getter or the
// renderer request.
const resolvePiclistConfig = async(options: UploaderSettings): Promise<PiclistConfig> => {
  const piclistServerKey = piclistSecretSource ? (await piclistSecretSource()).trim() : ''
  return {
    piclistUrl: effectivePiclistUrl(options.piclistUrl),
    piclistPicbed: options.piclistPicbed ?? '',
    piclistConfigName: options.piclistConfigName ?? '',
    piclistServerKey
  }
}

const uploadFromPath = async(
  imagePath: string,
  options: UploaderSettings
): Promise<string> => {
  const { currentUploader, cliScript } = options
  if (currentUploader === 'picgo') return uploadByPicgo(imagePath)
  if (currentUploader === 'piclist') {
    const bytes = await fs.readFile(imagePath)
    const filename = path.basename(imagePath) || 'image.png'
    const config = await resolvePiclistConfig(options)
    return uploadByPiclist(bytes, filename, config)
  }
  if (currentUploader === 'cliScript') return uploadByCli(cliScript, imagePath)
  throw new Error(`Unsupported uploader: ${currentUploader}`)
}

const uploadFromBuffer = async(
  { data, name }: BufferImagePayload,
  options: UploaderSettings
): Promise<string> => {
  const { currentUploader, cliScript } = options
  if (currentUploader === 'piclist') {
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data || [])
    const config = await resolvePiclistConfig(options)
    return uploadByPiclist(bytes, piclistBufferFilename(name), config)
  }
  const suffix = path.extname(name || '') || ''
  const localPath = await writeBinaryToTmp(data, suffix)
  const cleanup = () =>
    fs.remove(path.dirname(localPath)).catch(() => {
      /* ignore */
    })
  try {
    if (currentUploader === 'picgo') return await uploadByPicgo(localPath)
    if (currentUploader === 'cliScript') return await uploadByCli(cliScript, localPath)
    throw new Error(`Unsupported uploader: ${currentUploader}`)
  } finally {
    await cleanup()
  }
}

export interface UploaderSettings {
  currentUploader: string
  cliScript: string
  piclistUrl?: string
  piclistPicbed?: string
  piclistConfigName?: string
}

export const registerUploaderHandlers = (
  // Read from the persisted store, not from the renderer request: otherwise any
  // renderer could make the main process execute an arbitrary binary, redirect
  // uploads to its own server, or read the stored server key.
  getSettings: () => UploaderSettings | Promise<UploaderSettings>
): void => {
  ipcMain.handle('mt::uploader::upload', async(_event, req: UploadImageRequest) => {
    const { pathname, image, isPath } = req
    const settings = await getSettings()
    if (isPath) {
      const dir = path.dirname(typeof pathname === 'string' ? pathname : '')
      const imagePath = path.resolve(dir, image as string)
      const isImg = isImageFile(imagePath)
      if (!isImg) return image as string
      return uploadFromPath(imagePath, settings)
    }
    return uploadFromBuffer(image as BufferImagePayload, settings)
  })

  ipcMain.handle('mt::uploader::check-piclist', (_event, url: string) =>
    checkPiclistServer(typeof url === 'string' ? url : '')
  )
}