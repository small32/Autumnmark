import type { BrowserWindow } from 'electron'
import {
  buildReleaseNoticeDocument,
  collectPendingReleaseNotices,
  getLatestReleaseNotice,
  isValidSemver,
  type ReleaseNoticeEntry,
  type StartupReleaseNoticePayload
} from '@shared/releaseNotice'

export interface ReleaseNoticeStore {
  readonly hadExistingStore: boolean
  isWritable(): boolean
  getItem(key: string): Promise<unknown>
  setItem(key: string, value: unknown): Promise<void>
}

export interface ConsumeStartupReleaseNoticeOptions {
  dataCenter: ReleaseNoticeStore
  currentVersion: string
  language?: string | null
  hasExplicitTargets: boolean
  safeMode: boolean
  notices?: readonly ReleaseNoticeEntry[]
  disabled?: boolean
}

export const consumeStartupReleaseNotice = async(
  options: ConsumeStartupReleaseNoticeOptions
): Promise<StartupReleaseNoticePayload | null> => {
  const { dataCenter, currentVersion, language, hasExplicitTargets, safeMode, notices } = options
  const disabled = options.disabled ?? process.env.MARKTEXT_DISABLE_RELEASE_NOTICE === '1'
  if (safeMode || disabled || !dataCenter.isWritable() || !isValidSemver(currentVersion)) {
    return null
  }

  const rawLastSeen = await dataCenter.getItem('lastSeenReleaseNoticeVersion')
  const lastSeenVersion = typeof rawLastSeen === 'string' ? rawLastSeen.trim() : ''
  const pending = collectPendingReleaseNotices({
    currentVersion,
    lastSeenVersion,
    hasExistingProfile: dataCenter.hadExistingStore,
    notices
  })

  if (lastSeenVersion !== currentVersion) {
    await dataCenter.setItem('lastSeenReleaseNoticeVersion', currentVersion)
  }

  const document = buildReleaseNoticeDocument(pending, language)
  if (!document) return null

  return {
    ...document,
    selected: !hasExplicitTargets
  }
}

export const sendLatestReleaseNotice = (
  win: BrowserWindow | null | undefined,
  currentVersion: string,
  language?: string | null,
  notices?: readonly ReleaseNoticeEntry[]
): void => {
  if (!win || win.isDestroyed()) return
  const document = getLatestReleaseNotice(currentVersion, language, notices)
  if (!document) return
  win.webContents.send('mt::open-release-notice', {
    ...document,
    selected: true
  })
}
