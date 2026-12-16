import { app } from 'electron'

const ID_PREFIX = 'mt-'
let id = 0

export const getUniqueId = (): string => {
  return `${ID_PREFIX}${id++}`
}

/** Use AppPaths for userData rather than app.getPath(), which can refer to another directory. */
export const getPath = (name: Parameters<typeof app.getPath>[0]): string => {
  if (name === 'userData') {
    throw new Error('Do not use "getPath" for user data path!')
  }
  return app.getPath(name)
}

export type LogLevel = 'silly' | 'debug' | 'verbose' | 'info'

export const getLogLevel = (): LogLevel => {
  const verbose = (globalThis as typeof globalThis & { MARKTEXT_DEBUG_VERBOSE?: number })
    .MARKTEXT_DEBUG_VERBOSE
  if (!verbose || typeof verbose !== 'number' || verbose <= 0) {
    return import.meta.env.DEV ? 'debug' : 'info'
  } else if (verbose === 1) {
    return 'verbose'
  } else if (verbose === 2) {
    return 'debug'
  }
  return 'silly' // >= 3
}
