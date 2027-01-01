<template>
  <div
    class="split-preview-pane"
    :class="{ 'preview-positioning': !previewPositioned }"
    :aria-busy="!previewPositioned"
    :data-caret-highlight="highlightStyle"
  >
    <section
      ref="viewport"
      class="split-preview"
      :class="{ 'use-theme-font': !preferences.editorFontFamily || preferences.editorFontFamily === 'Open Sans' }"
      :aria-label="t('preferences.editor.layout.preview')"
      :dir="textDirection"
      :inert="!previewPositioned"
    >
      <div ref="container" />
    </section>
    <span
      v-if="highlightStyle"
      class="split-preview-caret-highlight"
      :style="{ '--split-preview-edge-color': preferences.splitPreviewHighlightEdgeColor || undefined }"
      aria-hidden="true"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Muya, parseMarkdownWithSourceOffsets, type IMuyaOptions, type IRenderedScrollAnchor, type ITaskToggle } from '@muyajs/core'
import { getMarkdownToStateOptions, type IMarkdownToStateOptions } from '@muyajs/core/state/markdownToState'
import { isDarkThemeId, resolveMermaidTheme } from 'common/theme'
import { DEFAULT_CODE_FONT_FAMILY, DEFAULT_EDITOR_FONT_FAMILY } from '@/config'
import { t } from '@/i18n'
import { codeBlockSettings } from '@/util/codeBlockTheme'
import { MarkdownParserWorker } from '@/services/markdownParserWorker'
import { LARGE_TAB_MARKDOWN_CHARS, TabPrewarmScheduler } from '@/services/tabPrewarm'
import { useEditorStore, type PrepareTabActivation } from '@/store/editor'
import { usePreferencesStore } from '@/store/preferences'
import { documentVideos } from '@/util/videoAttachments'
import type { IFileState } from '@shared/types/files'
import { usesMarkdownViewport, viewportEditingLocked } from '@shared/types/files'
import type { ViewportSyntax } from './largeFileViewport'
import { sourceOffsetsWithoutPrefix, withOrderedListStart } from './largeFileText'
import type { SplitTaskRequest } from './splitTasks'
import { synchronizeSplitScroll, type SourceScrollView, type SplitPreviewAnchor, type SplitPreviewPosition } from './splitScroll'

const props = defineProps<{
  documentId: string
  pathname?: string | null
  markdown: string
  textDirection: string
  getSourceView?: (id: string) => SourceScrollView | undefined
  largeFileStartsDocument?: boolean
  largeFileEndsDocument?: boolean
  largeFileSyntax?: ViewportSyntax
  largeFileRevision?: number
  largeFileAtEnd?: boolean
  largeFileScrolling?: boolean
}>()

const emit = defineEmits<{
  toggleTask: [request: SplitTaskRequest]
}>()

const preferences = usePreferencesStore()
const highlightStyle = computed(() => preferences.splitPreviewHighlight === false
  ? undefined : preferences.splitPreviewHighlightStyle ?? 'edge')
const editorStore = useEditorStore()
const container = ref<HTMLElement | null>(null)
const viewport = ref<HTMLElement | null>(null)
const previewPositioned = ref(false)
let preview: Muya | undefined
let scrollSync: ReturnType<typeof synchronizeSplitScroll> | undefined
let syncDocumentId: string | undefined
let renderedDocumentId: string | undefined
let renderedMarkdown: string | undefined
let renderedSyntax: ViewportSyntax | undefined
let renderedSourceRevision: number | undefined
let positionedSourceRevision: number | undefined
let renderedOffsets: readonly (number | null)[] = []
let taskRefresh = false
const taskToggleEnabled = computed(() => {
  const file = editorStore.currentFile
  return preferences.splitPreviewTaskToggle !== false && !!file && file.id === props.documentId &&
    !file.readOnly && !file.modeChanging && !viewportEditingLocked(file)
})
watch(taskToggleEnabled, enabled => preview?.setOptions({ interactiveReadOnlyTaskList: enabled }))
let renderGeneration = 0
let cancelPreparation: (() => void) | undefined
const parser = new MarkdownParserWorker()
let prewarmScheduler: TabPrewarmScheduler | undefined

interface PreviewTabView {
  markdown: string
  optionsKey: string
  offsets: Array<number | null>
  lines: number[]
  position?: SplitPreviewPosition
  anchor?: IRenderedScrollAnchor
}

const previewTabs = new Map<string, PreviewTabView>()

const renderingOptions = computed<Partial<IMuyaOptions>>(() => ({
  fontSize: preferences.fontSize,
  lineHeight: preferences.lineHeight,
  editorFontFamily: [preferences.editorFontFamily, DEFAULT_EDITOR_FONT_FAMILY].filter(Boolean).join(', '),
  codeFontSize: preferences.codeFontSize,
  codeFontFamily: [preferences.codeFontFamily, DEFAULT_CODE_FONT_FAMILY].filter(Boolean).join(', '),
  codeBlockLineNumbers: preferences.codeBlockLineNumbers,
  wrapCodeBlocks: preferences.wrapCodeBlocks,
  compactMode: preferences.compactMode,
  compactCodeMaxLines: preferences.compactCodeMaxLines,
  compactImageMaxHeight: preferences.compactImageMaxHeight,
  compactVideoMaxHeight: preferences.compactVideoMaxHeight,
  frontmatterType: preferences.frontmatterType,
  footnote: preferences.footnote,
  fancyLists: preferences.fancyLists,
  cjkEmphasis: preferences.cjkEmphasis,
  superSubScript: preferences.superSubScript,
  githubAlerts: preferences.githubAlerts,
  multilineBlockquote: preferences.multilineBlockquote,
  texMathDollars: preferences.texMathDollars,
  texMathGfm: preferences.texMathGfm,
  texMathSingleBackslash: preferences.texMathSingleBackslash,
  texMathDoubleBackslash: preferences.texMathDoubleBackslash,
  highlightSyntax: preferences.highlightSyntax,
  inlineDiff: preferences.inlineDiff,
  disableHtml: !preferences.isHtmlEnabled,
  softNewlineAsSpace: preferences.softNewlineAsSpace,
  sequenceTheme: preferences.sequenceTheme === 'simple' ? 'simple' : 'hand',
  mermaidTheme: resolveMermaidTheme(preferences.theme, preferences.mermaidLightTheme, preferences.mermaidDarkTheme),
  vegaTheme: isDarkThemeId(preferences.theme) ? 'dark' : 'latimes',
  plantumlServer: preferences.plantumlServer
}))

const contextFor = (id: string, pathname?: string | null) => ({
  id,
  pathname: pathname || undefined,
  dirname: pathname ? window.path.dirname(pathname) : ''
})
const documentContext = computed(() => contextFor(props.documentId, props.pathname))
const parserOptions = (options: Partial<IMuyaOptions>) => getMarkdownToStateOptions({
  ...options,
  ...(props.largeFileRevision !== undefined && {
    frontMatter: props.largeFileStartsDocument,
    preserveLeadingEmptyParagraphs: props.largeFileStartsDocument,
    preserveTrailingEmptyParagraphs: props.largeFileEndsDocument
  })
})

function canActivateImmediately(file: IFileState): boolean {
  return !!preview && !file.readOnly && !file.modeChanging &&
    !!scrollMapFor(file.id, file.markdown, getMarkdownToStateOptions(preview.options)) &&
    preview.canActivateRetainedDocument({
      id: file.id, markdown: file.markdown, context: contextFor(file.id, file.pathname), readOnly: true
    })
}

const prepareTabActivation: PrepareTabActivation = (file, isPending) =>
  prewarmScheduler?.prepareForActivation(file, isPending)

defineExpose({
  canActivateImmediately, prepareTabActivation,
  prewarmTab: (file: IFileState, signal: AbortSignal) => prewarmScheduler?.prioritizePress(file.id, signal)
})

function sourceBlockLines(markdown: string, offsets: ReadonlyArray<number | null>): number[] {
  const text = markdown.replace(/\r\n?/g, '\n')
  let line = 0
  let newline = text.indexOf('\n')
  // Parser offsets are in document order and use LF. Scan each source line only once.
  return offsets.map(offset => {
    while (offset !== null && newline >= 0 && newline < offset) {
      line++
      newline = text.indexOf('\n', newline + 1)
    }
    return line
  })
}

function scrollMapFor(id: string, markdown: string, options: IMarkdownToStateOptions) {
  const saved = previewTabs.get(id)
  return saved?.markdown === markdown && saved.optionsKey === JSON.stringify(options) ? saved : undefined
}

function saveScrollMap(id: string, markdown: string, options: IMarkdownToStateOptions, offsets: Array<number | null>) {
  const oldView = previewTabs.get(id)
  const saved = oldView?.markdown === markdown ? oldView : undefined
  const lines = saved?.offsets === offsets ? saved.lines : sourceBlockLines(markdown, offsets)
  previewTabs.set(id, { ...saved, markdown, optionsKey: JSON.stringify(options), offsets, lines })
  return lines
}

function setScrollMap(
  id: string, markdown: string, options: IMarkdownToStateOptions, offsets: Array<number | null>,
  anchor?: SplitPreviewAnchor, keepPosition = false
) {
  renderedOffsets = offsets
  const localOffsets = sourceOffsetsWithoutPrefix(offsets, props.largeFileSyntax?.prefix ?? '')
  const lines = saveScrollMap(id, markdown, options, localOffsets)
  const switching = renderedDocumentId !== id
  renderedDocumentId = id
  renderedMarkdown = markdown
  preview?.setViewportSuspended(false)
  const page = preview?.editor.scrollPage?.domNode
  if (page && syncDocumentId === id) {
    scrollSync?.setBlocks(page, localOffsets, lines, keepPosition)
    if (!keepPosition && props.largeFileRevision !== undefined && positionedSourceRevision !== props.largeFileRevision) {
      const revision = props.largeFileRevision
      if (props.largeFileScrolling) {
        // Source positions are installed by a post-flush watcher in the same Vue update.
        queueMicrotask(() => {
          if (revision === props.largeFileRevision && renderedDocumentId === id) scrollSync?.positionFromSource(false, true, anchor)
        })
      } else scrollSync?.positionFromSource(props.largeFileAtEnd)
    }
    positionedSourceRevision = props.largeFileRevision
  }
  if (switching) prewarmScheduler?.scheduleAfterPaint()
}

function rememberPreviewPosition() {
  if (!previewPositioned.value || !renderedDocumentId) return
  const saved = previewTabs.get(renderedDocumentId)
  if (!saved) return
  saved.position = scrollSync?.capturePosition?.()
  saved.anchor = preview?.captureEstimatedScrollAnchor() ?? undefined
}

const sourceView = computed(() => props.getSourceView?.(props.documentId))
watch([sourceView, viewport], ([source, element], _, onCleanup) => {
  if (!source || !element) return
  const id = props.documentId
  const saved = previewTabs.get(id)
  const position = saved?.markdown === props.markdown ? saved.position : undefined
  const anchor = saved?.anchor
  if (position && props.largeFileRevision !== undefined) positionedSourceRevision = props.largeFileRevision
  const sync = synchronizeSplitScroll(source, element,
    () => renderedDocumentId === id && props.documentId === id && renderedMarkdown === props.markdown, {
      initialPosition: position ? {
        position,
        resolveTop: anchor ? () => preview?.scrollTopForAnchor(anchor) ?? null : undefined
      } : undefined,
      onPositioned: () => { previewPositioned.value = true }
    })
  scrollSync = sync
  syncDocumentId = id
  const page = preview?.editor.scrollPage?.domNode
  if (page && renderedDocumentId === id && saved) sync.setBlocks(page, saved.offsets, saved.lines)
  onCleanup(() => {
    if (props.documentId === id) rememberPreviewPosition()
    sync.dispose()
    scrollSync = undefined
    syncDocumentId = undefined
  })
}, { flush: 'post' })

onMounted(() => {
  if (!container.value) return
  const { markdown } = props
  const prefix = props.largeFileSyntax?.prefix ?? ''
  const initial = markdown.length < LARGE_TAB_MARKDOWN_CHARS
    ? parseMarkdownWithSourceOffsets(prefix + markdown, parserOptions(renderingOptions.value)) : undefined
  const initialOrder = props.largeFileSyntax?.orderedList
  if (initial && initialOrder && initial.state[initialOrder.index])
    initial.state[initialOrder.index] = withOrderedListStart(initial.state[initialOrder.index], initialOrder.start, initialOrder.quoteDepth)
  preview = new Muya(container.value, {
    ...renderingOptions.value,
    codeBlockSettings,
    json: initial?.state,
    readOnly: true,
    interactiveReadOnlyTaskList: taskToggleEnabled.value,
    hideQuickInsertHint: true,
    deferOffscreenPreviews: true,
    deferOffscreenBlockLayout: true,
    clipboardWriteText: text => window.electron.clipboard.writeText(documentVideos(props.documentId).externalText(text)),
    resolveCodeBlockText: codeBlock => props.largeFileSyntax?.resolveCodeBlockText?.(codeBlock),
    scrollViewport: viewport.value ?? undefined,
    videoAttachments: {
      compact: (text, id) => documentVideos(id ?? props.documentId).compact(text),
      expand: (text, id) => documentVideos(id ?? props.documentId).externalText(text),
      playback: (src, id) => documentVideos(id ?? props.documentId).playback(src)
    }
  })
  if (props.largeFileSyntax)
    preview.editor.inlineEngine.setViewportReferenceDefinitions(props.largeFileSyntax.before, props.largeFileSyntax.after)
  if (initial) preview.bindActiveDocument(props.documentId, markdown, documentContext.value)
  preview.init({ focus: false, plugins: false })
  if (initial) {
    renderedSyntax = props.largeFileSyntax
    renderedSourceRevision = props.largeFileRevision
    setScrollMap(props.documentId, markdown, parserOptions(preview.options), initial.offsets)
  } else void renderMarkdown(markdown)
  prewarmScheduler = new TabPrewarmScheduler({
    getPaneId: () => 'main',
    getMuya: () => preview ?? null,
    getTabs: () => editorStore.tabs.filter(tab => !usesMarkdownViewport(tab)),
    getActiveTabId: () => editorStore.currentFile?.id ?? null,
    isTabPending: () => !!editorStore.pendingTabSelection,
    isSuspended: () => renderedDocumentId !== props.documentId,
    isSourceMode: () => false,
    isPoolEnabled: () => true,
    contextFor: tab => contextFor(tab.id, tab.pathname),
    preview: {
      saveSourceOffsets: (id, parsed, offsets) => saveScrollMap(id, parsed.markdown, parsed.options, offsets)
    }
  })
  prewarmScheduler.scheduleAfterPaint({ startup: true })
  preview.on('task-list-checkbox-toggle', (target: ITaskToggle) => {
    const root = preview?.editor.jsonState.rawState[target.path[0]]
    if (!preview || !root || !taskToggleEnabled.value || !previewPositioned.value ||
        renderedDocumentId !== props.documentId || renderedMarkdown !== props.markdown ||
        renderedSourceRevision !== props.largeFileRevision || renderedSyntax !== props.largeFileSyntax) return
    const options = parserOptions(preview.options)
    if (!scrollMapFor(props.documentId, props.markdown, options)) return
    // The source change reaches the prop watcher on Vue's next flush, ahead of the typing debounce.
    taskRefresh = true
    emit('toggleTask', {
      documentId: props.documentId, paneId: 'main', revision: renderedSourceRevision,
      startsDocument: props.largeFileStartsDocument !== false, endsDocument: props.largeFileEndsDocument !== false,
      markdown: props.markdown, prefix: renderedSyntax?.prefix ?? '', offsets: renderedOffsets, root, target, options
    })
    queueMicrotask(() => { taskRefresh = false })
  })
  preview.on('format-click', ({ formatType, data }: { formatType: string; data: { href: string | null } }) => {
    if (formatType === 'link') editorStore.FORMAT_LINK_CLICK({ data, dirname: documentContext.value.dirname })
  })
})

async function renderMarkdown(markdown: string, force = false) {
  const view = preview
  if (!view) return
  const id = props.documentId
  const file = editorStore.tabs.find(tab => tab.id === id)
  if (usesMarkdownViewport(file) && props.largeFileRevision === undefined) return
  const context = documentContext.value
  const switching = id !== renderedDocumentId
  const keepPosition = taskRefresh && !switching
  const options = parserOptions(view.options)
  const syntax = props.largeFileSyntax
  if (!force && !switching && renderedMarkdown === markdown && renderedSourceRevision === props.largeFileRevision &&
    syntax && renderedSyntax && syntax !== renderedSyntax && syntax.prefix === renderedSyntax.prefix &&
    syntax.orderedList === renderedSyntax.orderedList) {
    view.updateViewportReferenceDefinitions(syntax)
    renderedSyntax = syntax
    return
  }
  const saved = force ? undefined : scrollMapFor(id, markdown, options)
  const generation = ++renderGeneration
  cancelPreparation?.()
  cancelPreparation = undefined
  if (syntax) {
    const input = syntax.prefix + markdown
    const parsed = input.length >= LARGE_TAB_MARKDOWN_CHARS ? await parser.parse(input, options, 'preview') : undefined
    if (generation !== renderGeneration || props.documentId !== id || props.markdown !== markdown || props.largeFileSyntax !== syntax)
      return
    const result = parsed?.offsets ? { state: parsed.state, offsets: parsed.offsets } : parseMarkdownWithSourceOffsets(input, options)
    const state = result.state.slice()
    const order = syntax.orderedList
    if (order && state[order.index]) state[order.index] = withOrderedListStart(state[order.index], order.start, order.quoteDepth)
    const anchor = !switching && props.largeFileScrolling && renderedSourceRevision !== props.largeFileRevision
      ? scrollSync?.capturePreviewAnchor() : undefined
    view.bindActiveDocument(id, markdown, context)
    if (renderedDocumentId === id && renderedSyntax === syntax && renderedSourceRevision === props.largeFileRevision)
      view.updatePreviewContent(state)
    else
      view.updateViewportContent(state, switching ? undefined : syntax.overlap, syntax)
    renderedSyntax = syntax
    renderedSourceRevision = props.largeFileRevision
    setScrollMap(id, markdown, options, result.offsets, anchor, keepPosition)
    return
  }
  view.editor.inlineEngine.setViewportReferenceDefinitions([], [])
  renderedSyntax = undefined
  renderedSourceRevision = undefined
  const document = { id, markdown, context, readOnly: true, scrollTop: 0, deferInitialOffscreenLayout: true }
  const activate = (offsets: Array<number | null>) => {
    const previousId = renderedDocumentId
    view.activateDocument(document)
    if (previousId && !editorStore.tabs.some(tab => tab.id === previousId)) view.evictDocument(previousId)
    setScrollMap(id, markdown, options, offsets)
  }

  if (saved) {
    if (switching && view.canActivateRetainedDocument(document)) {
      activate(saved.offsets)
      return
    }
    if (!switching && renderedMarkdown === markdown) return
  }

  const large = markdown.length >= LARGE_TAB_MARKDOWN_CHARS
  const isCurrent = () => generation === renderGeneration && documentContext.value === context && props.markdown === markdown
  let offsets = saved?.offsets
  let parsedMarkdown
  if (!offsets || !switching || view.requiresDocumentParsing(document)) {
    const parsed = large ? await parser.parse(markdown, options, 'preview') : undefined
    if (!isCurrent()) return
    const result = parsed?.offsets ? { state: parsed.state, offsets: parsed.offsets } : parseMarkdownWithSourceOffsets(markdown, options)
    offsets = result.offsets
    parsedMarkdown = { markdown, options, state: result.state }
  }

  if (switching) {
    const task = view.prepareDocumentActivation({ ...document, parsedMarkdown })
    if (task && large) {
      const sourceOffsets = offsets
      let frame: number
      const advance = () => {
        if (!isCurrent()) {
          task.cancel()
          cancelPreparation = undefined
          return
        }
        const deadline = performance.now() + 7
        const done = task.advance(() => deadline - performance.now())
        if (done) {
          cancelPreparation = undefined
          activate(sourceOffsets)
        } else frame = requestAnimationFrame(advance)
      }
      cancelPreparation = () => {
        cancelAnimationFrame(frame)
        task.cancel()
      }
      advance()
      return
    }
    task?.advance(() => Infinity)
    activate(offsets)
    return
  }

  if (!parsedMarkdown) return
  if (force) {
    const expanded = view.editor.compactBlocks.expandedPaths()
    view.setContent(parsedMarkdown.state)
    view.editor.compactBlocks.restoreExpandedPaths(expanded)
  } else view.updatePreviewContent(parsedMarkdown.state)
  view.markActiveDocumentModified(markdown)
  setScrollMap(id, markdown, options, offsets, undefined, keepPosition)
}

watch(documentContext, (context, previous) => {
  if (context.id !== previous.id || !preview) return
  if (context.id === renderedDocumentId) preview.updateDocumentContext(context)
  if (context.id !== renderedDocumentId || renderedMarkdown !== props.markdown) void renderMarkdown(props.markdown)
})
watch(renderingOptions, options => {
  if (!preview) return
  preview.setOptions(options)
  void renderMarkdown(props.markdown, true)
})
watch([() => props.largeFileRevision, () => props.largeFileAtEnd], ([revision, atEnd], [, previousEnd]) => {
  if (revision === undefined || positionedSourceRevision === revision && atEnd === previousEnd ||
    renderedDocumentId !== props.documentId || renderedMarkdown !== props.markdown) return
  scrollSync?.positionFromSource(atEnd)
  positionedSourceRevision = revision
}, { flush: 'post' })
watch([() => props.documentId, () => props.markdown, () => props.largeFileSyntax, () => props.largeFileRevision],
  ([id, markdown, syntax, revision], [previousId, , previousSyntax, previousRevision], onCleanup) => {
  if (id !== previousId) {
    rememberPreviewPosition()
    previewPositioned.value = false
    preview?.setViewportSuspended(true)
    void renderMarkdown(markdown)
    return
  }
  if (taskRefresh || (syntax && revision !== previousRevision)) {
    void renderMarkdown(markdown)
    return
  }
  // Coalesce keystrokes before rebuilding the read-only block tree.
  const refresh = setTimeout(() => {
    if (renderedMarkdown !== markdown || syntax !== previousSyntax) void renderMarkdown(markdown)
  }, 120)
  onCleanup(() => clearTimeout(refresh))
})

watch(() => editorStore.tabs.map(tab => tab.id), ids => {
  const open = new Set(ids)
  for (const id of previewTabs.keys()) {
    if (!open.has(id)) {
      previewTabs.delete(id)
      preview?.evictDocument(id)
    }
  }
})

onBeforeUnmount(() => {
  renderGeneration++
  cancelPreparation?.()
  prewarmScheduler?.dispose()
  parser.dispose()
  preview?.destroy()
})
</script>

<style scoped>
.split-preview-pane {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  overflow: clip;
  anchor-scope: --split-preview-active-block;
}
.split-preview {
  position: relative;
  z-index: 1;
  min-width: 0;
  overflow: auto;
  color: var(--editorColor);
}
.split-preview-pane.preview-positioning > .split-preview,
.split-preview-pane.preview-positioning > .split-preview-caret-highlight {
  opacity: 0;
}
.split-preview::before,
.split-preview::after {
  display: block;
  content: '';
}
.split-preview::before {
  block-size: var(--split-preview-caret-before, 0px);
}
.split-preview::after {
  block-size: var(--split-preview-caret-after, 0px);
}
.split-preview :deep(.mu-container) {
  padding: 20px clamp(14px, 4cqi, 44px) 48px;
}
.split-preview-pane[data-caret-highlight] :deep(.mu-container > [data-split-caret-block]) {
  anchor-name: --split-preview-active-block;
}
.split-preview-caret-highlight {
  position: absolute;
  position-anchor: --split-preview-active-block;
  position-visibility: anchors-visible;
  pointer-events: none;
}
.split-preview-pane[data-caret-highlight='edge'] > .split-preview-caret-highlight {
  z-index: 2;
  left: 0;
  top: anchor(top);
  width: 2px;
  height: max(3px, anchor-size(height));
  border-radius: 0 2px 2px 0;
  background-color: var(--split-preview-edge-color, color-mix(in srgb, var(--themeColor) 55%, transparent));
}
.split-preview-pane[data-caret-highlight='lift'] > .split-preview-caret-highlight {
  z-index: 0;
  left: max(2px, calc(anchor(left) - 7px));
  right: max(2px, calc(anchor(right) - 7px));
  top: calc(anchor(top) - 3px);
  height: calc(anchor-size(height) + 6px);
  border-radius: 8px;
  background: color-mix(in srgb, var(--editorBgColor) 93%, white);
  box-shadow: 0 2px 10px rgb(0 0 0 / 12%), inset 0 0 0 1px var(--editorColor10);
}
</style>
