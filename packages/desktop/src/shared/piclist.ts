export const DEFAULT_PICLIST_URL = 'http://127.0.0.1:36677/upload'

export interface PiclistConfig {
  piclistUrl: string
  piclistPicbed?: string
  piclistConfigName?: string
  piclistServerKey?: string
}

export interface UploadImagePreferences {
  currentUploader: string
  cliScript?: string
  piclistUrl?: string
  piclistPicbed?: string
  piclistConfigName?: string
  piclistServerKey?: string
  piclistHasServerKey?: boolean
  piclistKeyRevision?: number
}

export interface BufferImagePayload {
  data: Uint8Array | number[]
  name: string
}

export interface UploadImageRequest {
  pathname: string
  image: string | BufferImagePayload
  isPath: boolean
  preferences: UploadImagePreferences
}

export interface PiclistCheckResult {
  available: boolean
  endpoint?: string
  error?: string
}

const parseHttpUrl = (rawUrl: string): URL | null => {
  const trimmed = rawUrl.trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null
  if (!URL.canParse(trimmed)) return null
  const url = new URL(trimmed)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password || url.hash) return null
  return url
}

export const isValidPiclistUrl = (rawUrl: string): boolean => parseHttpUrl(rawUrl) !== null

export const effectivePiclistUrl = (rawUrl?: string | null): string => {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  return trimmed || DEFAULT_PICLIST_URL
}

/**
 * Validates an uploaded HTTP(S) image URL, rejects embedded credentials or
 * control whitespace, and percent-encodes characters that break Markdown
 * link destinations (`(`, `)`, `'`).
 */
export const normalizeUploadedImageUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed) || /[\r\n\t]/.test(trimmed)) return null
  if (!URL.canParse(trimmed)) return null
  const url = new URL(trimmed)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url.href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/'/g, '%27')
}

/**
 * Normalizes a PicList server base or upload URL into its `POST /upload` target
 * and merges explicit `picbed`, `configName`, and `key` overrides on top of any
 * query parameters already present in `piclistUrl`.
 */
export const resolvePiclistUploadUrl = (config: PiclistConfig): string => {
  const url = parseHttpUrl(config.piclistUrl)
  if (!url) {
    throw new Error('Invalid PicList server URL: expected an HTTP or HTTPS address')
  }

  const basePath = url.pathname.replace(/\/+$/, '')
  if (!basePath) {
    url.pathname = '/upload'
  } else if (basePath.endsWith('/upload')) {
    url.pathname = basePath
  } else if (basePath.endsWith('/heartbeat')) {
    url.pathname = `${basePath.slice(0, -'/heartbeat'.length)}/upload`
  } else {
    url.pathname = `${basePath}/upload`
  }

  const picbed = config.piclistPicbed?.trim()
  if (picbed) url.searchParams.set('picbed', picbed)

  const configName = config.piclistConfigName?.trim()
  if (configName) url.searchParams.set('configName', configName)

  const serverKey = config.piclistServerKey?.trim()
  if (serverKey) url.searchParams.set('key', serverKey)

  return url.href
}

/**
 * Resolves the sibling `/heartbeat` health-check URL for a configured PicList
 * server without forwarding any query parameters or server key.
 */
export const resolvePiclistHeartbeatUrl = (rawUrl: string): string => {
  const url = parseHttpUrl(rawUrl)
  if (!url) {
    throw new Error('Invalid PicList server URL: expected an HTTP or HTTPS address')
  }

  const basePath = url.pathname.replace(/\/+$/, '')
  if (!basePath) {
    url.pathname = '/heartbeat'
  } else if (basePath.endsWith('/heartbeat')) {
    url.pathname = basePath
  } else if (basePath.endsWith('/upload')) {
    url.pathname = `${basePath.slice(0, -'/upload'.length)}/heartbeat`
  } else {
    url.pathname = `${basePath}/heartbeat`
  }

  url.search = ''
  url.hash = ''
  return url.href
}

/** Masks any `key` query parameter or embedded credentials before a URL enters logs or error messages. */
export const redactPiclistUrl = (rawUrl: string): string => {
  const url = parseHttpUrl(rawUrl)
  if (!url) {
    return rawUrl
      .trim()
      .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1***@')
      .replace(/([?&]key=)[^&#\s]*/gi, '$1***')
  }
  if (url.searchParams.has('key')) {
    url.searchParams.set('key', '***')
  }
  return url.href
}
