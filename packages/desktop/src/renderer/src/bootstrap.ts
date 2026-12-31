import log from 'electron-log/renderer'
import muyaLogger from '@muyajs/core/utils/logger'
import RendererPaths from './node/paths'
import type { UserPreferences } from '@shared/types/preferences'

let exceptionLogger: (s: unknown) => void = (s) => console.error(s)

const configureLogger = (): void => {
  const isDev = window.electron?.process?.env?.NODE_ENV === 'development'
  log.transports.console.level = isDev ? 'info' : false
  muyaLogger.level(isDev ? 'log' : 'warn')
  exceptionLogger = log.error
  muyaLogger.setSink((level, ...args) => {
    if (level === 'warn' || level === 'error') {
      log[level]('[muya]', ...args)
    }
  })
}

interface UrlArgs {
  type: string | null
  debug: boolean
  userDataPath: string | null
  windowId: number
  micaTitleBar: boolean
  titleBarStyle: UserPreferences['titleBarStyle']
  initialState: {
    codeFontFamily: string | null
    codeFontSize: string | null
    hideScrollbar: boolean
    theme: string | null
  }
}

const parseUrlArgs = (): UrlArgs => {
  const params = new URLSearchParams(window.location.search)
  const codeFontFamily = params.get('cff')
  const codeFontSize = params.get('cfs')
  const debug = params.get('debug') === '1'
  const hideScrollbar = params.get('hsb') === '1'
  const theme = params.get('theme')
  const titleBarStyle = params.get('tbs') === 'native' ? 'native' : 'custom'
  const userDataPath = params.get('udp')
  const windowId = Number(params.get('wid'))
  const type = params.get('type')

  if (Number.isNaN(windowId)) {
    throw new Error('Error while parsing URL arguments: windowId!')
  }

  return {
    type,
    debug,
    userDataPath,
    windowId,
    micaTitleBar: params.get('micaTitleBar') === '1',
    titleBarStyle,
    initialState: {
      codeFontFamily,
      codeFontSize,
      hideScrollbar,
      theme
    }
  }
}

const handleRendererError = (event: ErrorEvent | PromiseRejectionEvent | Event): void => {
  const errorEvent = event as ErrorEvent
  if (errorEvent.error) {
    const { message, name, stack } = errorEvent.error
    const copy = {
      message,
      name,
      stack
    }

    exceptionLogger(errorEvent.error)

    window.electron.ipcRenderer.send('mt::handle-renderer-error', copy)
  } else {
    console.error(event)
  }
}

const bootstrapRenderer = (): void => {
  window.addEventListener('error', handleRendererError)
  window.addEventListener('unhandledrejection', handleRendererError)

  const { debug, initialState, userDataPath, windowId, type, micaTitleBar, titleBarStyle } = parseUrlArgs()
  // RendererPaths throws when userDataPath is missing; preserve that runtime check.
  const paths = new RendererPaths(userDataPath as string)
  const marktext = {
    initialState,
    env: {
      debug,
      paths,
      windowId,
      type,
      micaTitleBar,
      titleBarStyle
    },
    paths
  }
  // `global` is not available in a sandboxed renderer — attach to window.
  // RendererPaths has no string index signature, so widen through `unknown`.
  window.marktext = marktext as unknown as Window['marktext']

  configureLogger()
}

export default bootstrapRenderer
