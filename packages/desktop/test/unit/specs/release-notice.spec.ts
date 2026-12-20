import { describe, expect, it } from 'vitest'
import {
  RELEASE_NOTICES,
  buildReleaseNoticeDocument,
  collectPendingReleaseNotices,
  compareSemver,
  getLatestReleaseNotice,
  type ReleaseNoticeEntry
} from '@shared/releaseNotice'
import { consumeStartupReleaseNotice, type ReleaseNoticeStore } from 'main_renderer/releaseNotice'

const sampleNotices: readonly ReleaseNoticeEntry[] = [
  {
    version: '0.3.1',
    content: {
      'zh-CN': { title: '更新说明 v0.3.1', markdown: '# v0.3.1 中文' },
      en: { title: "What's New in v0.3.1", markdown: '# v0.3.1 EN' }
    }
  },
  {
    version: '0.3.2',
    content: {
      'zh-CN': { title: '更新说明 v0.3.2', markdown: '# v0.3.2 中文' },
      en: { title: "What's New in v0.3.2", markdown: '# v0.3.2 EN' }
    }
  },
  {
    version: '0.3.3',
    content: {
      'zh-CN': { title: '更新说明 v0.3.3', markdown: '# v0.3.3 中文' },
      en: { title: "What's New in v0.3.3", markdown: '# v0.3.3 EN' }
    }
  }
]

const createMemoryStore = (options: {
  hadExistingStore: boolean
  writable?: boolean
  initialVersion?: string
}): ReleaseNoticeStore & { values: Record<string, unknown> } => {
  const values: Record<string, unknown> = {
    lastSeenReleaseNoticeVersion: options.initialVersion ?? ''
  }
  const writable = options.writable ?? true
  return {
    hadExistingStore: options.hadExistingStore,
    values,
    isWritable: () => writable,
    getItem: async(key) => values[key],
    setItem: async(key, value) => {
      if (writable) values[key] = value
    }
  }
}

describe('releaseNotice selection and formatting', () => {
  it('compares semver strings including prereleases', () => {
    expect(compareSemver('0.3.3', '0.3.2')).toBeGreaterThan(0)
    expect(compareSemver('0.3.3', '0.3.3')).toBe(0)
    expect(compareSemver('0.3.3-rc.1', '0.3.3')).toBeLessThan(0)
    expect(compareSemver('0.3.3-rc.2', '0.3.3-rc.1')).toBeGreaterThan(0)
  })

  it('stays silent on a fresh install and records the installed version', async() => {
    const store = createMemoryStore({ hadExistingStore: false })
    const payload = await consumeStartupReleaseNotice({
      dataCenter: store,
      currentVersion: '0.3.3',
      language: 'zh-CN',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(payload).toBeNull()
    expect(store.values.lastSeenReleaseNoticeVersion).toBe('0.3.3')
  })

  it('opens the current notice once when upgrading from a pre-feature profile', async() => {
    const store = createMemoryStore({ hadExistingStore: true })
    const first = await consumeStartupReleaseNotice({
      dataCenter: store,
      currentVersion: '0.3.3',
      language: 'zh-CN',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    // A profile without a recorded version predates the mechanism, so every
    // shipped notice up to the current version is still unseen.
    expect(first?.version).toBe('0.3.3')
    expect(first?.title).toBe('更新说明 v0.3.1 – v0.3.3')
    expect(first?.markdown).toContain('# AutumnMark+ 更新汇总（v0.3.1 – v0.3.3）')
    expect(first?.selected).toBe(true)
    expect(store.values.lastSeenReleaseNoticeVersion).toBe('0.3.3')

    const second = await consumeStartupReleaseNotice({
      dataCenter: store,
      currentVersion: '0.3.3',
      language: 'zh-CN',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(second).toBeNull()
  })

  it('shows only the newer notice when upgrading from the previous release', async() => {
    const store = createMemoryStore({ hadExistingStore: true, initialVersion: '0.3.2' })
    const payload = await consumeStartupReleaseNotice({
      dataCenter: store,
      currentVersion: '0.3.3',
      language: 'en',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(payload).toEqual({
      version: '0.3.3',
      title: "What's New in v0.3.3",
      markdown: '# v0.3.3 EN',
      selected: true
    })
    expect(store.values.lastSeenReleaseNoticeVersion).toBe('0.3.3')
  })

  it('combines multi-version notices newest-first with a range summary when skipping versions', async() => {
    const store = createMemoryStore({ hadExistingStore: true, initialVersion: '0.3.1' })
    const payload = await consumeStartupReleaseNotice({
      dataCenter: store,
      currentVersion: '0.3.3',
      language: 'en',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(payload?.version).toBe('0.3.3')
    expect(payload?.title).toBe("What's New in v0.3.2 – v0.3.3")
    expect(payload?.selected).toBe(true)
    expect(payload?.markdown).toContain('# AutumnMark+ Release Summary (v0.3.2 – v0.3.3)')
    expect(payload?.markdown).toContain('- **v0.3.3**\n- **v0.3.2**')
    expect(payload?.markdown.indexOf('# v0.3.3 EN')).toBeLessThan(
      payload?.markdown.indexOf('# v0.3.2 EN') ?? -1
    )
    expect(store.values.lastSeenReleaseNoticeVersion).toBe('0.3.3')

    const zhStore = createMemoryStore({ hadExistingStore: true, initialVersion: '0.3.1' })
    const zhPayload = await consumeStartupReleaseNotice({
      dataCenter: zhStore,
      currentVersion: '0.3.3',
      language: 'zh-CN',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(zhPayload?.title).toBe('更新说明 v0.3.2 – v0.3.3')
    expect(zhPayload?.markdown).toContain('# AutumnMark+ 更新汇总（v0.3.2 – v0.3.3）')
    expect(zhPayload?.markdown.indexOf('# v0.3.3 中文')).toBeLessThan(
      zhPayload?.markdown.indexOf('# v0.3.2 中文') ?? -1
    )
  })

  it('opens in background when launched with explicit file targets', async() => {
    const store = createMemoryStore({ hadExistingStore: true, initialVersion: '0.3.2' })
    const payload = await consumeStartupReleaseNotice({
      dataCenter: store,
      currentVersion: '0.3.3',
      language: 'en',
      hasExplicitTargets: true,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(payload?.selected).toBe(false)
  })

  it('stays silent when no notice exists for the upgraded version or store is read-only', async() => {
    const quietStore = createMemoryStore({ hadExistingStore: true, initialVersion: '0.3.3' })
    const quiet = await consumeStartupReleaseNotice({
      dataCenter: quietStore,
      currentVersion: '0.3.4',
      language: 'en',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(quiet).toBeNull()
    expect(quietStore.values.lastSeenReleaseNoticeVersion).toBe('0.3.4')

    const readOnlyStore = createMemoryStore({
      hadExistingStore: true,
      writable: false,
      initialVersion: '0.3.2'
    })
    const blocked = await consumeStartupReleaseNotice({
      dataCenter: readOnlyStore,
      currentVersion: '0.3.3',
      language: 'en',
      hasExplicitTargets: false,
      safeMode: false,
      notices: sampleNotices,
      disabled: false
    })
    expect(blocked).toBeNull()
  })

  it('ships bilingual notices for every 0.3.x release entry', () => {
    expect(RELEASE_NOTICES.length).toBeGreaterThan(0)
    const newest = RELEASE_NOTICES[0]
    expect(newest).toBeDefined()
    if (!newest) return
    for (const entry of RELEASE_NOTICES) {
      for (const locale of ['zh-CN', 'en'] as const) {
        const content = entry.content[locale]
        expect(content.title, `${entry.version} ${locale} title`).toBeTruthy()
        expect(content.markdown, `${entry.version} ${locale} markdown`).toContain('AutumnMark+')
      }
    }

    const pending = collectPendingReleaseNotices({
      currentVersion: newest.version,
      lastSeenVersion: '',
      hasExistingProfile: true
    })
    expect(pending.map((entry) => entry.version)).toContain(newest.version)

    const zh = buildReleaseNoticeDocument(pending, 'zh-CN')
    const en = getLatestReleaseNotice(newest.version, 'en', RELEASE_NOTICES)
    expect(zh?.markdown).toContain(`v${newest.version}`)
    expect(en?.markdown).toContain(`v${newest.version}`)
  })
})
