// Shims for third-party libraries without declarations; refine opaque types as needed.

declare module 'dom-autoscroller'
declare module 'iso-639-1'
declare module 'fuzzaldrin'
declare module 'ced'
declare module 'font-list'
declare module 'command-exists'

// Electron augments `process` with `resourcesPath` (and a few other fields)
// at runtime. Surface them so common/* code can read them without casts.
declare namespace NodeJS {
  interface Process {
    resourcesPath: string
  }
  interface Global {
    __static: string
    MARKTEXT_DEBUG: boolean
    MARKTEXT_DEBUG_VERBOSE: number
    MARKTEXT_SAFE_MODE: boolean
  }
}

// Main-process globals set at boot in src/main/{globalSetting,app/env}. The
// renderer exposes its own `__static` via the build-time define block.
// eslint-disable-next-line no-var
declare var __static: string
// eslint-disable-next-line no-var
declare var MARKTEXT_DEBUG: boolean
// eslint-disable-next-line no-var
declare var MARKTEXT_DEBUG_VERBOSE: number
// eslint-disable-next-line no-var
declare var MARKTEXT_SAFE_MODE: boolean
