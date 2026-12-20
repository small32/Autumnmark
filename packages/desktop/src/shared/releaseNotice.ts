import { APP_NAME } from './brand'

export type ReleaseNoticeLocale = 'zh-CN' | 'en'

export interface ReleaseNoticeLocaleContent {
  title: string
  markdown: string
}

export interface ReleaseNoticeEntry {
  version: string
  content: Record<ReleaseNoticeLocale, ReleaseNoticeLocaleContent>
}

export interface ReleaseNoticePayload {
  version: string
  title: string
  markdown: string
}

export interface StartupReleaseNoticePayload extends ReleaseNoticePayload {
  selected: boolean
}

export interface PendingReleaseNoticeInput {
  currentVersion: string
  lastSeenVersion: string
  hasExistingProfile: boolean
  notices?: readonly ReleaseNoticeEntry[]
}

const SEMVER_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const parseSemver = (raw: string): ParsedSemver | null => {
  const match = SEMVER_PATTERN.exec(raw.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

export const compareSemver = (left: string, right: string): number => {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) return left.localeCompare(right)
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const count = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < count; i++) {
    const partA = a.prerelease[i]
    const partB = b.prerelease[i]
    if (partA === undefined) return -1
    if (partB === undefined) return 1
    if (partA === partB) continue
    const numA = /^\d+$/.test(partA)
    const numB = /^\d+$/.test(partB)
    if (numA && numB) return Number(partA) - Number(partB)
    if (numA !== numB) return numA ? -1 : 1
    return partA < partB ? -1 : 1
  }
  return 0
}

export const isValidSemver = (raw: string): boolean => parseSemver(raw) !== null

export const resolveReleaseNoticeLocale = (language?: string | null): ReleaseNoticeLocale => {
  if (typeof language === 'string' && language.toLowerCase().startsWith('zh')) {
    return 'zh-CN'
  }
  return 'en'
}

// Add an entry here only for releases that should automatically open a one-time
// read-only notice tab after an upgrade. Versions absent from this list stay silent.
export const RELEASE_NOTICES: readonly ReleaseNoticeEntry[] = [
  {
    version: '0.3.5',
    content: {
      'zh-CN': {
        title: '更新说明 v0.3.5',
        markdown: [
          `# ${APP_NAME} v0.3.5 更新说明`,
          '',
          '- 支持直接编辑 Python 等 20 种语言的代码文件，保留缩进并支持会话恢复。',
          '- Markdown 纯源码模式可使用格式工具栏。右键链接图片可按比例缩放。',
          '- Windows 使用 Ctrl+1 至 Ctrl+6 设置标题，Ctrl+0 恢复段落，不再默认用数字键切换标签。使用 Ctrl+/（macOS 为 Command+/）切换源码模式。',
          '- 改进输入框撤销与重做、滚动时的搜索高亮、HTML 粘贴和多行列表编辑。',
          '- 升级后可查看跨版本更新汇总，也可从帮助菜单重新打开。'
        ].join('\n')
      },
      en: {
        title: "What's New in v0.3.5",
        markdown: [
          `# What's New in ${APP_NAME} v0.3.5`,
          '',
          '- Edit code files in 20 languages including Python, with indentation preserved and tabs restored across sessions.',
          '- Use the formatting toolbar in Markdown source mode and scale linked images from the context menu.',
          '- On Windows, Ctrl+1 through Ctrl+6 set headings and Ctrl+0 restores a paragraph. Number shortcuts no longer switch tabs by default. Toggle source mode with Ctrl+/ or Command+/ on macOS.',
          '- Improved undo and redo in text fields, search highlights while scrolling, HTML paste and multiline list editing.',
          '- Review changes across versions after upgrading or reopen these notes from Help.'
        ].join('\n')
      }
    }
  },
  {
    version: '0.3.3',
    content: {
      'zh-CN': {
        title: '更新说明 v0.3.3',
        markdown: [
          `# ${APP_NAME} v0.3.3 更新说明`,
          '',
          '- **大文件**：修复大文件模式下的滚动异常。',
          '- **光标安全**：修复光标可能误写内容的问题，缓冲区光标行为更稳定。',
          '- **代码高亮**：修复代码块语法高亮错误。',
          '- **错误日志**：修复渲染进程错误日志的输出。'
        ].join('\n')
      },
      en: {
        title: "What's New in v0.3.3",
        markdown: [
          `# What's New in ${APP_NAME} v0.3.3`,
          '',
          '- **Large files**: Fixed scrolling issues in large-file mode.',
          '- **Caret safety**: Fixed carets that could write content by mistake; buffered caret behavior is more stable.',
          '- **Code highlighting**: Fixed syntax highlighting errors in code blocks.',
          '- **Error logs**: Fixed renderer error logging output.'
        ].join('\n')
      }
    }
  },
  {
    version: '0.3.2',
    content: {
      'zh-CN': {
        title: '更新说明 v0.3.2',
        markdown: [
          `# ${APP_NAME} v0.3.2 更新说明`,
          '',
          '- **清理冗余**：移除未使用的图标、废弃菜单与导出设置，以及重复的依赖声明。',
          '- **第三方许可**：更新第三方组件声明以匹配当前依赖。'
        ].join('\n')
      },
      en: {
        title: "What's New in v0.3.2",
        markdown: [
          `# What's New in ${APP_NAME} v0.3.2`,
          '',
          '- **Cleanup**: Removed unused icons, obsolete menus and export settings, and duplicate dependency declarations.',
          '- **Third-party notices**: Updated the third-party notices to reflect the current dependencies.'
        ].join('\n')
      }
    }
  },
  {
    version: '0.3.1',
    content: {
      'zh-CN': {
        title: '更新说明 v0.3.1',
        markdown: [
          `# ${APP_NAME} v0.3.1 更新说明`,
          '',
          '- **macOS 标题栏**：修复标题栏按钮与「文件」「大纲」重叠的问题。',
          '- **标签页**：改进标签切换与中键关闭，可在不选中后台标签的情况下直接关闭它。',
          '- **应用内更新**：0.3.0 版本的用户现在可以通过应用内更新程序直接收到这些修复。'
        ].join('\n')
      },
      en: {
        title: "What's New in v0.3.1",
        markdown: [
          `# What's New in ${APP_NAME} v0.3.1`,
          '',
          '- **macOS title bar**: Fixed title bar buttons overlapping the Files and Outline buttons.',
          '- **Tabs**: Improved tab switching and middle-click closing, including closing a background tab without selecting it.',
          '- **In-app updates**: Users on 0.3.0 can now receive these fixes through the in-app updater.'
        ].join('\n')
      }
    }
  }
]

export const collectPendingReleaseNotices = (
  input: PendingReleaseNoticeInput
): ReleaseNoticeEntry[] => {
  const notices = input.notices ?? RELEASE_NOTICES
  const current = input.currentVersion.trim()
  if (!isValidSemver(current) || notices.length === 0) return []

  const lastSeen = input.lastSeenVersion.trim()
  if (lastSeen && isValidSemver(lastSeen)) {
    if (compareSemver(current, lastSeen) <= 0) return []
    return notices
      .filter(
        (entry) =>
          isValidSemver(entry.version) &&
          compareSemver(entry.version, lastSeen) > 0 &&
          compareSemver(entry.version, current) <= 0
      )
      .sort((a, b) => compareSemver(b.version, a.version))
  }

  // Fresh profiles record the installed version silently instead of showing an upgrade notice.
  if (!input.hasExistingProfile) return []

  // Existing profiles without a recorded version upgraded from a release before this
  // mechanism existed, so every notice up through the current version is still unseen.
  return notices
    .filter((entry) => isValidSemver(entry.version) && compareSemver(entry.version, current) <= 0)
    .sort((a, b) => compareSemver(b.version, a.version))
}

const buildMultiVersionHeader = (
  newest: ReleaseNoticeEntry,
  oldest: ReleaseNoticeEntry,
  ordered: readonly ReleaseNoticeEntry[],
  locale: ReleaseNoticeLocale
): { title: string; intro: string } => {
  const versionList = ordered.map((entry) => `- **v${entry.version}**`).join('\n')
  if (locale === 'zh-CN') {
    return {
      title: `更新说明 v${oldest.version} – v${newest.version}`,
      intro: [
        `# ${APP_NAME} 更新汇总（v${oldest.version} – v${newest.version}）`,
        '',
        `本次跨版本升级包含 **${ordered.length}** 个重要版本的更新说明（按版本由新到旧排列）：`,
        '',
        versionList
      ].join('\n')
    }
  }
  return {
    title: `What's New in v${oldest.version} – v${newest.version}`,
    intro: [
      `# ${APP_NAME} Release Summary (v${oldest.version} – v${newest.version})`,
      '',
      `This multi-version upgrade includes **${ordered.length}** notable releases (newest first):`,
      '',
      versionList
    ].join('\n')
  }
}

export const buildReleaseNoticeDocument = (
  entries: readonly ReleaseNoticeEntry[],
  language?: string | null
): ReleaseNoticePayload | null => {
  if (entries.length === 0) return null
  const locale = resolveReleaseNoticeLocale(language)
  const ordered = [...entries].sort((a, b) => compareSemver(b.version, a.version))
  const newest = ordered[0]
  const oldest = ordered[ordered.length - 1]
  if (!newest || !oldest) return null
  if (ordered.length === 1) {
    return {
      version: newest.version,
      title: newest.content[locale].title,
      markdown: newest.content[locale].markdown
    }
  }
  const { title, intro } = buildMultiVersionHeader(newest, oldest, ordered, locale)
  const sections = ordered.map((entry) => entry.content[locale].markdown)
  return {
    version: newest.version,
    title,
    markdown: [intro, ...sections].join('\n\n---\n\n')
  }
}

export const getLatestReleaseNotice = (
  currentVersion: string,
  language?: string | null,
  notices: readonly ReleaseNoticeEntry[] = RELEASE_NOTICES
): ReleaseNoticePayload | null => {
  const eligible = isValidSemver(currentVersion)
    ? notices.filter(
      (entry) => isValidSemver(entry.version) && compareSemver(entry.version, currentVersion) <= 0
    )
    : [...notices]
  if (eligible.length === 0) return null
  const newest = [...eligible].sort((a, b) => compareSemver(b.version, a.version))[0]
  return newest ? buildReleaseNoticeDocument([newest], language) : null
}
