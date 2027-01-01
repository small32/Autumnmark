<template>
  <div
    class="editor-wrapper"
    :class="{ typewriter, focus, source: sourceCode, 'use-theme-font': !editorFontFamily || editorFontFamily === 'Open Sans' }"
    :dir="textDirection"
    @keydown.capture="handleEditorKeydown"
    @beforeinput.capture="handleBufferedInput"
    @copy.capture="handleBufferedClipboard"
    @cut.capture="handleBufferedClipboard"
    @paste.capture="handleBufferedClipboard"
    @pointerdown.capture="handleBufferedPointerDown"
    @wheel.capture.passive="largeViewport.onWheel($event)"
    @compositionstart.capture="handleBufferedComposition"
    @compositionend="handleBufferedComposition"
    @contextmenu="showDocumentBackgroundMenu"
  >
    <div
      ref="editorRef"
      class="editor-component"
    />
    <media-viewer
      ref="mediaViewer"
      @open="editor?.hideAllFloatTools()"
    />
    <el-dialog
      v-model="dialogTableVisible"
      :show-close="isShowClose"
      :modal="true"
      class="ag-insert-table-dialog"
      width="454px"
      center
      dir="ltr"
    >
      <template #title>
        <div class="dialog-title">
          {{ t('editor.insertTable.title') }}
        </div>
      </template>
      <el-form
        :model="tableChecker"
        :inline="true"
      >
        <el-form-item :label="t('editor.insertTable.rows')">
          <el-input-number
            ref="rowInput"
            v-model="tableChecker.rows"
            size="mini"
            controls-position="right"
            :min="1"
            :max="30"
          />
        </el-form-item>
        <el-form-item :label="t('editor.insertTable.columns')">
          <el-input-number
            v-model="tableChecker.columns"
            size="mini"
            controls-position="right"
            :min="1"
            :max="20"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="dialogTableVisible = false">
            {{ t('common.cancel') }}
          </el-button>
          <el-button
            type="primary"
            @click="handleDialogTableConfirm"
          >
            {{ t('common.ok') }}
          </el-button>
        </div>
      </template>
    </el-dialog>
    <Teleport
      to="#buffered-document-body"
      :disabled="!sourceCode && !useDocumentSearch"
      defer
    >
      <editor-search
        v-if="!suspended && (!sourceCode || useDocumentSearch || sourceSearch)"
        ref="editorSearch"
        :read-selection="readSearchSelection"
        :source-search="sourceCode && !useDocumentSearch ? sourceSearch : undefined"
        :replacement-progress="replacementProgress"
        :full-document="useDocumentSearch"
        :viewport-selection="getViewportSelection"
        :document-search="documentSearch"
        @jump-to-match="jumpToSearchMatch"
        @cancel-jump="largeViewport.cancelFindJump()"
        @cancel-replacement="largeViewport.cancelDocumentEdit()"
      />
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { capturedRenderedScrollAnchor, registerRenderedViewState, documentViewChanged } from '@/services/documentViewState'
import { LARGE_TAB_MARKDOWN_CHARS, TabPrewarmScheduler } from '@/services/tabPrewarm'
import { keepMarkdownParserWarmWhile } from '@/services/markdownParserWorker'
import { getActivationTimer, markTabSwitchEditor, markTabSwitchScroll, markTabSwitchToc } from '@/services/tabSwitchPerf'

import {
  computed,
  ref,
  shallowRef,
  reactive,
  watch,
  onMounted,
  onBeforeUnmount,
  nextTick,
  markRaw
} from 'vue'
import log from 'electron-log'
import {
  Muya,
  getStateSections,
  headingLinkAt,
  imageLayoutAt,
  linkedImageAt,
  CodeBlockLanguageSelector,
  EmojiSelector,
  FootnoteTool,
  ImageEditTool,
  ImagePathPicker,
  ImageResizeBar,
  ImageToolBar,
  InlineFormatToolbar,
  LinkTools,
  ParagraphFrontButton,
  ParagraphFrontMenu,
  ParagraphQuickInsertMenu,
  PreviewToolBar,
  TableChessboard,
  TableColumnToolbar,
  TableDragBar,
  TableRowColumMenu,
  type TSelectionState,
  type ISelectionChangePayload,
  SelectionType,
  type IPreviewDiagramPayload,
  type IMuyaOptions,
  type IReplaceOption,
  type ISearchOption,
  type ISerializedHistory,
  type IHeadingFoldState,
  type IDocumentContext,
  type IRenderedScrollAnchor
} from '@muyajs/core'
import { getMuyaLocale } from '@/util/muyaLocale'
import { createMuyaShortcutResolvers } from '@/util/muyaShortcuts'
import { useCommandCenterStore } from '@/store/commandCenter'
import { exportStyledHTML, type HeaderFooterPart } from '@/util/exportHtml'
import { applyCursor, isIndexCursor } from '@/util/cursor'
import EditorSearch from '../search/index.vue'
import MediaViewer from '../mediaViewer/index.vue'
import bus from '@/bus'
import { DEFAULT_EDITOR_FONT_FAMILY, DEFAULT_CODE_FONT_FAMILY } from '@/config'
import notice from '@/services/notification'
import { readPasteText, showDocumentWarning, showPasteLimit } from '@/services/documentWarning'
import { beforeImageDrop } from '@/services/imageDrop'
import printer from '@/services/printService'
import { SpellcheckerLanguageCommand } from '@/commands'
import { SpellChecker } from '@/spellchecker'
import { isMac, animatedScrollTo } from '@/util'
import { escape as escapeHtml } from 'lodash'
import { moveImageToFolder, uploadImage } from '@/util/fileSystem'
import { guessClipboardFilePath, copyImageToClipboard, readImagePng, clipboardImagePath } from '@/util/clipboard'
import { dataURLToFile } from '@/util/dataURLToFile'
import { embedImage } from '@/util/embedImage'
import { reportImageError } from '@/util/embeddedImageActions'
import { embedDocumentImages, embedLinkedImage } from '@/services/pastedImages'
import { pickVideo, savedVideoDocument, videoMarkdown } from '@/util/video'
import { documentVideos } from '@/util/videoAttachments'
import type { IEmbeddedImageEdit } from '@muyajs/core'
import { getCssForOptions, type PdfCssOptions } from '@/util/pdf'
import { capturePdfEditorTheme } from '@/util/pdfEditorTheme'
import {
  getTocHeadingScrollTop,
  resolveTocHeadingElement,
  TOP_LEVEL_HEADINGS_SELECTOR
} from '@/util/tocNavigation'
import { findActiveHeadingSlug, type HeadingPosition } from '@/util/findActiveHeading'
import type { BeginOutlineMove } from '@/util/outlineMove'
import type { HeadingLinkRequest } from '@/util/headingLinks'
import { applyToolbarAction, readToolbarState, type ToolbarAction } from './formatToolbarCommands'
import { addCommonStyle, resolveEditorWidth, setEditorWidth } from '@/util/theme'
import { codeBlockSettings } from '@/util/codeBlockTheme'
import { isDarkThemeId, resolveMermaidTheme } from 'common/theme'
import { usePreferencesStore } from '@/store/preferences'
import {
  registerDocumentView,
  pruneSourceHistory
} from '../../services/documentMode'
import { applyMarkdownEdits, type EditMarkdown } from '@shared/markdownEdits'
import { LARGE_FILE_CLIPBOARD_LIMIT_MIB } from '@shared/largeFile'
import type { IFileState } from '@shared/types/files'
import { isCodePath, usesSourceView } from '@shared/sourceView'
import { usesMarkdownViewport } from '@shared/types/files'
import { imageLayoutMenu } from '@/contextMenu/imageLayout'
import { popupContextMenu, type ContextMenuItem } from '../../contextMenu/popupMenu'
import { getDocumentLocationMenuItems } from '../../contextMenu/fileLocation'
import { isDocumentBackground } from '../../contextMenu/documentBackground'
import { useEditorStore, type PrepareTabActivation } from '@/store/editor'
import { useLayoutStore } from '@/store/layout'
import { useProjectStore } from '@/store/project'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { SyntheticHistory, type IFileHistoryLike } from './syntheticHistory'
import { LargeFileViewport, type BufferedReplacementProgress, type LargeFileSourceAnchor, type LargeFileSourceScroll, type LargeFileSourceWindow } from './largeFileViewport'
import type { DocumentSearchStatus } from '@/services/documentSearch'
import type { SourceSearch } from './sourceSearch'

// Import the engine entrypoint for its editor styles.
import '@muyajs/core'
import '@/assets/themes/codemirror/one-dark.css'
import { type InputNumberInstance } from 'element-plus'

const { t } = useI18n()
const STANDAR_Y = 320

const emit = defineEmits<{
  editEmbeddedImage: [image: IEmbeddedImageEdit, event?: MouseEvent]
  headingLink: [request: HeadingLinkRequest | null]
  largeFileSourceWindow: [view: LargeFileSourceWindow]
  largeFileSourceText: [markdown: string]
  largeFileSourceSyntax: [documentId: string, revision: number, syntax: NonNullable<LargeFileSourceWindow['syntax']>]
  largeFileSelectSource: [start: number, end: number]
  largeFileProgress: [documentId: string, progress: number]
  largeFileSeeking: [documentId: string, loading: boolean]
  largeFileMounted: [documentId: string]
}>()
const props = defineProps<{
  imageMenuItem: ContextMenuItem
  sourceSearch?: SourceSearch
  markdown?: string
  cursor?: unknown
  textDirection: string
  platform?: string
  suspended?: boolean
  formatToolbarExpanded?: boolean
}>()

const preferencesStore = usePreferencesStore()
const editorStore = useEditorStore()
const layoutStore = useLayoutStore()
const commandCenterStore = useCommandCenterStore()
const projectStore = useProjectStore()

const {
  preferLooseListItem,
  autoPairBracket,
  autoPairMarkdownSyntax,
  autoPairQuote,
  bulletListMarker,
  orderListDelimiter,
  tabSize,
  listIndentation,
  frontmatterType,
  cjkEmphasis,
  superSubScript,
  footnote,
  texMathDollars,
  texMathGfm,
  texMathSingleBackslash,
  texMathDoubleBackslash,
  fancyLists,
  highlightSyntax,
  inlineDiff,
  multilineBlockquote,
  githubAlerts,
  isHtmlEnabled,
  softNewlineAsSpace,
  lineHeight,
  fontSize,
  codeFontSize,
  codeFontFamily,
  codeBlockLineNumbers,
  trimUnnecessaryCodeBlockEmptyLines,
  editorFontFamily,
  hideQuickInsertHint,
  hideLinkPopup,
  autoCheck,
  selectAllBehavior,
  copyParagraphNewlines,
  editorLineWidth,
  centerContent,
  compactMode,
  compactImageMaxHeight,
  compactVideoMaxHeight,
  compactCodeMaxLines,
  wrapCodeBlocks,
  imageInsertAction,
  imagePreferRelativeDirectory,
  imageRelativeDirectoryBase,
  imageRelativeDirectoryName,
  imageFolderPath,
  theme,
  mermaidLightTheme,
  mermaidDarkTheme,
  sequenceTheme,
  hideScrollbar,
  spellcheckerEnabled,
  spellcheckerNoUnderline,
  spellcheckerLanguage,
  language,

  typewriter: typewriterPreference,
  focus: focusPreference,
  isSourceMode: sourceCodePreference
} = storeToRefs(preferencesStore)

const { currentFile, tabs } = storeToRefs(editorStore)
const sourceCode = computed(() => usesSourceView(currentFile.value, sourceCodePreference.value))
const typewriter = computed(() => typewriterPreference.value && !currentFile.value?.readOnly)
const focus = computed(() => focusPreference.value && !currentFile.value?.readOnly)
let loadingContent = false
let releaseViewState: (() => void) | undefined
let renderedDocumentId: string | null = null
let lastWysiwygDocumentId: string | null = null
let renderedMarkdown = ''
let deferredWysiwyg = false
let prewarmScheduler: TabPrewarmScheduler | null = null
let bufferedSourcePointer: ((x: number, y: number) => number | undefined) | undefined
let bufferedSourceScroller: (() => HTMLElement | undefined) | undefined
let getBufferedSourceAnchor: ((offset: number) => LargeFileSourceAnchor | undefined) | undefined
let stopBufferedSourceEndFollow: (() => void) | undefined
const releaseParser = keepMarkdownParserWarmWhile(() => editorStore.tabs.some(tab =>
  tab.bufferedViewportPartial || tab.markdown.length >= LARGE_TAB_MARKDOWN_CHARS || (tab.largeFileSizeBytes ?? 0) >= LARGE_TAB_MARKDOWN_CHARS))

const isDocPoolEnabled = (): boolean =>
  !(globalThis as { __AUTUMNMARK_DISABLE_DOC_POOL__?: boolean }).__AUTUMNMARK_DISABLE_DOC_POOL__

const documentContextFor = (id: string, pathname?: string | null): IDocumentContext => ({
  id,
  pathname: pathname || undefined,
  dirname: pathname ? window.path.dirname(pathname) : ''
})
const readingSelectionChanged = () => {
  if (props.suspended || !currentFile.value?.readOnly || !editor.value) return
  const selection = document.getSelection()
  if (selection?.anchorNode && editor.value.domNode.contains(selection.anchorNode)) {
    setSelectionWordCountFromText(selection.toString())
  }
}


// Preferences loaded from disk allow arbitrary strings; the engine accepts two themes.
const toSequenceTheme = (value: string): IMuyaOptions['sequenceTheme'] =>
  value as IMuyaOptions['sequenceTheme']

const defaultFontFamily = DEFAULT_EDITOR_FONT_FAMILY
const resolveEditorFont = (family: string): string =>
  family ? `${family}, ${defaultFontFamily}` : defaultFontFamily
const resolveCodeFont = (family: string): string =>
  family ? `${family}, ${DEFAULT_CODE_FONT_FAMILY}` : DEFAULT_CODE_FONT_FAMILY
const selectionChange = shallowRef<ISelectionChangePayload | null>(null)
// `shallowRef`: the engine instance is `markRaw`d anyway, and a deep ref
// would map `Muya` through `UnwrapRef` and lose the class's own type.
const editor = shallowRef<Muya | null>(null)

const readSearchSelection = (): string => {
  // Find can open before Muya publishes a selection-change event for this range.
  const selection = editor.value?.editor.selection.getTextSelection()
  if (!selection || selection.isCollapsed || selection.anchor.block !== selection.focus.block) return ''
  const { anchor, focus } = selection
  return anchor.block.text.substring(anchor.offset, focus.offset)
}

const editorSearch = ref<InstanceType<typeof EditorSearch> | null>(null)
const replacementProgress = shallowRef<BufferedReplacementProgress>()
const documentSearch = shallowRef<DocumentSearchStatus>()
const syncViewportEditingLock = (muya: Muya, file: IFileState | null) => {
  const locked = !!file && usesMarkdownViewport(file) && (!!file.largeFileSaving || !!file.bufferedHistoryRebasing)
  if (locked === muya.isEditingLocked) return
  // Chromium may move the caret when contenteditable changes on an ancestor.
  const selection = !muya.isReadOnly && muya.hasFocus() ? muya.getSelectionState() : null
  muya.setEditingLocked(locked)
  if (selection) muya.setSelection(selection, { preventScroll: true })
}
// A new slice can temporarily fit the entire file. Switching search engines then would discard queued navigation.
const bufferedFindId = ref<string>()
const useDocumentSearch = computed(() => usesMarkdownViewport(currentFile.value) &&
  (currentFile.value?.bufferedViewportPartial !== false || (!sourceCode.value && bufferedFindId.value === currentFile.value?.id)))
const largeViewport = new LargeFileViewport({
  isActivePane: () => true,
  editor: () => editor.value,
  show(file, markdown, state, outside, overlap) {
    const muya = editor.value
    if (!muya) return
    loadingContent = true
    try {
      const sameDocument = renderedDocumentId === file.id
      const freshDocument = !sameDocument && !file.readOnly && !file.viewState && !file.scrollPosition
      muya.bindActiveDocument(file.id, markdown, documentContextFor(file.id, file.pathname))
      muya.setReadOnly(file.readOnly)
      syncViewportEditingLock(muya, file)
      muya.setViewportSuspended(false)
      muya.updateViewportContent(state, overlap, outside)
      const views = !sameDocument ? blockViewsByTab.get(file.id) : undefined
      const matchingView = views && largeViewport.viewportComplete && views.markdown === markdown ? views : undefined
      if (matchingView?.folds.length) muya.setHeadingFoldState(matchingView.folds)
      if (matchingView?.expanded.length) muya.editor.compactBlocks.restoreExpandedPaths(matchingView.expanded)
      if (views) blockViewsByTab.delete(file.id)
      muya.domNode.style.visibility = 'visible'
      muya.domNode.style.pointerEvents = 'auto'
      renderedDocumentId = file.id
      lastWysiwygDocumentId = file.id
      renderedMarkdown = markdown
      const toc = muya.getTOC()
      if (!largeViewport.viewportComplete) editorStore.UPDATE_BUFFERED_LOCAL_TOC(toc)
      else if (sameDocument) editorStore.SYNC_TOC(toc)
      else editorStore.UPDATE_TOC(toc)
      documentViewChanged()
      emit('largeFileMounted', file.id)
      if (matchingView?.selection && !file.readOnly && !sourceCode.value) {
        const preserveFocus = !muya.hasFocus() && document.activeElement !== document.body
        muya.setSelection(matchingView.selection, { preventScroll: true, preserveFocus })
      } else if (freshDocument && document.activeElement === document.body) focusFreshEditor(true)
    } finally {
      loadingContent = false
    }
  },
  sourceMode: file => file ? usesSourceView(file, sourceCodePreference.value) : sourceCode.value,
  splitMode: file => preferencesStore.editorLayout === 'split' && !isCodePath((file ?? currentFile.value)?.pathname),
  rememberScrollPosition: () => preferencesStore.rememberDocumentScrollPosition,
  showSource: view => emit('largeFileSourceWindow', view),
  updateSourceSyntax: (id, revision, syntax) => emit('largeFileSourceSyntax', id, revision, syntax),
  selectSource: (start, end) => emit('largeFileSelectSource', start, end),
  stopSourceEndFollow: () => stopBufferedSourceEndFollow?.(),
  sourceScroller: () => bufferedSourceScroller?.(),
  sourcePointer: (x, y) => bufferedSourcePointer?.(x, y),
  sourceAnchorForVisibleOffset: offset => getBufferedSourceAnchor?.(offset),
  updateSource: markdown => emit('largeFileSourceText', markdown),
  progress: (file, progress) => emit('largeFileProgress', file.id, progress),
  seeking: (file, loading) => emit('largeFileSeeking', file.id, loading),
  replacing: (file, progress) => {
    if (!progress || file.id === currentFile.value?.id) replacementProgress.value = progress
  },
  searching: (file, status) => {
    if (!status || file.id === currentFile.value?.id) documentSearch.value = status
  },
  outline: status => editorStore.SET_BUFFERED_OUTLINE(status),
  activeHeading: slug => editorStore.SET_ACTIVE_HEADING(slug),
  customAnchor: anchor => editorStore.REVEAL_CUSTOM_ANCHOR(anchor),
  refreshHighlights: id => {
    if (!props.suspended && !sourceCode.value && editorSearch.value?.isOpen && editor.value) {
      restoreViewportHighlights(editor.value, id)
    }
  },
  searchRevealed: match => {
    const muya = editor.value
    if (!muya || sourceCode.value || !documentSearch.value) return
    if (!activeSearch || activeSearch.id !== currentFile.value?.id) return
    if (activeSearch.opt?.isRegexp) {
      const text = match && match.length < 4096 ? match : ''
      updateSearchSelection(() => muya.search(text, { isCaseSensitive: true, selectHighlight: false }))
    } else restoreViewportHighlights(muya, activeSearch.id)
    scrollToSearchResult()
  },
  publish: (file, markdown, partial, sizeBytes) => editorStore.UPDATE_BUFFERED_DOCUMENT_VIEW(file.id, markdown, partial, sizeBytes),
  update: (file, edits) => editorStore.UPDATE_LARGE_FILE_EDITS(file.id, edits),
  touchMemory: file => editorStore.MARK_MEMORY_BUFFER_DIRTY(file.id),
  updateMemory: (file, markdown) => editorStore.LISTEN_FOR_CONTENT_CHANGE({
    id: file.id, markdown, wordCount: documentVideos(file.id).wordCount(markdown)
  }),
  remember: (file, page) => editorStore.UPDATE_LARGE_FILE_PAGE(file.id, page),
  error: cause => { void notice.notify({ title: cause instanceof Error ? cause.message : String(cause), type: 'error' }) },
  showClipboardLimit() {
    showDocumentWarning(t('menu.edit.copy'), t('largeFile.clipboardLimit', { limit: `${LARGE_FILE_CLIPBOARD_LIMIT_MIB} MiB` }))
  },
  showPasteLimit,
  replaceBlockLimit: () => t('largeFile.replaceBlockLimit'),
  editLimit: (hasPendingEdits = true) => t(hasPendingEdits ? 'largeFile.editLimit' : 'largeFile.singleEditLimit')
})

const outlineRequested = ref(false)
watch(() => layoutStore.showToc || outlineRequested.value, visible => largeViewport.setOutlineVisible(visible), { immediate: true })

watch(
  () => [editor.value, currentFile.value?.id, currentFile.value?.largeFileVersion] as const,
  ([muya, id], [, previousId]) => {
    if (!muya) return
    // Block paths are document-relative only when the entire document was mounted.
    if (previousId && previousId !== id && previousId === renderedDocumentId && largeViewport.viewportComplete) {
      captureBlockViews(renderedMarkdown)
    }
    largeViewport.open(currentFile.value ?? undefined)
  },
  { flush: 'sync' }
)
watch(() => [
  currentFile.value?.id, currentFile.value?.readOnly,
  currentFile.value?.largeFileSaving, currentFile.value?.bufferedHistoryRebasing
], () => {
  if (editor.value) syncViewportEditingLock(editor.value, currentFile.value)
  largeViewport.flushHistoryActions()
})
watch(() => currentFile.value?.largeFileSaving, saving => largeViewport.onSavingChange(!!saving))
watch(() => tabs.value.map(file => file.id), ids => largeViewport.keepHistory(ids))
watch(useDocumentSearch, enabled => {
  if (!enabled) largeViewport.cancelFind()
})
watch(() => preferencesStore.editorLayout, () => {
  if (sourceCode.value) largeViewport.setSourceMode(true, true)
})

function handleEditorKeydown(event: KeyboardEvent): void {
  if (event.target instanceof Node && editor.value?.domNode.contains(event.target)) largeViewport.keydown(event)
}
function handleBufferedInput(event: InputEvent): void {
  if (event.target instanceof Node && editor.value?.domNode.contains(event.target)) largeViewport.beforeInput(event)
}
function handleBufferedClipboard(event: ClipboardEvent): void {
  if (event.target instanceof Node && editor.value?.domNode.contains(event.target)) largeViewport.clipboard(event)
}
function handleBufferedPointerDown(event: PointerEvent): void {
  if (event.target instanceof Node && editor.value?.domNode.contains(event.target)) largeViewport.pointerDown(event)
}
const handleBufferedPointerMove = (event: PointerEvent) => largeViewport.pointerMove(event)
const handleBufferedPointerUp = (event: PointerEvent) => largeViewport.pointerUp(event)
watch(() => commandCenterStore.activeKeybindings, () => {
  editor.value?.refreshShortcutHints()
})
const isShowClose = ref(false)
const dialogTableVisible = ref(false)
const tableChecker = reactive({
  rows: 4,
  columns: 3
})

const editorRef = ref<HTMLDivElement | null>(null)
const mediaViewer = ref<InstanceType<typeof MediaViewer> | null>(null)

const showReadingContextMenu = ({ event, href, image }: { event: MouseEvent; href?: string; image?: string }): void => {
  const muya = editor.value
  const tab = currentFile.value
  if (!muya || !tab) return
  const hasSelection = document.getSelection()?.isCollapsed === false
  const alternateCopyLabel = copyParagraphNewlines.value === 'single'
    ? t('menu.edit.copyAsStandardMarkdown')
    : t('menu.edit.copyAsSingleNewline')
  const items = [
    { label: t('menu.edit.copy'), enabled: hasSelection, click: () => document.execCommand('copy') },
    { label: alternateCopyLabel, enabled: hasSelection, click: () => handleCopyPaste('copyAlternateNewlines') },
    { label: t('menu.edit.copyAsRich'), enabled: hasSelection, click: () => handleCopyPaste('copyAsRich') },
    { label: t('menu.edit.copyAsHtml'), enabled: hasSelection, click: () => handleCopyPaste('copyAsHtml') },
    { label: t('menu.edit.selectAll'), click: () => largeViewport.selectAll() },
    ...(href ? [{ label: t('readingMode.copyLink'), click: () => window.electron.clipboard.writeText(href) }] : []),
    ...(image ? [{ label: t('readingMode.viewImage'), click: () => mediaViewer.value?.openImage(image) }] : [])
  ]
  const locationItems = isDocumentBackground(event) ? [{ type: 'separator' }, ...getDocumentLocationMenuItems(tab), { type: 'separator' }, props.imageMenuItem] : []
  popupContextMenu([...items, ...locationItems], { x: event.clientX, y: event.clientY })
}

function readMarkdown(id: string): string | undefined {
  const muya = editor.value
  if (!muya || renderedDocumentId !== id || muya.isReadOnly || sourceCode.value ||
    (largeViewport.active && !largeViewport.viewportComplete)) return
  muya.flush()
  return muya.getMarkdown()
}

const editMarkdown: EditMarkdown = (id, prepare, options) => {
  const muya = editor.value
  const markdown = readMarkdown(id)
  if (!muya || markdown === undefined) throw new Error(t('batchMedia.changed'))
  const edits = prepare(markdown)
  if (!edits.length) return
  const folds = muya.getHeadingFoldState()
  const expanded = muya.editor.compactBlocks.expandedPaths()
  muya.replaceContent(applyMarkdownEdits(markdown, edits), undefined, options)
  muya.setHeadingFoldState(folds)
  muya.editor.compactBlocks.restoreExpandedPaths(expanded)
}

const canActivateImmediately = (file: IFileState): boolean => {
  const muya = editor.value
  if (!muya || usesSourceView(file, sourceCodePreference.value) || file.modeChanging || !isDocPoolEnabled() ||
    editorSearch.value?.isOpen) return false
  return muya.canActivateRetainedDocument({
    id: file.id,
    markdown: file.markdown,
    context: documentContextFor(file.id, file.pathname),
    readOnly: !!file.readOnly
  })
}

const prepareTabActivation: PrepareTabActivation = (file, isPending) =>
  prewarmScheduler?.prepareForActivation(file, isPending)

const composing = ref(false)
// 在选区变化前捕获开始事件，结束时等 Muya 提交文本后再读取选区。
function handleBufferedComposition(event: CompositionEvent): void {
  if (event.target instanceof Element && event.target.closest('input, textarea, select')) return
  composing.value = event.type === 'compositionstart'
  largeViewport.composition(composing.value, event.data)
}

function formatToolbarTarget() {
  const muya = editor.value
  if (!muya || props.suspended || sourceCode.value || largeViewport.hasPassiveScrolledCaret || muya.isReadOnly || muya.editor.isComposing ||
      composing.value || currentFile.value?.id !== renderedDocumentId) return
  return muya
}

const formatToolbarState = computed(() => {
  if (!props.formatToolbarExpanded || !selectionChange.value) return null
  const muya = formatToolbarTarget()
  return muya ? readToolbarState(muya) : null
})

function runFormatToolbarAction(action: ToolbarAction): void {
  const muya = formatToolbarTarget()
  if (!muya) return
  muya.flush()
  applyToolbarAction(muya, action)
}

watch(() => props.formatToolbarExpanded, expanded => {
  if (expanded) editor.value?.hideAllFloatTools()
})

defineExpose({
  retryViewport: () => largeViewport.retryViewport(),
  prewarmTab: (file: IFileState, signal: AbortSignal) => prewarmScheduler?.prioritizePress(file.id, signal),
  canActivateImmediately, prepareTabActivation, applyMediaEdits: editMarkdown, editMarkdown, readMarkdown,
  resolveImage: (image: string | File) => imageAction(image, null),
  composing, formatToolbarState, runFormatToolbarAction,
  canFormatViewportSelection: () => largeViewport.canFormatLocalSelection(),
  requestOutline: (needed: boolean) => { outlineRequested.value = needed },
  isBufferedTabReady: (file: IFileState) => largeViewport.isTabReady(file),
  prewarmBufferedTab: (file: IFileState, signal?: AbortSignal) => largeViewport.prewarmTab(file, signal),
  seekLargeFile: (progress: number, continuingOpen = false) => largeViewport.seek(progress, continuingOpen),
  finishLargeFileSeek: () => largeViewport.finishSeek(),
  scrollLargeFileSource: (position: LargeFileSourceScroll) => largeViewport.onSourceScroll(position),
  rememberLargeFileSelection: (revision: number, anchor: number, focus: number, anchorSticky?: string, focusSticky?: string) =>
    largeViewport.rememberSourceSelection(revision, anchor, focus, anchorSticky, focusSticky),
  editLargeFileSource: (revision: number, markdown: string) => largeViewport.editSource(revision, markdown),
  largeFileKeydown: (event: KeyboardEvent) => largeViewport.keydown(event),
  largeFileBeforeInput: (event: InputEvent) => largeViewport.beforeInput(event),
  largeFileClipboard: (event: ClipboardEvent) => largeViewport.clipboard(event),
  largeFileSelectAll: () => largeViewport.selectAll(),
  largeFilePointerDown: (event: PointerEvent) => largeViewport.pointerDown(event),
  setBufferedSourceAccess: (
    scroller: () => HTMLElement | undefined, pointer: (x: number, y: number) => number | undefined,
    anchor: (offset: number) => LargeFileSourceAnchor | undefined, stopEndFollow: () => void
  ) => {
    bufferedSourceScroller = scroller
    bufferedSourcePointer = pointer
    getBufferedSourceAnchor = anchor
    stopBufferedSourceEndFollow = stopEndFollow
  },
  largeFileComposition: (composing: boolean, text?: string) => largeViewport.composition(composing, text),
  takeLargeFileScrollControl: (wheel = false) => largeViewport.takeScrollControl(wheel),
  undoLargeFile: (redo: boolean) => largeViewport.undo(redo)
})


const showDocumentBackgroundMenu = (event: MouseEvent): void => {
  const tab = currentFile.value
  if (event.defaultPrevented || !tab) return
  const muya = editor.value
  const linked = muya && event.target instanceof Element ? linkedImageAt(muya, event.target) : undefined
  if (linked && !tab.readOnly) {
    event.preventDefault()
    const { id, pathname } = tab
    const current = () => currentFile.value?.id === id && currentFile.value.pathname === pathname &&
      !currentFile.value.readOnly && !sourceCode.value && linked.current()
    const picture = event.target instanceof HTMLImageElement ? event.target : null
    const size = picture?.getBoundingClientRect()
    const scaleMenu = size && size.width && size.height ? [{
      label: t('preferences.editor.layout.formatToolbar.scale'),
      submenu: [50, 75, 125, 150, 200].map(percent => ({
        label: `${percent}%`,
        click: () => {
          if (!current() || !picture?.isConnected || tab.largeFileSaving || tab.bufferedHistoryRebasing) return
          const scaled = (pixels: number) => Math.max(1, Math.round(pixels * percent / 100))
          linked.resize(scaled(size.width), picture.hasAttribute('height') ? scaled(size.height) : undefined)
        }
      }))
    }] : []
    const layout = muya && event.target instanceof Element ? imageLayoutAt(muya, event.target)?.menu : undefined
    popupContextMenu([{ type: 'separator' }, layout ? imageLayoutMenu(layout, current) : null, ...scaleMenu, {
      id: 'embedLinkedImage',
      label: t('embeddedImage.toEmbedded'),
      click: async() => {
        if (!current()) return
        try {
          const data = await embedLinkedImage(linked.src, pathname)
          if (current()) linked.embed(data)
        } catch (error) {
          if (current()) reportImageError(error)
        }
      }
    }], {
      x: event.clientX, y: event.clientY,
      editor: {
        selectionText: document.getSelection()?.toString() ?? '',
        spellcheckerEnabled: spellcheckerEnabled.value,
        copyParagraphNewlines: copyParagraphNewlines.value
      }
    })
    return
  }
  if (!isDocumentBackground(event)) return
  event.preventDefault()
  if (tab.readOnly) {
    showReadingContextMenu({ event })
    return
  }
  popupContextMenu([{ type: 'separator' }, ...getDocumentLocationMenuItems(tab), { type: 'separator' }, props.imageMenuItem], {
    x: event.clientX,
    y: event.clientY,
    editor: {
      selectionText: document.getSelection()?.toString() ?? '',
      spellcheckerEnabled: spellcheckerEnabled.value,
      copyParagraphNewlines: copyParagraphNewlines.value
    }
  })
}
const rowInput = ref<InputNumberInstance | null>(null)

let spellchecker: SpellChecker | null = null
let switchLanguageCommand: SpellcheckerLanguageCommand | null = null
// The engine has no `scroll` event; we listen on the scroll container directly.
let scrollHandler: ((e: Event) => void) | null = null

// Keep engine undo history per tab; the store uses a separate save-tracking history shape.
const engineHistoryByTab = new Map<string, ISerializedHistory>()
// Paths inside a serialized history are only valid for the markdown snapshot it
// was captured from (source edits or a disk reload invalidate them).
const engineHistoryMarkdownByTab = new Map<string, string>()

const rememberEngineHistory = (id: string, history: ISerializedHistory, markdown?: string): void => {
  engineHistoryByTab.set(id, history)
  const fingerprint = markdown ?? tabs.value.find(tab => tab.id === id)?.markdown
  if (typeof fingerprint === 'string') engineHistoryMarkdownByTab.set(id, fingerprint)
}
const forgetEngineHistory = (id: string): void => {
  engineHistoryByTab.delete(id)
  engineHistoryMarkdownByTab.delete(id)
}

const blockViewsByTab = new Map<string, { markdown: string; selection: TSelectionState | null; folds: IHeadingFoldState[]; expanded: string[] }>()

const captureBlockViews = (viewportMarkdown?: string): void => {
  const muya = editor.value
  if (!muya || !renderedDocumentId || !tabs.value.some(tab => tab.id === renderedDocumentId)) return
  const selection = viewportMarkdown !== undefined && !muya.isReadOnly && !largeViewport.hasDocumentRange
    ? muya.getSelectionState() : null
  const folds = muya.domNode.querySelector('.mu-fold-toggle[aria-expanded="false"]') ? muya.getHeadingFoldState() : []
  const expanded = muya.editor.compactBlocks.expandedPaths()
  if (!folds.length && !expanded.length && !selection) {
    blockViewsByTab.delete(renderedDocumentId)
    return
  }
  blockViewsByTab.set(renderedDocumentId, {
    markdown: viewportMarkdown ?? muya.getMarkdown(),
    selection,
    folds,
    expanded
  })
}

// Capture the WYSIWYG caret before source mode moves DOM focus into CodeMirror.
let preSourceModeSelection: TSelectionState | null = null

// Track save state by content with monotonic IDs; undo depth is reused for different documents.
const syntheticHistoryByTab = new Map<string, SyntheticHistory>()
const getSyntheticHistory = (id: string, baselineContent: string): SyntheticHistory => {
  let tracker = syntheticHistoryByTab.get(id)
  if (!tracker) {
    tracker = new SyntheticHistory(baselineContent)
    syntheticHistoryByTab.set(id, tracker)
  }
  return tracker
}
// Re-baseline a tab's id allocator to the given content (id 0). Called after
// `setContent` reloads the document so the freshly loaded content is clean.
const resetSyntheticHistory = (id: string, baselineContent: string): void => {
  syntheticHistoryByTab.set(id, new SyntheticHistory(baselineContent))
}
const makeSyntheticHistory = (id: string, content: string): IFileHistoryLike => {
  return getSyntheticHistory(id, content).build(content)
}
// Tab IDs are session-unique; prune closed tabs so per-tab maps and retained sessions cannot grow indefinitely.
const knownTabIds = new Set<string>()
const pruneClosedTabState = (liveTabIds: Set<string>): void => {
  pruneSourceHistory(liveTabIds)
  for (const id of knownTabIds) {
    if (!liveTabIds.has(id)) {
      editor.value?.evictDocument(id)
      knownTabIds.delete(id)
    }
  }
  for (const id of liveTabIds) knownTabIds.add(id)
  for (const id of engineHistoryByTab.keys()) {
    if (!liveTabIds.has(id)) forgetEngineHistory(id)
  }
  for (const id of syntheticHistoryByTab.keys()) {
    if (!liveTabIds.has(id)) syntheticHistoryByTab.delete(id)
  }
  for (const id of blockViewsByTab.keys()) {
    if (!liveTabIds.has(id)) blockViewsByTab.delete(id)
  }
}

const handleBackgroundFileReloaded = (tabId: unknown): void => {
  if (typeof tabId !== 'string' || !tabId) return
  largeViewport.invalidateBackgroundTab(tabId)
  editor.value?.evictDocument(tabId)
  forgetEngineHistory(tabId)
  syntheticHistoryByTab.delete(tabId)
  blockViewsByTab.delete(tabId)
}

watch(() => tabs.value.map(tab => [tab.id, tab.pathname ?? ''] as const), (paths, previous) => {
  const oldPaths = new Map(previous)
  for (const [id, pathname] of paths) {
    if (oldPaths.has(id) && oldPaths.get(id) !== pathname) {
      editor.value?.updateDocumentContext(documentContextFor(id, pathname), (evictedId, history) => {
        rememberEngineHistory(evictedId, history)
      })
    }
  }
}, { flush: 'post' })

// Adapt engine blockName to the functionType expected by desktop menu state.
const CONTAINER_FUNCTION_TYPE: Record<string, string> = {
  'code-block': 'fencecode',
  frontmatter: 'frontmatter',
  table: 'table',
  'html-block': 'html',
  'math-block': 'multiplemath',
  diagram: 'diagram'
}

// Desktop menus still use start/end spans; object selections only supply their ancestry.
const adaptSelectionChange = ({ selection }: ISelectionChangePayload) => {
  const text = selection?.kind === SelectionType.TEXT ? selection : null
  const {
    anchorBlock,
    focusBlock,
    anchorBlockInfo: anchorInfo,
    focusBlockInfo: focusInfo
  } = text?.context ?? {}
  const rawAffiliation = selection?.context.affiliation ?? []
  const affiliation = rawAffiliation.map((entry) => {
    const functionType =
      entry.type === 'pre' || entry.type === 'figure'
        ? CONTAINER_FUNCTION_TYPE[entry.blockName]
        : undefined
    if (!functionType) {
      return {
        ...entry
      }
    }
    return {
      ...entry,
      functionType
    }
  })
  return {
    start: {
      key: text?.anchor.path.join('/') ?? '',
      offset: text?.anchor.offset ?? 0,
      block: {
        text: anchorBlock?.text,
        functionType: anchorInfo?.functionType
      },
      type: anchorInfo?.type
    },
    end: {
      key: text?.focus.path.join('/') ?? '',
      offset: text?.focus.offset ?? 0,
      block: {
        text: focusBlock?.text,
        functionType: focusInfo?.functionType
      },
      type: focusInfo?.type
    },
    affiliation
  }
}

// Native drag notifications are coalesced by the engine to one per frame.
const setSelectionWordCountFromText = (selectedText: string) => {
  const hasSelection = selectedText.trim().length > 0
  if (!hasSelection && editorStore.selectionWordCount == null) return

  editorStore.SET_SELECTION_WORD_COUNT(hasSelection && currentFile.value ? documentVideos(currentFile.value.id).wordCount(selectedText) : null)
}

// Watch tab IDs to prune history maps only when tabs are added or closed.
watch(
  () => tabs.value.map((t) => t.id),
  (ids) => {
    pruneClosedTabState(new Set(ids))
  }
)

watch(typewriter, (value) => {
  if (value) {
    scrollToCursor()
  }
})

watch(focus, (value) => {
  if (editor.value) {
    editor.value.setFocusMode(value)
  }
})

// In source-code mode the Paragraph and Format menus operate on the hidden
// WYSIWYG engine, so grey them out. On return to WYSIWYG, re-apply the menu
// state for the CURRENT cursor context (a code block/table still disables some
// items) rather than blanket-enabling everything (#3531).
watch(sourceCode, (isSource) => {
  const windowId = window.marktext?.env?.windowId ?? -1
  if (isSource) {
    window.electron.ipcRenderer.send('mt::set-editor-format-menus-enabled', windowId, false)
    return
  }
  nextTick(() => {
    if (selectionChange.value) {
      pushSelectionMenuState(selectionChange.value as ISelectionChangePayload)
    } else {
      window.electron.ipcRenderer.send('mt::set-editor-format-menus-enabled', windowId, true)
    }
  })
})

// nextTick: the rebuilt headings have to be in the DOM before we pair them up.
watch(
  () => editorStore.listToc,
  () => {
    nextTick(rebuildHeadingCache)
  }
)

watch(fontSize, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ fontSize: value })
  }
})

watch(lineHeight, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ lineHeight: value })
  }
})

watch(editorFontFamily, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ editorFontFamily: resolveEditorFont(value) })
  }
})

watch(preferLooseListItem, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({
      preferLooseListItem: value
    })
  }
})

watch(tabSize, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ tabSize: value })
  }
})

watch([theme, mermaidLightTheme, mermaidDarkTheme], () => {
  if (!editor.value) return
  const dark = isDarkThemeId(theme.value)
  const mermaidTheme = resolveMermaidTheme(
    theme.value,
    mermaidLightTheme.value,
    mermaidDarkTheme.value
  )
  const vegaTheme = dark ? 'dark' : 'latimes'
  const options = editor.value.options
  if (mermaidTheme === options.mermaidTheme && vegaTheme === options.vegaTheme) return
  editor.value.setOptions({ mermaidTheme, vegaTheme }, true)
})

watch(sequenceTheme, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ sequenceTheme: toSequenceTheme(value) }, true)
  }
})

watch(
  () => preferencesStore.plantumlServer,
  (value, oldValue) => {
    if (value !== oldValue && editor.value) {
      editor.value.setOptions({ plantumlServer: value }, true)
    }
  }
)

watch(listIndentation, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setListIndentation(value)
  }
})

watch(frontmatterType, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ frontmatterType: value })
  }
})

// `setOptions(..., true)` re-renders headings in place without emitting
// `json-change`, so nothing else refreshes the outline after a toggle.
const applyOutlineAffectingOption = (options: Partial<IMuyaOptions>): void => {
  const muya = editor.value
  if (!muya) return
  muya.setOptions(options, true)
  largeViewport.invalidateTabOutlines()
  if (largeViewport.active && !largeViewport.viewportComplete) largeViewport.refreshOutline()
  else editorStore.REFRESH_TOC(muya.getTOC())
}

watch(cjkEmphasis, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ cjkEmphasis: value })
})

watch(superSubScript, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ superSubScript: value })
})

watch(footnote, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ footnote: value })
})

watch(texMathDollars, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ texMathDollars: value })
})

watch(isHtmlEnabled, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ disableHtml: !value }, true)
  }
})

watch(texMathGfm, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ texMathGfm: value })
})

watch(texMathSingleBackslash, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ texMathSingleBackslash: value })
})

watch(texMathDoubleBackslash, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ texMathDoubleBackslash: value })
})

watch(fancyLists, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ fancyLists: value })
})

watch(highlightSyntax, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ highlightSyntax: value })
})

watch(inlineDiff, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ inlineDiff: value })
})

watch(githubAlerts, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ githubAlerts: value })
})

watch(multilineBlockquote, (value, oldValue) => {
  if (value !== oldValue) applyOutlineAffectingOption({ multilineBlockquote: value })
})

watch(softNewlineAsSpace, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ softNewlineAsSpace: value }, true)
  }
})

watch(selectAllBehavior, value => {
  editor.value?.setOptions({ selectAllBehavior: value })
})

watch(copyParagraphNewlines, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ copyParagraphNewlines: value }, false)
  }
})

watch(hideQuickInsertHint, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ hideQuickInsertHint: value })
  }
})

const effectiveEditorWidth = computed(() => resolveEditorWidth(editorLineWidth.value, centerContent.value))
watch(effectiveEditorWidth, (value) => {
  setEditorWidth(value)
}, { immediate: true })

watch([compactMode, compactImageMaxHeight, compactVideoMaxHeight, compactCodeMaxLines], ([enabled, imageHeight, videoHeight, lines]) => {
  editor.value?.setOptions({
    compactMode: enabled,
    compactImageMaxHeight: imageHeight,
    compactVideoMaxHeight: videoHeight,
    compactCodeMaxLines: lines
  })
})

watch(wrapCodeBlocks, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ wrapCodeBlocks: value })
  }
})

watch(autoPairBracket, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ autoPairBracket: value })
  }
})

watch(autoPairMarkdownSyntax, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ autoPairMarkdownSyntax: value })
  }
})

watch(autoPairQuote, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ autoPairQuote: value })
  }
})

watch(trimUnnecessaryCodeBlockEmptyLines, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ trimUnnecessaryCodeBlockEmptyLines: value })
  }
})

watch(bulletListMarker, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ bulletListMarker: value })
  }
})

watch(orderListDelimiter, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ orderListDelimiter: value })
  }
})

watch(hideLinkPopup, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ hideLinkPopup: value })
  }
})

watch(autoCheck, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ autoCheck: value })
  }
})

watch(codeFontSize, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ codeFontSize: value })
    // Source-mode CodeMirror is a separate surface muya doesn't own.
    addCommonStyle({
      codeFontSize: value,
      codeFontFamily: codeFontFamily.value,
      hideScrollbar: hideScrollbar.value
    })
  }
})

watch(codeBlockLineNumbers, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ codeBlockLineNumbers: value }, true)
  }
})

watch(codeFontFamily, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    editor.value.setOptions({ codeFontFamily: resolveCodeFont(value) })
    // Source-mode CodeMirror is a separate surface muya doesn't own.
    addCommonStyle({
      codeFontSize: codeFontSize.value,
      codeFontFamily: value,
      hideScrollbar: hideScrollbar.value
    })
  }
})

watch(hideScrollbar, (value, oldValue) => {
  if (value !== oldValue) {
    addCommonStyle({
      codeFontSize: codeFontSize.value,
      codeFontFamily: codeFontFamily.value,
      hideScrollbar: value
    })
  }
})

watch(spellcheckerEnabled, (value, oldValue) => {
  if (value === oldValue) return

  editor.value?.setOptions({ spellcheckEnabled: value })

  if (value) {
    spellchecker?.activateSpellchecker(spellcheckerLanguage.value)
  } else {
    spellchecker?.deactivateSpellchecker()
  }
})

watch(spellcheckerNoUnderline, (value, oldValue) => {
  if (value !== oldValue && editor.value) {
    // Hide only the spelling squiggle; the native checker (and its right-click
    // suggestions) stays controlled by `spellcheckerEnabled`.
    editor.value.setOptions({ spellcheckHideMarks: value })
  }
})

watch(spellcheckerLanguage, (value, oldValue) => {
  if (value !== oldValue && spellchecker) {
    spellchecker.lang = value
  }
})

watch(currentFile, (value, oldValue) => {
  if (value && value !== oldValue) {
    if (editor.value) {
      editor.value.hideAllFloatTools()
    }
    mediaViewer.value?.close()
  }
})

const isRenderedViewportHidden = computed(() => props.suspended || sourceCode.value)

watch(isRenderedViewportHidden, (hidden) => {
  if (hidden) editor.value?.setViewportSuspended(true)
}, { flush: 'sync' })

watch(() => [isRenderedViewportHidden.value, currentFile.value?.id] as const, ([hidden]) => {
  const file = currentFile.value
  if (!hidden && file?.id === renderedDocumentId) {
    editor.value?.setViewportSuspended(false)
  }
}, { flush: 'post' })

watch(
  () => props.suspended,
  (isSuspended) => {
    const muya = editor.value
    if (!muya) return
    if (isSuspended) {
      muya.hideAllFloatTools()
      mediaViewer.value?.close()
      if (muya.hasFocus()) muya.domNode.blur()
      return
    }
  }
)

watch(
  sourceCode,
  (value, oldValue) => {
    if (largeViewport.active) {
      editor.value?.flush()
      editor.value?.hideAllFloatTools()
      largeViewport.setSourceMode(value)
      return
    }
    if (value && value !== oldValue) {
      if (editor.value?.isReadOnly) return
      mediaViewer.value?.close()
      if (editor.value) {
        editor.value.hideAllFloatTools()
        // Flush the engine's queued rAF-batch ops into the tab before
        // sourceCode.vue mounts and snapshots `currentFile.markdown` — an edit
        // made in the same frame as the mode switch (e.g. a task-checkbox
        // click) would otherwise be missing from the snapshot, and the swap
        // back out of source mode cancels the scheduled flush, dropping the
        // edit permanently. Same guard as saving (#3803) and tab switch
        // (#2938).
        editor.value.flush()
        // Save a source-markdown cursor before the source view mounts and moves focus.
        if (currentFile.value) {
          currentFile.value.muyaIndexCursor = editor.value.getCursorOffset() ?? null
        }
        // Capture the block-key caret too (same fresh selection getCursorOffset
        // reads) so the post-handoff undo can restore it — see
        // `preSourceModeSelection`.
        preSourceModeSelection = editor.value.getSelection()
      }
    }
  },
  { flush: 'sync' }
)

watch(
  [() => currentFile.value?.id, () => currentFile.value?.readOnly],
  ([id, value], [previousId]) => {
    if (props.suspended) return
    // Same-tab read-only toggles apply immediately; cross-tab switches apply readOnly in handleFileChange
    // so the outgoing document is never repainted before replacement.
    if (id && id === previousId) {
      editor.value?.setReadOnly(!!value)
    }
  },
  { flush: 'sync' }
)

// Engine links may have no usable href (#4356).
const jumpClick = (linkInfo: { href?: string | null } | null) => {
  if (!linkInfo) return
  const { href } = linkInfo
  editorStore.FORMAT_LINK_CLICK({ data: { href: href ?? null }, dirname: window.DIRNAME })
}

interface ImagePathSuggestion {
  type: 'directory' | 'file' | string
  file: string
  [key: string]: unknown
}

const imagePathAutoComplete = async (src: string) => {
  const files = (await editorStore.ASK_FOR_IMAGE_AUTO_PATH(src)) as unknown as ImagePathSuggestion[]
  return files.map((f) => {
    const iconClass = f.type === 'directory' ? 'icon-folder' : 'icon-image'
    return Object.assign(f, { iconClass, text: f.file + (f.type === 'directory' ? '/' : '') })
  })
}

const imageAction = async (
  image: string | File,
  id: string | null,
  alt: string = ''
): Promise<string> => {
  if (!currentFile.value) return ''
  const { filename, pathname: currentPathname } = currentFile.value
  if (imageInsertAction.value === 'embed') {
    const src = await embedImage(image, currentPathname)
    if (id && sourceCode.value) bus.emit('image-action', { id, result: src, alt })
    return src
  }

  // A pasted screenshot / bitmap clipboard comes in as a `data:` URL string
  // rather than a file path. `moveImageToFolder` and `uploadImage` treat any
  // string as a local path, which would silently keep the base64 inline — so
  // normalize it back into a `File` up front and let the branches below handle
  // it as binary.
  if (typeof image === 'string' && image.startsWith('data:')) {
    const file = dataURLToFile(image)
    if (file) image = file
  }

  const isTabSavedOnDisk = !!currentPathname && !currentFile.value.isPendingCreation
  let relativeBasePath: string | null = isTabSavedOnDisk
    ? window.path.dirname(currentPathname)
    : null
  if (isTabSavedOnDisk && imageRelativeDirectoryBase.value !== 'file') {
    const rootPath = projectStore.ROOT_BASE(currentPathname)
    if (rootPath && window.fileUtils.isChildOfDirectory(rootPath, currentPathname)) {
      relativeBasePath = rootPath
    }
  }

  const getResolvedImagePath = (imagePath: string) => {
    const replacement = isTabSavedOnDisk
      ? filename.replace(/\.[^/.]+$/, '')
      : ''
    return imagePath.replace(/\${filename}/g, replacement)
  }

  const resolvedGlobalImageFolderPath = getResolvedImagePath(imageFolderPath.value)
  const resolvedImageRelativeDirectoryName = getResolvedImagePath(imageRelativeDirectoryName.value)
  const resolvedImageRelativeFullDirectoryPath = relativeBasePath
    ? window.path.join(relativeBasePath, resolvedImageRelativeDirectoryName)
    : null
  let destImagePath = ''
  switch (imageInsertAction.value) {
    case 'upload': {
      try {
        destImagePath = (await uploadImage(
          currentPathname,
          image,
          preferencesStore.$state as unknown as import('@/util/fileSystem').UploadImagePreferences
        )) as string
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        void notice.notify({
          title: 'Upload Image',
          type: 'warning',
          message: escapeHtml(detail)
        })
        destImagePath = (await moveImageToFolder(
          currentPathname,
          image,
          resolvedGlobalImageFolderPath
        )) as string
      }
      break
    }
    case 'folder': {
      if (isTabSavedOnDisk && imagePreferRelativeDirectory.value) {
        // `image` may be a path string (paste/drag/image-selector) — pass
        // `currentPathname` so moveImageToFolder can resolve relative paths
        // via `path.dirname(pathname)` instead of crashing on `dirname(null)`.
        destImagePath = (await moveImageToFolder(
          currentPathname,
          image,
          resolvedImageRelativeFullDirectoryPath as string,
          true,
          currentPathname
        )) as string
      } else {
        destImagePath = (await moveImageToFolder(
          currentPathname,
          image,
          resolvedGlobalImageFolderPath
        )) as string
      }
      break
    }
    case 'path': {
      if (typeof image === 'string') {
        destImagePath = image
      } else {

        if (isTabSavedOnDisk && imagePreferRelativeDirectory.value) {
          destImagePath = (await moveImageToFolder(
            null as unknown as string,
            image,
            resolvedImageRelativeFullDirectoryPath as string,
            true,
            currentPathname
          )) as string
        } else {
          destImagePath = (await moveImageToFolder(
            currentPathname,
            image,
            resolvedGlobalImageFolderPath
          )) as string
        }
      }
      break
    }
  }

  if (id && sourceCode.value) {
    bus.emit('image-action', {
      id,
      result: destImagePath,
      alt
    })
  }
  return destImagePath
}

// Adapt the engine's `imageAction` contract (`{ src, alt, title }`) to the
// desktop's `imageAction(image, id, alt)`. The engine handles a single inline
// image edit (no `id` round-trip / source-mode bus event), so we pass `null`
// for `id`.
const muyaImageAction = (state: { src: string; alt?: string; title?: string }): Promise<string> =>
  imageAction(state.src, null, state.alt ?? '')

const imagePathPicker = () => {
  return editorStore.ASK_FOR_IMAGE_PATH()
}

const switchSpellcheckLanguage = (languageCode: unknown) => {
  // This method is also called from bus, so validate state before continuing.
  if (!spellchecker?.isEnabled) {
    throw new Error(t('editor.spellcheck.disabledError'))
  }

  const lang = languageCode as string

  spellchecker
    .switchLanguage(lang)
    .then((switched: boolean) => {
      if (!switched) {
        notice.notify({
          title: t('editor.spellcheck.title'),
          type: 'warning',
          message: t('editor.spellcheck.languageMissing', { languageCode: lang })
        })
      }
    })
    .catch((error: unknown) => {
      log.error(t('editor.spellcheck.errorSwitchingLanguage', { languageCode: lang }))
      log.error(error)

      const errMsg = (error as { message?: string } | null | undefined)?.message ?? String(error)
      notice.notify({
        title: t('editor.spellcheck.title'),
        type: 'error',
        message: t('editor.spellcheck.switchError', {
          languageCode: lang,
          error: errMsg
        })
      })
    })
}

const handleInvalidateImageCache = () => {
  if (editor.value) {
    editor.value.invalidateImageCache()
  }
}

const openSpellcheckerLanguageCommand = () => {
  if (!isMac) {
    bus.emit('show-command-palette', switchLanguageCommand)
  }
}

const replaceMisspelling = (payload: unknown) => {
  if (props.suspended || largeViewport.hasPassiveScrolledCaret) return
  const { word, replacement } = payload as { word: string; replacement: string }
  if (editor.value) {
    editor.value.replaceCurrentWordInlineUnsafe(word, replacement)
  }
}

const handleUndo = () => {
  if (props.suspended || sourceCode.value) {
    return
  }

  if (largeViewport.active) {
    largeViewport.undo()
  } else if (editor.value) {
    editor.value.undo()
  }
}

const handleRedo = () => {
  if (props.suspended || sourceCode.value) {
    return
  }

  if (largeViewport.active) {
    largeViewport.undo(true)
  } else if (editor.value) {
    editor.value.redo()
  }
}

const handleSelectAll = () => {
  if (isRenderedViewportHidden.value) return

  const focused = document.activeElement
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    focused.select()
    return
  }

  const muya = editor.value
  if (!muya) return
  // A loaded tab can be visible before any control has taken focus.
  const documentHasNoFocusedControl = focused === document.body &&
    renderedDocumentId === currentFile.value?.id && !muya.domNode.closest('[inert]')
  if (muya.hasFocus() || documentHasNoFocusedControl) largeViewport.selectAll()
}

// Rich copy sets text/html and text/plain; HTML copy puts source only in text/plain.
const COPY_PASTE_METHOD_MAP: Record<
  string,
  'copyWithAlternateNewlines' | 'copyAsRich' | 'copyAsHtml' | 'pasteAsPlainText'
> = {
  copyAlternateNewlines: 'copyWithAlternateNewlines',
  copyAsRich: 'copyAsRich',
  copyAsHtml: 'copyAsHtml',
  pasteAsPlainText: 'pasteAsPlainText'
}
const handleCopyPaste = (type: unknown) => {
  if (props.suspended || largeViewport.hasPassiveScrolledCaret) return
  if (type === 'copyAlternateNewlines' && sourceCode.value) return
  const method = COPY_PASTE_METHOD_MAP[type as string]
  if (!editor.value || !method) return
  if (method !== 'pasteAsPlainText' && largeViewport.hasDocumentRange) {
    showDocumentWarning(t('menu.edit.copy'), t('largeFile.formattedCopyLimit'))
    return
  }
  void editor.value[method]()
}

const insertImage = (src: unknown) => {
  if (!props.suspended && !sourceCode.value && !largeViewport.hasPassiveScrolledCaret) {
    editor.value && editor.value.insertImage({ src: src as string })
  }
}

// muya's search/replace/find return the live Search instance (circular:
// Search -> muya -> ... -> ScrollPage) and each match carries a live `block`
// reference. The store deep-clones (JSON.stringify) its payload, so extract
// only the plain { index, matches, value } the search UI needs.
const toSearchMatches = (result: unknown) => {
  const r = (result ?? {}) as {
    index?: number
    value?: string
    matches?: Array<{ start: number; end: number; match: string }>
  }
  return {
    index: r.index ?? -1,
    matches: (r.matches ?? []).map((m) => ({ start: m.start, end: m.end, match: m.match })),
    value: r.value ?? ''
  }
}

let updatingSearchSelection = false
let activeSearch: { id: string; value: string; opt?: ISearchOption; buffered: boolean } | undefined

function restoreViewportHighlights(muya: Muya, id: string) {
  if (!activeSearch?.value || activeSearch.id !== id || currentFile.value?.id !== id) return
  const { value, opt, buffered } = activeSearch
  // A slice boundary isn't a real line boundary. Only the full-document scanner can resolve regex matches.
  if (buffered && (opt?.isRegexp || documentSearch.value?.error)) return
  updateSearchSelection(() => muya.search(value, { ...opt, selectHighlight: false }))
}

const updateSearchSelection = (operation: () => unknown): void => {
  updatingSearchSelection = true
  try {
    editorStore.SEARCH(toSearchMatches(operation()))
  } finally {
    updatingSearchSelection = false
  }
}

const getViewportSelection = () => {
  if (!currentFile.value || props.suspended) return ''
  return largeViewport.selectionForFind(currentFile.value.id)
}

const handleSearch = (payload: unknown) => {
  if (props.suspended || !editor.value) return
  const muya = editor.value
  const { value, opt } = payload as { value: string; opt?: ISearchOption }
  const buffered = useDocumentSearch.value && largeViewport.active
  const id = currentFile.value?.id
  bufferedFindId.value = buffered && value ? id : undefined
  activeSearch = id ? { id, value, opt, buffered } : undefined
  if (buffered) {
    if (!sourceCode.value) updateSearchSelection(() => muya.search(opt?.isRegexp ? '' : value, { ...opt, selectHighlight: false }))
    largeViewport.findDocument({
      query: value, caseSensitive: !!opt?.isCaseSensitive, wholeWord: !!opt?.isWholeWord, regexp: !!opt?.isRegexp
    }, opt?.selectHighlight === true)
    return
  }
  largeViewport.cancelFind()
  updateSearchSelection(() => muya.search(value, opt))
  if (opt?.selectHighlight) scrollToSearchResult()
}

const handleSearchVisibility = (visible: unknown) => {
  if (props.suspended || !editor.value) return
  const muya = editor.value
  if (visible === false) {
    bufferedFindId.value = undefined
    activeSearch = undefined
    largeViewport.cancelFind()
    largeViewport.cancelDocumentEdit()
  }
  updateSearchSelection(() => muya.setSearchVisible(visible === true))
  if (visible === false && !sourceCode.value && document.activeElement?.closest('.search-bar')) {
    editor.value.domNode.focus({ preventScroll: true })
  }
}

const focusSearchEditor = () => {
  if (props.suspended) return
  const muya = editor.value
  if (!muya) return
  const selection = muya.getSelectionState()
  muya.domNode.focus({ preventScroll: true })
  if (selection) muya.setSelection(selection)
}

const handReplace = (payload: unknown) => {
  if (props.suspended || !editor.value) return
  const muya = editor.value
  const { value, opt, query } = payload as { value: string; opt?: IReplaceOption; query?: string }
  if (opt?.isSingle && useDocumentSearch.value && largeViewport.active) {
    void largeViewport.replaceSearchMatch(value)
    return
  }
  if (opt?.isSingle === false && largeViewport.active && useDocumentSearch.value && query) {
    void largeViewport.replaceAll(query, value, !!opt.isCaseSensitive, !!opt.isWholeWord, !!opt.isRegexp).then(changed => {
      if (changed && editor.value === muya && !sourceCode.value && muya.editor.searchModule.value === query)
        updateSearchSelection(() => muya.search(query, opt))
    })
    return
  }
  updateSearchSelection(() => muya.replace(value, { ...opt, fromSelection: true }))
  nextTick(scrollToSearchResult)
}

const handleFindAction = (action: unknown) => {
  if (props.suspended || !editor.value) return
  if (action !== 'previous' && action !== 'next') return
  const muya = editor.value
  if (useDocumentSearch.value && largeViewport.active) {
    largeViewport.navigateFind(action)
    return
  }
  updateSearchSelection(() => muya.find(action))
  if (muya.editor.searchModule.matches.length) nextTick(scrollToSearchResult)
}

const jumpToSearchMatch = (index: number) => {
  const muya = editor.value
  if (props.suspended || !muya) return
  if (useDocumentSearch.value && largeViewport.active) {
    largeViewport.jumpToFindMatch(index)
    return
  }
  updateSearchSelection(() => muya.editor.searchModule.selectMatch(index))
  nextTick(scrollToSearchResult)
}

const handleUploadedImage = (url: unknown, deletionUrl?: unknown) => {
  if (props.suspended) return
  insertImage(url)
  editorStore.SHOW_IMAGE_DELETION_URL(deletionUrl as string)
}

// The engine DOM node owns scrolling as well as contenteditable.
const getScrollContainer = (): HTMLElement | null =>
  (editor.value?.domNode as HTMLElement | undefined) ?? null

const revealCodeCaret = (viewport: HTMLElement, caret: Pick<DOMRect, 'top' | 'bottom'>): number => {
  const top = viewport.getBoundingClientRect().top + viewport.clientTop
  const bottom = top + viewport.clientHeight
  const previous = viewport.scrollTop
  if (caret.top < top) {
    viewport.scrollTop += caret.top - top
  } else if (caret.bottom > bottom) {
    viewport.scrollTop += caret.bottom - bottom
  }
  // Document scrolling uses the caret position after the inner scrollbar has moved.
  return caret.top - (viewport.scrollTop - previous)
}

// Viewport-relative caret position for scrolling outside selection-change events.
const getCursorY = (): number | null => {
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount) return null
  const range = sel.getRangeAt(0).cloneRange()
  let rects = range.getClientRects()
  if (rects.length === 0 && range.startContainer) {
    const parent =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement
    rects = parent ? parent.getClientRects() : rects
  }
  // Match Muya's caret geometry at soft wraps (#3510).
  return rects.length ? rects[range.collapsed ? rects.length - 1 : 0].y : null
}

// Only the slug-to-element pairing is cached. Positions are not: typing body
// text moves every later heading without changing the TOC, so a stored offset
// is stale within a keystroke and the highlight lands a section ahead.
interface CachedHeading extends HeadingPosition {
  el: HTMLElement
}

let headingElementCache: CachedHeading[] = []

const rebuildHeadingCache = (): void => {
  const container = getScrollContainer()
  if (!container || editorStore.listToc.length === 0) {
    headingElementCache = []
    return
  }
  const headingEls = container.querySelectorAll(TOP_LEVEL_HEADINGS_SELECTOR)
  headingElementCache = editorStore.listToc
    .map((item, index) => {
      const el = headingEls[index] as HTMLElement | undefined
      if (!el || typeof item.slug !== 'string') return null
      return {
        slug: item.slug,
        el,
        get top() {
          if (el.getClientRects().length === 0) return null
          // Fractional caret positions must be compared with unrounded heading positions.
          return el.getBoundingClientRect().top
        }
      }
    })
    .filter((entry): entry is CachedHeading => entry != null)
}

const updateActiveHeading = (viewportY: number): void => {
  if (largeViewport.active && !largeViewport.viewportComplete) {
    largeViewport.updateOutlineHighlight(viewportY)
    return
  }
  // Locale and view restoration replace the whole block tree without a content-change event.
  if (editor.value && headingElementCache.length > 0 && !headingElementCache[0].el.isConnected) {
    editorStore.REFRESH_TOC(editor.value.getTOC())
    rebuildHeadingCache()
  }
  if (headingElementCache.length === 0) return
  editorStore.SET_ACTIVE_HEADING(findActiveHeadingSlug(headingElementCache, viewportY))
}

let revealingAnchor = false

let pendingScrollFrame: number | undefined
function cancelScrollRestore(): void {
  if (pendingScrollFrame !== undefined) cancelAnimationFrame(pendingScrollFrame)
  pendingScrollFrame = undefined
}
watch(() => currentFile.value?.id, cancelScrollRestore, { flush: 'sync' })

const scrollToCursor = (duration = 300) => {
  nextTick(() => {
    if (revealingAnchor || largeViewport.hasPassiveScrolledCaret) return
    const container = getScrollContainer()
    if (!container) return
    const y = getCursorY()
    if (y == null) return
    animatedScrollTo(container, container.scrollTop + y - STANDAR_Y, duration)
  })
}

const scrollToCords = (y: number, alreadyAtTop = false) => {
  cancelScrollRestore()
  const container = getScrollContainer()
  if (!container) return
  container.style.visibility = 'visible'
  container.style.pointerEvents = 'auto'
  if (revealingAnchor || (alreadyAtTop && y === 0)) return

  // Apply scrollTop synchronously so the first painted frame lands at the saved offset.
  container.scrollTop = y
  if (y > 0 && container.scrollTop < y - 1) {
    // Temporarily pad partially rendered documents (e.g. un-decoded images) so saved offsets are not clamped.
    const maxScrollHeight = container.scrollHeight - container.clientHeight
    if (y > maxScrollHeight) {
      const editorId = container.firstElementChild as HTMLElement | null
      if (editorId) {
        editorId.style.paddingBottom = `${y - maxScrollHeight + 100}px`
        resizeObserverForEditor.observe(editorId)
      }
      container.scrollTop = y
    }
    pendingScrollFrame = requestAnimationFrame(() => {
      pendingScrollFrame = undefined
      if (!revealingAnchor && container.isConnected) container.scrollTop = y
    })
  }
}

const revealAnchor = (container: HTMLElement, top: number) => {
  // A tab's deferred caret/viewport restoration must not cancel its link destination.
  revealingAnchor = true
  animatedScrollTo(container, top, 300, () => { revealingAnchor = false })
}

const scrollToSearchResult = () => {
  const container = getScrollContainer()
  if (!container) return
  revealingAnchor = false
  // A rapid find command supersedes any pending caret or navigation animation.
  animatedScrollTo(container, container.scrollTop, 0)
  const highlight = container.querySelector('.mu-highlight')
  if (!highlight) {
    scrollToCursor(0)
    return
  }
  editor.value?.completeEstimatedLayout()
  const bounds = container.getBoundingClientRect()
  const match = highlight.getBoundingClientRect()
  const bar = document.querySelector('.search-bar')?.getBoundingClientRect()
  const top = Math.max(bounds.top + 20, (bar?.bottom ?? bounds.top) + 16)
  const bottom = bounds.bottom - 20
  if (match.top < top || match.bottom > bottom) {
    const targetY = Math.min(STANDAR_Y, (top + bottom) / 2)
    animatedScrollTo(container, container.scrollTop + match.top - targetY, 0)
  }
}

/** Resolve TOC slugs against top-level headings in document order. */
const scrollToHeader = (slug: unknown) => {
  if (props.suspended) return
  if (largeViewport.active && typeof slug === 'string' && slug.startsWith('buffered-')) {
    void largeViewport.revealOutlineHeading(slug)
    return
  }
  if (sourceCode.value) return
  const container = getScrollContainer()
  if (!container) return
  const heading = resolveTocHeadingElement(container, editorStore.listToc, slug)
  if (!heading) return
  editor.value?.completeEstimatedLayout()
  editor.value?.revealElement(heading)
  revealAnchor(container, getTocHeadingScrollTop(container, heading))
}

const scrollToBufferedAnchor = (anchor: unknown): void => {
  if (!props.suspended && typeof anchor === 'string') largeViewport.revealOutlineAnchor(anchor)
}

// Custom anchors are resolved separately from heading slugs.
const scrollToAnchorElement = (element: unknown) => {
  if (props.suspended) return
  if (element instanceof Element) {
    editor.value?.completeEstimatedLayout()
    editor.value?.revealElement(element)
    const container = getScrollContainer()
    if (container) revealAnchor(container, container.scrollTop + element.getBoundingClientRect().y - STANDAR_Y)
  }
}

interface ExportOptions extends PdfCssOptions {
  type: string
  header?: unknown
  footer?: unknown
  headerFooterStyled?: unknown
  htmlTitle?: string
  tocTitle?: string
  tocIncludeTopHeading?: boolean
  pageSize?: string
  pageSizeWidth?: number
  pageSizeHeight?: number
  isLandscape?: boolean
  [key: string]: unknown
}

const handleExport = async (options: unknown) => {
  if (props.suspended) return
  const opts = options as ExportOptions
  const { type, headerFooterStyled, htmlTitle } = opts

  if (!/^(?:pdf|print|styledHtml)$/.test(type)) {
    throw new Error(`Invalid type to export: "${type}".`)
  }

  const muya = editor.value
  const file = currentFile.value
  if (!muya || !file) return

  const editorTheme = type === 'pdf' && (!opts.theme || opts.theme === 'default')
    ? capturePdfEditorTheme(!editorFontFamily.value || editorFontFamily.value === 'Open Sans')
    : undefined
  editorStore.flushActiveEditor()
  const document = { filename: file.filename, pathname: file.pathname, title: editorStore.documentTitle }
  const current = () => !props.suspended && currentFile.value?.id === file.id && currentFile.value?.pathname === document.pathname
  const dir = props.textDirection
  const draft = file?.largeFileEdits
  if (type === 'pdf' && file && draft !== undefined) {
    const { pageSize, pageSizeWidth, pageSizeHeight, isLandscape } = opts
    const extraCss = await getCssForOptions(opts, !!editorTheme)
    if (!current()) return
    const {
      cjkEmphasis, superSubScript, footnote, texMathGfm, texMathDollars, texMathSingleBackslash, texMathDoubleBackslash,
      highlightSyntax, inlineDiff, multilineBlockquote, githubAlerts, fancyLists, softNewlineAsSpace, codeFontFamily,
      sequenceTheme, plantumlServer, mermaidTheme, vegaTheme, fontSize, lineHeight, editorFontFamily, codeFontSize
    } = muya.options
    editorStore.EXPORT({
      type, pageOptions: { pageSize, pageSizeWidth, pageSizeHeight, isLandscape },
      bufferedPdf: {
        documentId: file.id, draft,
        options: {
          printOptimization: true, extraCss, editorTheme, dir: props.textDirection,
          tocOptions: { tocTitle: opts.tocTitle, tocIncludeTopHeading: opts.tocIncludeTopHeading },
          header: (opts.header ?? null) as HeaderFooterPart | null,
          footer: (opts.footer ?? null) as HeaderFooterPart | null,
          headerFooterStyled: headerFooterStyled as boolean | undefined
        },
        engineOptions: {
          cjkEmphasis, superSubScript, footnote, texMathGfm, texMathDollars, texMathSingleBackslash, texMathDoubleBackslash,
          highlightSyntax, inlineDiff, multilineBlockquote, githubAlerts, fancyLists, softNewlineAsSpace, codeFontFamily,
          sequenceTheme, plantumlServer, mermaidTheme, vegaTheme, fontSize, lineHeight, editorFontFamily, codeFontSize
        }
      }
    })
    return
  }
  let snapshot: string | null | undefined = file?.bufferedMemory ? file.markdown : undefined
  if (file?.largeFileEdits !== undefined) {
    try {
      snapshot = file.bufferedDocumentComplete ? file.markdown :
        await window.electron.ipcRenderer.invoke('mt::large-file::export-snapshot', file.id, file.largeFileEdits)
    } catch (error) {
      log.error('Could not read the document for export:', error)
      void notice.notify({ title: t('editor.export.error'), message: String(error), type: 'error' })
      return
    }
    if (snapshot === null) {
      void notice.notify({ title: t('editor.export.error'), message: t('largeFile.exportLimit'), type: 'error' })
      return
    }
  }
  if (!current()) return
  const extraCss = await getCssForOptions(opts, !!editorTheme)
  if (!current()) return
  const tocOptions = {
    tocTitle: opts.tocTitle,
    tocIncludeTopHeading: opts.tocIncludeTopHeading
  }
  // The hidden WYSIWYG engine keeps its pre-source-mode document until the handoff.
  const text = snapshot ?? (sourceCode.value ? file?.markdown ?? '' : muya.getMarkdown())
  const videos = file && documentVideos(file.id)
  const markdown = videos ? (type === 'styledHtml' ? videos.expand(text) : videos.externalText(text)) : text
  const exportOptions = { documentPath: document.pathname, extraCss, tocOptions, dir }
  const header = (opts.header ?? null) as HeaderFooterPart | null
  const footer = (opts.footer ?? null) as HeaderFooterPart | null

  switch (type) {
    case 'styledHtml': {
      try {
        const content = await exportStyledHTML(muya, markdown, {
          ...exportOptions,
          title: htmlTitle || '',
          printOptimization: false
        })
        if (!current()) return
        await editorStore.EXPORT({ type, content }, document)
      } catch (err) {
        log.error('Failed to export document:', err)
        notice.notify({
          title: t('editor.export.failed', { type: htmlTitle || 'html' }),
          type: 'error',
          message:
            (err as { message?: string } | null | undefined)?.message ?? t('editor.export.error')
        })
      }
      break
    }
    case 'pdf': {
      // NOTE: We need to set page size via Electron.
      try {
        const { pageSize, pageSizeWidth, pageSizeHeight, isLandscape } = opts
        const pageOptions = {
          pageSize,
          pageSizeWidth,
          pageSizeHeight,
          isLandscape
        }

        const html = await exportStyledHTML(muya, markdown, {
          ...exportOptions,
          title: '',
          printOptimization: true,
          editorTheme,
          header,
          footer,
          headerFooterStyled: headerFooterStyled as boolean | undefined
        })
        if (!current()) return
        await editorStore.EXPORT({ type, pageOptions, content: html }, document)
      } catch (err) {
        log.error('Failed to export document:', err)
        notice.notify({
          title: t('editor.export.failed', { type: 'PDF' }),
          type: 'error',
          message: t('editor.export.errorExporting', { type: htmlTitle || 'PDF' })
        })
      }
      break
    }
    case 'print': {
      // NOTE: Print doesn't support page size or orientation.
      try {
        const html = await exportStyledHTML(muya, markdown, {
          ...exportOptions,
          title: '',
          printOptimization: true,
          header,
          footer,
          headerFooterStyled: headerFooterStyled as boolean | undefined
        })
        if (!current()) return
        await printer.renderAndPrint(html, dir, () => editorStore.PRINT_RESPONSE())
      } catch (err) {
        log.error('Failed to export document:', err)
        notice.notify({
          title: t('editor.print.failed'),
          type: 'error',
          message: t('editor.print.error', { title: htmlTitle || '' })
        })
      }
      break
    }
  }
}

// Push the current selection to the application-menu / toolbar state. Called on
// every muya selection-change, and again right after a paragraph action: a no-op
// action (e.g. "Paragraph" inside a list/quote) fires no selection-change, so the
// clicked checkbox menu item's auto-toggled OS checkmark would otherwise linger.
const pushSelectionMenuState = (changes: ISelectionChangePayload) => {
  const { selection } = changes
  editorStore.SELECTION_CHANGE({
    ...adaptSelectionChange(changes),
    // Read the live block tree (O(1)) rather than getState(), which deep-clones
    // the whole document — this runs on every cursor move.
    hasFrontMatter: editor.value?.editor?.scrollPage?.firstChild?.blockName === 'frontmatter'
  })
  const formats =
    selection?.kind === SelectionType.TEXT
      ? selection.context.formats.map((token) => ({
          ...token
        }))
      : []
  editorStore.SELECTION_FORMATS(formats)
}

const handleEditParagraph = (type: unknown) => {
  if (props.suspended || sourceCode.value || largeViewport.hasPassiveScrolledCaret) {
    return
  }
  if (type === 'table') {
    tableChecker.rows = 4
    tableChecker.columns = 3
    dialogTableVisible.value = true
    nextTick(() => {
      rowInput.value?.focus()
    })
  } else if (editor.value) {
    editor.value.updateParagraph(type as string)
    // Re-sync the menu so a no-op action (e.g. "Paragraph" inside a list/quote)
    // does not leave the clicked checkbox item checked. A real conversion fires
    // its own selection-change, which resyncs again.
    if (selectionChange.value) {
      pushSelectionMenuState(selectionChange.value as ISelectionChangePayload)
    }
  }
}

const handleParagraph = (type: unknown) => {
  if (props.suspended || sourceCode.value || largeViewport.hasPassiveScrolledCaret) {
    return
  }
  if (editor.value) {
    switch (type) {
      case 'duplicate': {
        return editor.value.duplicate()
      }
      case 'createParagraph': {
        return editor.value.insertParagraph('after', '', true)
      }
      case 'deleteParagraph': {
        return editor.value.deleteParagraph()
      }
      default:
        console.error(`unknown paragraph edit type: ${type}`)
    }
  }
}

const handleInlineFormat = (type: unknown) => {
  if (props.suspended || sourceCode.value || largeViewport.hasPassiveScrolledCaret) {
    return
  }
  const muya = editor.value
  if (!muya || muya.isReadOnly) return
  if (type === 'video') {
    const path = savedVideoDocument(currentFile.value)
    const videos = currentFile.value && documentVideos(currentFile.value.id)
    void muya.editor.clipboard.insertVideo(pickVideo().then(file => file ? videoMarkdown(file, path, videos) : ''))
    return
  }
  muya.format(type as string)
}

function beginOutlineMove(begin: unknown) {
  if (props.suspended || typeof begin !== 'function') return
  if (largeViewport.active && !largeViewport.viewportComplete) {
    largeViewport.beginOutlineMove(begin as BeginOutlineMove)
    return
  }
  const muya = editor.value
  const id = currentFile.value?.id
  if (!muya || !id || sourceCode.value || muya.isReadOnly || typeof begin !== 'function') return
  muya.flush()
  const state = muya.getState()
  const outline = getStateSections(state)
  const revision = muya.editor.jsonState.revision
  const live = muya.getTOC()
  if (live.some((item, i) => item.slug !== editorStore.listToc[i]?.slug)) return
  const send = begin as BeginOutlineMove
  send({ outline, apply([from, pivot, to]) {
    muya.flush()
    if (currentFile.value?.id !== id || sourceCode.value || muya.isReadOnly || muya.editor.jsonState.revision !== revision) return
    muya.replaceContent([...state.slice(0, from), ...state.slice(pivot, to), ...state.slice(from, pivot), ...state.slice(to)])
  } })
}

function updateHeadingLink({ selection }: ISelectionChangePayload) {
  const muya = editor.value
  if (!muya || sourceCode.value) return
  const id = currentFile.value?.id
  if (largeViewport.hasPassiveScrolledCaret || muya.isReadOnly || selection?.kind !== SelectionType.TEXT || !selection.context.isCollapsed ||
      !selection.context.cursorCoords || !muya.hasFocus()) {
    emit('headingLink', null)
    return
  }
  const block = selection.context.anchorBlock
  const text = block.text
  const offset = selection.anchor.offset
  const link = 'getFormatsInRange' in block ? headingLinkAt(text, offset) : undefined
  if (!link) {
    emit('headingLink', null)
    return
  }
  emit('headingLink', { file: link.file, query: link.query, rect: selection.context.cursorCoords,
    apply(href, title) {
      const live = muya.getSelection()
      if (currentFile.value?.id !== id || sourceCode.value || largeViewport.hasPassiveScrolledCaret || muya.isReadOnly || block.text !== text ||
          live?.kind !== SelectionType.TEXT || !live.context.isCollapsed || live.context.anchorBlock !== block ||
          live.anchor.offset !== offset) return
      const edit = link.complete(href, title)
      muya.transact(() => {
        block.text = text.slice(0, edit.from) + edit.text + text.slice(edit.to)
        block.setCursor(edit.from + edit.text.length, edit.from + edit.text.length, true)
      })
    }
  })
}

const handleDialogTableConfirm = () => {
  dialogTableVisible.value = false
  if (largeViewport.hasPassiveScrolledCaret) return
  editor.value && editor.value.createTable(tableChecker)
}

interface FileLoadedPayload {
  id?: string
  markdown?: string
  cursor?: unknown
}

const setMarkdownToEditor = (payload: unknown) => {
  if (props.suspended) return
  if (usesMarkdownViewport(currentFile.value)) {
    return
  }
  const { id, markdown: newMarkdown, cursor: newCursor } = (payload ?? {}) as FileLoadedPayload
  if (editor.value) {
    captureBlockViews()
    const targetId = id ?? currentFile.value?.id ?? null
    const nextMarkdown = newMarkdown ?? ''
    deferredWysiwyg = isCodePath(currentFile.value?.pathname) || (sourceCode.value && nextMarkdown.length >= LARGE_TAB_MARKDOWN_CHARS)
    if (deferredWysiwyg) {
      renderedDocumentId = null
      lastWysiwygDocumentId = targetId
      renderedMarkdown = nextMarkdown
      return
    }
    if (targetId) {
      editor.value.bindActiveDocument(targetId, nextMarkdown, documentContextFor(targetId, currentFile.value?.pathname))
    }
    // `setContent` resets the document and clears the undo history; only set a
    // cursor afterwards (a freshly-opened file has no history to restore).
    editor.value.setContent(nextMarkdown)
    renderedDocumentId = targetId
    lastWysiwygDocumentId = targetId
    renderedMarkdown = nextMarkdown
    // Seed baseline ID 0 from engine serialization so undoing the first edit marks the tab clean.
    if (id) {
      resetSyntheticHistory(id, editor.value.getMarkdown())
    }
    if (newCursor) {
      applyCursor(editor.value, newCursor)
      // A folder-search jump carries an index cursor; a freshly opened file
      // starts scrolled to the top, so reveal the resolved caret.
      if (isIndexCursor(newCursor)) {
        scrollToCursor()
      }
    }
    // `setContent` rebuilds the block tree synchronously but fires no
    // `json-change`, so seed the TOC explicitly (otherwise it stays empty until
    // the first edit, and a file switch keeps the previous file's TOC).
    editorStore.UPDATE_TOC(editor.value.getTOC())
    // A freshly created/opened tab should be ready to type into.
    if (editorStore.TAKE_OPEN_INTENT(currentFile.value?.pathname) !== false) focusFreshEditor()
    documentViewChanged()
    prewarmScheduler?.scheduleAfterPaint()
  }
}

const restoreBufferedFileHistory = (payload: unknown) => largeViewport.restoreHistoryAfterSave(payload as IFileState)

interface FileChangePayload {
  reason?: string
  id?: string
  markdown?: string
  pathname?: string
  readOnly?: boolean
  cursor?: unknown
  renderCursor?: boolean
  history?: unknown
  scrollTop?: number
  muyaIndexCursor?: unknown
  blocks?: unknown
  isReload?: boolean
  preserveFocus?: boolean
}

const handleFileChange = (payload: unknown) => {
  revealingAnchor = false
  const {
    id,
    markdown: newMarkdown,
    pathname: payloadPathname,
    readOnly: payloadReadOnly,
    cursor: newCursor,
    muyaIndexCursor,
    history: payloadHistory,
    scrollTop,
    isReload,
    preserveFocus,
    reason
  } = (payload ?? {}) as FileChangePayload
  if (currentFile.value?.id === id && usesMarkdownViewport(currentFile.value)) {
    if (currentFile.value?.bufferedMemory && isReload) largeViewport.open(currentFile.value, true)
    return
  }
  if (!editor.value) return
  const isSourceModeHandoff =
    reason === 'source-handoff' ||
    (isIndexCursor(muyaIndexCursor) && !newCursor && payloadHistory == null)
  // In source-code mode the WYSIWYG editor stays hidden; skip rebuilding it until exiting source mode.
  if (isCodePath(currentFile.value?.pathname) || (sourceCode.value && !isSourceModeHandoff)) {
    renderedDocumentId = null
    return
  }
  const container = getScrollContainer()
  if (!container) return

  const targetReadOnly = typeof payloadReadOnly === 'boolean' ? payloadReadOnly : !!currentFile.value?.readOnly
  const resolvedPathname = payloadPathname ?? (id && currentFile.value?.id === id ? currentFile.value.pathname : undefined)
  let restoredScrollTop: number | null = null
  let restoredScrollAnchor: IRenderedScrollAnchor | undefined
  let alreadyAtTop = false

  if (typeof newMarkdown === 'string') {
    const sameTabSourceHandoff = isSourceModeHandoff && !!id && lastWysiwygDocumentId === id
    if (sameTabSourceHandoff && deferredWysiwyg) {
      // A document opened in source mode still needs an undo baseline at the handoff.
      editor.value.bindActiveDocument(id, renderedMarkdown, documentContextFor(id, resolvedPathname))
      editor.value.setContent(renderedMarkdown)
      resetSyntheticHistory(id, editor.value.getMarkdown())
    }
    deferredWysiwyg = false
    const poolEnabled = isDocPoolEnabled()
    if (!poolEnabled || isReload || sameTabSourceHandoff) {
      captureBlockViews()
    }
    if (sameTabSourceHandoff) {
      // Record source edits as one undo boundary; remap the caret even when content is unchanged.
      loadingContent = true
      try {
        editor.value.replaceContent(newMarkdown, preSourceModeSelection)
        if (id) {
          editor.value.markActiveDocumentModified(newMarkdown)
          if (!poolEnabled) rememberEngineHistory(id, editor.value.getHistory(), newMarkdown)
          if (currentFile.value?.id === id)
            currentFile.value.history = makeSyntheticHistory(id, newMarkdown)
        }
      } finally {
        loadingContent = false
      }
      preSourceModeSelection = null
      editorStore.UPDATE_TOC(editor.value.getTOC())
      // Map the CodeMirror `{ line, ch }` cursor onto a block-key cursor so the
      // WYSIWYG caret lands where the source-mode cursor was (PG2).
      if (isIndexCursor(muyaIndexCursor)) editor.value.setCursorByOffset(muyaIndexCursor)
    } else if (isReload) {
      // Keep external disk reloads undoable, restoring the pre-reload document on the first undo.
      if (id) {
        resetSyntheticHistory(id, newMarkdown)
      }
      loadingContent = true
      try {
        editor.value.replaceContent(newMarkdown, undefined, preserveFocus ? { preserveFocus: true } : undefined)
        if (id) {
          editor.value.markActiveDocumentModified(newMarkdown)
          if (!poolEnabled) rememberEngineHistory(id, editor.value.getHistory(), newMarkdown)
        }
      } finally {
        loadingContent = false
      }
      editorStore.UPDATE_TOC(editor.value.getTOC())
      if (newCursor) {
        applyCursor(editor.value, newCursor, preserveFocus ? { preserveFocus: true } : undefined)
      }
    } else {
      preSourceModeSelection = null
      let pooledActivated = false
      if (typeof id === 'string' && poolEnabled) {
        try {
          const targetFile = id === currentFile.value?.id ? currentFile.value : undefined
          const savedView = targetFile?.viewState
          const opensAtTop = scrollTop === 0 && !newCursor && !isIndexCursor(muyaIndexCursor) &&
            !isSourceModeHandoff && !savedView?.muyaSelection && (savedView?.renderedScrollTopPx ?? 0) === 0
          const timer = getActivationTimer()
          const result = editor.value.activateDocument({
            id,
            markdown: newMarkdown,
            context: documentContextFor(id, resolvedPathname),
            readOnly: targetReadOnly,
            scrollTop,
            deferInitialOffscreenLayout: opensAtTop,
            searchOpen: editorSearch.value?.isOpen ?? false,
            onPhase: timer,
            onEvict: (evictedId, history) => {
              rememberEngineHistory(evictedId, history)
            }
          })
          pooledActivated = true
          markTabSwitchEditor({ hotHit: result.hotHit, blocks: result.blocks, historyLength: result.historyLength })
          editorStore.UPDATE_TOC(result.toc)
          markTabSwitchToc()
          restoredScrollAnchor = result.restoredScrollAnchor
          if (!restoredScrollAnchor && targetFile && typeof scrollTop === 'number' && scrollTop > 0) {
            restoredScrollAnchor = capturedRenderedScrollAnchor(targetFile)
          }

          if (result.hotHit) {
            const start = timer ? performance.now() : 0
            if (isSourceModeHandoff && isIndexCursor(muyaIndexCursor)) {
              editor.value.setCursorByOffset(muyaIndexCursor)
            } else {
              const targetSelection = result.restoredSelection ?? newCursor
              if (targetSelection) {
                applyCursor(editor.value, targetSelection, { preventScroll: true })
              } else {
                alreadyAtTop = result.outgoingScrollTop === 0
              }
            }
            timer?.('selection', start)
            if (!syntheticHistoryByTab.has(id)) {
              getSyntheticHistory(id, newMarkdown)
            }
            restoredScrollTop = result.restoredScrollTop
          } else {
            alreadyAtTop = opensAtTop && result.outgoingScrollTop === 0
            if (newCursor) {
              applyCursor(editor.value, newCursor, { preventScroll: true })
            } else if (isIndexCursor(muyaIndexCursor)) {
              editor.value.setCursorByOffset(muyaIndexCursor)
            }
            const savedEngineHistory = engineHistoryByTab.get(id)
            if (savedEngineHistory && engineHistoryMarkdownByTab.get(id) === newMarkdown) {
              editor.value.setHistory(savedEngineHistory)
              forgetEngineHistory(id)
            }
            if (!syntheticHistoryByTab.has(id)) {
              getSyntheticHistory(id, newMarkdown)
            }
            const savedViews = blockViewsByTab.get(id)
            if (savedViews) {
              const markdown = editor.value.getMarkdown()
              if (savedViews.markdown === markdown) {
                editor.value.setHeadingFoldState(savedViews.folds)
                editor.value.editor.compactBlocks.restoreExpandedPaths(savedViews.expanded)
              }
              blockViewsByTab.delete(id)
            }
          }
        } catch (err) {
          log.warn('[tab-switch-pool] fallback to setContent', {
            tabId: id,
            reason: err instanceof Error ? err.message : String(err)
          })
          editor.value.evictDocument(id)
        }
      }

      if (!pooledActivated) {
        if (typeof id === 'string') {
          editor.value.bindActiveDocument(id, newMarkdown, documentContextFor(id, resolvedPathname))
        }
        // Apply readOnly option before rebuilding the incoming tree so the outgoing tree is never repainted.
        if (editor.value.isReadOnly !== targetReadOnly) {
          editor.value.options.readOnly = targetReadOnly
          editor.value.eventCenter.emit('read-only-changed', targetReadOnly)
        }
        // setContent clears history; restore this tab’s engine history after replacing its document.
        editor.value.setContent(newMarkdown)
        markTabSwitchEditor({ hotHit: false })
        // Tab switch swaps content without firing `json-change`, so re-seed the
        // TOC (otherwise returning to an open tab keeps the other tab's TOC).
        editorStore.UPDATE_TOC(editor.value.getTOC())
        markTabSwitchToc()
        if (newCursor) {
          applyCursor(editor.value, newCursor)
        } else if (isIndexCursor(muyaIndexCursor)) {
          // Source-mode handoff for a tab the engine has no history for (e.g.
          // first interaction after load): fall back to a caret-only remap.
          editor.value.setCursorByOffset(muyaIndexCursor)
        }
        const savedEngineHistory = id ? engineHistoryByTab.get(id) : undefined
        // Undo operations address paths in the document they were recorded on.
        if (savedEngineHistory && id && engineHistoryMarkdownByTab.get(id) === newMarkdown) {
          editor.value.setHistory(savedEngineHistory)
        }
        const savedViews = id ? blockViewsByTab.get(id) : undefined
        if (id && !syntheticHistoryByTab.has(id)) {
          // Avoid synchronous full-tree getMarkdown() on first visit; seed baseline from incoming markdown.
          getSyntheticHistory(id, newMarkdown)
        }
        if (id && savedViews) {
          const markdown = editor.value.getMarkdown()
          // Paths are valid only for the captured document, including after source edits or disk reloads.
          if (savedViews.markdown === markdown) {
            editor.value.setHeadingFoldState(savedViews.folds)
            editor.value.editor.compactBlocks.restoreExpandedPaths(savedViews.expanded)
          }
        }
      }
    }
  } else if (newCursor) {
    applyCursor(editor.value, newCursor)
  }

  if (typeof newMarkdown === 'string') {
    renderedDocumentId = id ?? currentFile.value?.id ?? null
    lastWysiwygDocumentId = renderedDocumentId
    renderedMarkdown = newMarkdown
    documentViewChanged()
    prewarmScheduler?.scheduleAfterPaint()
  }

  const anchoredTop = restoredScrollAnchor ? editor.value?.scrollTopForAnchor(restoredScrollAnchor) : null
  const targetScrollTop = anchoredTop ?? (typeof scrollTop === 'number' ? scrollTop : restoredScrollTop)
  if (typeof targetScrollTop === 'number') {
    scrollToCords(targetScrollTop, alreadyAtTop)
  } else {
    container.style.visibility = 'visible'
    container.style.pointerEvents = 'auto'
    scrollToCursor(0)
  }
  markTabSwitchScroll()
}

const handleInsertParagraph = (location: unknown) => {
  if (props.suspended || largeViewport.hasPassiveScrolledCaret) return
  editor.value && editor.value.insertParagraph(location as Parameters<Muya['insertParagraph']>[0])
}

const blurEditor = () => {
  if (props.suspended) return
  editor.value?.blur(false, true)
}

const flushActiveEditor = () => {
  if (props.suspended) return
  editor.value?.flush()
  largeViewport.flushMemory()
  largeViewport.captureScrollPosition()
}

// The engine's `focus()` only sets the selection range; the contenteditable
// also needs DOM focus or no caret blinks.
const focusEditor = () => {
  if (props.suspended) return
  const ed = editor.value
  if (!ed) return
  ed.domNode.focus()
  ed.focus()
}

// Focus a freshly opened/created tab's editor. The sibling `file-changed`
// handler (emitted first, while the store commits the tab switch) hides the
// editor and queues a `requestAnimationFrame` via `scrollToCords` to restore
// it, and focus() is a no-op while the container is `visibility:hidden`. Our
// rAF is registered after that restore rAF, so it runs once the editor is
// visible; then take DOM focus (the engine's `focus()` only sets the selection
// range — the contenteditable also needs focus or no caret blinks) and place
// the caret at the document start.
const focusFreshEditor = (onlyIfUnfocused = false) => {
  const id = renderedDocumentId
  if (!id) return
  const ed = editor.value
  requestAnimationFrame(() => {
    if (renderedDocumentId !== id || currentFile.value?.id !== id ||
      !ed || ed !== editor.value || (onlyIfUnfocused && document.activeElement !== document.body)) return
    ed.domNode.focus()
    ed.focus()
  })
}

// When a focus-trapping modal (the command palette) opens, release the editor's
// contenteditable focus first. element-plus's el-dialog restores focus to the
// previously focused element on close; restoring it into the engine's
// contenteditable while its selection is uncommitted makes the focus-trap and
// the engine's selection handling fight, freezing the renderer. Blurring up
// front removes the editor as the restore target and avoids the loop.
const handleModalOpening = () => {
  if (editor.value && editor.value.hasFocus()) {
    editor.value.blur(true, true)
  }
}

// Chromium no longer fires programmatic paste; insert the saved screenshot via imageAction.
const handleScreenShot = (filePath?: unknown) => {
  if (props.suspended || largeViewport.hasPassiveScrolledCaret) return
  if (editor.value && typeof filePath === 'string' && filePath) {
    editor.value.pasteImage(filePath)
  }
}

const handleResetPaddingBottom = () => {
  const container = getScrollContainer()
  if (!container) return
  const firstChild = container.firstElementChild as HTMLElement | null
  if (!firstChild) return
  const newScrollableHeightWithoutPadding =
    container.scrollHeight - container.clientHeight - parseFloat(firstChild.style.paddingBottom)

  if (currentFile.value && newScrollableHeightWithoutPadding > currentFile.value.scrollTop) {
    container.style.paddingBottom = ''
    resizeObserverForEditor.unobserve(firstChild)
  }
}

const handleLanguageChanged = (newLocale?: unknown) => {
  if (editor.value) {
    const locale = typeof newLocale === 'string' ? newLocale : language.value
    editor.value.locale(getMuyaLocale(locale))
    if (!largeViewport.active || largeViewport.viewportComplete) editorStore.REFRESH_TOC(editor.value.getTOC())
  }
}
const resizeObserverForEditor = new ResizeObserver(handleResetPaddingBottom)

const embedPastedImages = async(sources: string[]) => {
  const tab = currentFile.value
  if (!tab) return new Map<string, string>()
  const result = await embedDocumentImages(sources, tab)
  return currentFile.value?.id === tab.id && !sourceCode.value ? result : new Map<string, string>()
}

watch(imageInsertAction, action => {
  editor.value?.setOptions({ embedPastedImages: action === 'embed' ? embedPastedImages : undefined })
})

onMounted(() => {
  const ele = editorRef.value
  if (!ele) return

  Muya.use(TableChessboard)
  const shortcuts = createMuyaShortcutResolvers(commandCenterStore.getAccelerator, isMac)
  Muya.use(ParagraphQuickInsertMenu, {
    keyboardShortcuts: false,
    getShortcut: shortcuts.paragraph
  })
  Muya.use(CodeBlockLanguageSelector)
  Muya.use(EmojiSelector)
  Muya.use(ImagePathPicker)
  Muya.use(ImageEditTool, {
    imageAction: muyaImageAction,
    imagePathPicker,
    imagePathAutoComplete
  })
  Muya.use(ImageResizeBar)
  Muya.use(ImageToolBar)
  Muya.use(InlineFormatToolbar, {
    keyboardShortcuts: false,
    getShortcut: shortcuts.format,
    showOnSelection: () => !props.formatToolbarExpanded
  })
  Muya.use(ParagraphFrontButton)
  Muya.use(ParagraphFrontMenu, { getShortcut: shortcuts.front })
  Muya.use(PreviewToolBar)
  Muya.use(LinkTools, {
    jumpClick
  })
  Muya.use(FootnoteTool)
  Muya.use(TableColumnToolbar)
  Muya.use(TableDragBar)
  Muya.use(TableRowColumMenu)

  deferredWysiwyg = isCodePath(currentFile.value?.pathname) || (sourceCode.value && (props.markdown?.length ?? 0) >= LARGE_TAB_MARKDOWN_CHARS)
  const options: Partial<IMuyaOptions> = {
    focusMode: focus.value,
    markdown: deferredWysiwyg || usesMarkdownViewport(currentFile.value) ? '' : props.markdown,
    readOnly: !!currentFile.value?.readOnly,
    locale: getMuyaLocale(language.value),
    preferLooseListItem: preferLooseListItem.value,
    autoPairBracket: autoPairBracket.value,
    autoPairMarkdownSyntax: autoPairMarkdownSyntax.value,
    trimUnnecessaryCodeBlockEmptyLines: trimUnnecessaryCodeBlockEmptyLines.value,
    autoPairQuote: autoPairQuote.value,
    bulletListMarker: bulletListMarker.value,
    orderListDelimiter: orderListDelimiter.value,
    tabSize: tabSize.value,
    fontSize: fontSize.value,
    lineHeight: lineHeight.value,
    editorFontFamily: resolveEditorFont(editorFontFamily.value),
    codeFontSize: codeFontSize.value,
    codeFontFamily: resolveCodeFont(codeFontFamily.value),
    compactMode: compactMode.value,
    compactImageMaxHeight: compactImageMaxHeight.value,
    compactVideoMaxHeight: compactVideoMaxHeight.value,
    compactCodeMaxLines: compactCodeMaxLines.value,
    wrapCodeBlocks: wrapCodeBlocks.value,
    codeBlockLineNumbers: codeBlockLineNumbers.value,
    codeBlockSettings,
    listIndentation: listIndentation.value,
    frontmatterType: frontmatterType.value,
    cjkEmphasis: cjkEmphasis.value,
    superSubScript: superSubScript.value,
    footnote: footnote.value,
    resolveExternalFootnote: identifier => largeViewport.resolveExternalFootnote(identifier),
    texMathDollars: texMathDollars.value,
    texMathGfm: texMathGfm.value,
    texMathSingleBackslash: texMathSingleBackslash.value,
    texMathDoubleBackslash: texMathDoubleBackslash.value,
    fancyLists: fancyLists.value,
    highlightSyntax: highlightSyntax.value,
    inlineDiff: inlineDiff.value,
    multilineBlockquote: multilineBlockquote.value,
    githubAlerts: githubAlerts.value,
    disableHtml: !isHtmlEnabled.value,
    softNewlineAsSpace: softNewlineAsSpace.value,
    selectAllBehavior: selectAllBehavior.value,
    copyParagraphNewlines: copyParagraphNewlines.value,
    hideQuickInsertHint: hideQuickInsertHint.value,
    hideLinkPopup: hideLinkPopup.value,
    autoCheck: autoCheck.value,
    sequenceTheme: toSequenceTheme(sequenceTheme.value),
    plantumlServer: preferencesStore.plantumlServer,
    spellcheckEnabled: spellcheckerEnabled.value,
    spellcheckHideMarks: spellcheckerNoUnderline.value,
    clipboardFilePath: guessClipboardFilePath,
    // Read the OS clipboard's plain text for "Paste as Plain Text" (execCommand('paste') no longer fires).
    clipboardText: async() => (await readPasteText()) ?? '',
    clipboardWriteText: text => window.electron.clipboard.writeText(currentFile.value ? documentVideos(currentFile.value.id).externalText(text) : text),
    resolveCodeBlockText: codeBlock => largeViewport.resolveCodeBlockText(codeBlock),
    documentId: () => currentFile.value?.pathname || currentFile.value?.id || '',
    clipboardWriteImage: (data) => copyImageToClipboard(() => readImagePng(data.src), data),
    clipboardImageAction: (src) => imageAction(clipboardImagePath(src), null),
    fetchLinkHtml: (url) => window.electron.fetchLinkHtml(url),
    // Clipboard and drag-drop handlers read these callbacks from engine options, separately from ImageEditTool.
    imageAction: muyaImageAction,
    deferOffscreenPreviews: true,
    deferOffscreenBlockLayout: true,
    beforeImageDrop,
    importVideo: input => videoMarkdown(input, savedVideoDocument(currentFile.value), currentFile.value && documentVideos(currentFile.value.id)),
    videoAttachments: {
      compact: (text, id) => {
        const targetId = id ?? currentFile.value?.id
        return targetId ? documentVideos(targetId).compact(text) : text
      },
      expand: (text, id) => {
        const targetId = id ?? currentFile.value?.id
        return targetId ? documentVideos(targetId).externalText(text) : text
      },
      playback: (src, id) => {
        const targetId = id ?? currentFile.value?.id
        return targetId ? documentVideos(targetId).playback(src) : undefined
      }
    },
    editEmbeddedImage: (image, event) => emit('editEmbeddedImage', image, event),
    embedImage: (image) => imageInsertAction.value === 'embed'
      ? embedImage(image, currentFile.value?.pathname) : undefined,
    embedPastedImages: imageInsertAction.value === 'embed' ? embedPastedImages : undefined,
    getPathForFile: (file: File) => window.electron.webUtils.getPathForFile(file)
  }

  const darkTheme = isDarkThemeId(theme.value)
  Object.assign(options, {
    mermaidTheme: resolveMermaidTheme(
      theme.value,
      mermaidLightTheme.value,
      mermaidDarkTheme.value
    ),
    vegaTheme: darkTheme ? 'dark' : 'latimes'
  })

  // Keep the engine outside Vue proxies: DOM/block identity is required by rendering.
  const muya = markRaw(new Muya(ele, options))
  const initialFile = currentFile.value
  const pendingViewport = usesMarkdownViewport(initialFile)
  if (initialFile?.id && !deferredWysiwyg) {
    muya.bindActiveDocument(
      initialFile.id,
      initialFile.markdown ?? '',
      documentContextFor(initialFile.id, initialFile.pathname)
    )
  }
  muya.setViewportSuspended(isRenderedViewportHidden.value)
  muya.init({ focus: editorStore.TAKE_OPEN_INTENT(currentFile.value?.pathname) !== false })
  editor.value = muya
  muya.on('video-import-error', () => {
    void notice.notify({ title: t('video.invalid'), type: 'error' })
  })
  muya.on('image-drop-error', () => {
    void notice.notify({ title: t('editor.imageDrop.failed'), type: 'error' })
  })
  muya.on('reading-context-menu', showReadingContextMenu)
  document.addEventListener('selectionchange', readingSelectionChanged)
  registerDocumentView((value) => muya.setReadOnly(value))
  // The first document's content is set via constructor options, so no
  // `file-loaded` / `setMarkdownToEditor` runs for it — seed its TOC here.
  if (!deferredWysiwyg) editorStore.UPDATE_TOC(muya.getTOC())

  // Seed the mount-loaded document before its first edit so pristine content maps to ID 0.
  if (currentFile.value?.id && !deferredWysiwyg) {
    knownTabIds.add(currentFile.value.id)
    getSyntheticHistory(currentFile.value.id, muya.getMarkdown())
  }

  const container = getScrollContainer()!
  // 程序化 scrollTop 超出当前布局高度时会被 clamp，记录原始目标以便虚拟视口继续加载。
  const scrollTopDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
  if (scrollTopDescriptor?.get && scrollTopDescriptor.set) {
    const getScrollTop = scrollTopDescriptor.get
    const setScrollTop = scrollTopDescriptor.set
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => getScrollTop.call(container),
      set(value: number) {
        if (Number(value) > (getScrollTop.call(container) as number) + 1) {
          largeViewport.noteProgrammaticScroll(Number(value))
        }
        setScrollTop.call(container, value)
      }
    })
  }
  lastWysiwygDocumentId = currentFile.value?.id ?? null
  renderedDocumentId = deferredWysiwyg || pendingViewport ? null : lastWysiwygDocumentId
  renderedMarkdown = renderedDocumentId ? currentFile.value?.markdown ?? '' : ''
  releaseViewState = registerRenderedViewState({ documentId: () => renderedDocumentId, markdown: () => renderedMarkdown, view: { engine: muya, container, refreshToc: () => editorStore.UPDATE_TOC(muya.getTOC()) } })
  prewarmScheduler = new TabPrewarmScheduler({
    getMuya: () => editor.value,
    getTabs: () => tabs.value.filter(file => !usesMarkdownViewport(file)),
    getActiveTabId: () => currentFile.value?.id ?? null,
    isTabPending: () => !!editorStore.pendingTabSelection,
    isSuspended: () => !!props.suspended,
    isSourceMode: file => file ? usesSourceView(file, sourceCodePreference.value) : sourceCode.value,
    isPoolEnabled: isDocPoolEnabled,
    contextFor: (tab) => documentContextFor(tab.id, tab.pathname),
    onEvict: (evictedId, history) => {
      rememberEngineHistory(evictedId, history)
    }
  })
  prewarmScheduler.scheduleAfterPaint({ startup: true })
  muya.on('selection-change', documentViewChanged)
  muya.on('selection-change', updateHeadingLink)
  bus.on('begin-outline-move', beginOutlineMove)

  bus.on('language-changed', handleLanguageChanged)

  spellchecker = new SpellChecker(spellcheckerEnabled.value, spellcheckerLanguage.value)

  switchLanguageCommand = new SpellcheckerLanguageCommand(spellchecker)
  setTimeout(() => bus.emit('cmd::register-command', switchLanguageCommand), 100)

  if (typewriter.value) {
    scrollToCursor()
  }

  bus.on('file-loaded', setMarkdownToEditor)
  bus.on('buffered-file-saved', restoreBufferedFileHistory)
  bus.on('invalidate-image-cache', handleInvalidateImageCache)
  bus.on('undo', handleUndo)
  bus.on('redo', handleRedo)
  bus.on('selectAll', handleSelectAll)
  bus.on('export', handleExport)
  bus.on('paragraph', handleEditParagraph)
  bus.on('format', handleInlineFormat)
  bus.on('searchValue', handleSearch)
  bus.on('search-visibility', handleSearchVisibility)
  bus.on('search-focus-editor', focusSearchEditor)
  bus.on('replaceValue', handReplace)
  bus.on('find-action', handleFindAction)
  bus.on('insert-image', insertImage)
  bus.on('image-uploaded', handleUploadedImage)
  bus.on('file-changed', handleFileChange)
  bus.on('background-file-reloaded', handleBackgroundFileReloaded)
  bus.on('flush-active-editor', flushActiveEditor)
  bus.on('editor-blur', blurEditor)
  bus.on('editor-focus', focusEditor)
  bus.on('copyAlternateNewlines', handleCopyPaste)
  bus.on('copyAsRich', handleCopyPaste)
  bus.on('copyAsHtml', handleCopyPaste)
  bus.on('pasteAsPlainText', handleCopyPaste)
  bus.on('duplicate', handleParagraph)
  bus.on('createParagraph', handleParagraph)
  bus.on('deleteParagraph', handleParagraph)
  bus.on('insertParagraph', handleInsertParagraph)
  bus.on('scroll-to-header', scrollToHeader)
  bus.on('scroll-to-buffered-anchor', scrollToBufferedAnchor)
  bus.on('scroll-to-anchor-element', scrollToAnchorElement)
  bus.on('screenshot-captured', handleScreenShot)
  bus.on('show-command-palette', handleModalOpening)
  bus.on('switch-spellchecker-language', switchSpellcheckLanguage)
  bus.on('open-command-spellchecker-switch-language', openSpellcheckerLanguageCommand)
  bus.on('replace-misspelling', replaceMisspelling)

  // Engine json-change emits operations; the desktop pipeline consumes a derived document snapshot.
  editor.value.on('json-change', () => {
    // Capture the tab ID before a later tab switch can redirect this update.
    const tab = currentFile.value
    if (loadingContent || !tab || tab.id !== renderedDocumentId || tab.readOnly || !editor.value) return
    const { id, pathname } = tab
    if (!id) return
    const rendered = editor.value.getMarkdown()
    if (usesMarkdownViewport(tab)) {
      largeViewport.edit(rendered)
      renderedMarkdown = rendered
      if (largeViewport.viewportComplete) editorStore.SYNC_TOC(editor.value.getTOC())
      else editorStore.UPDATE_BUFFERED_LOCAL_TOC(editor.value.getTOC())
      return
    }
    // Muya adds a line ending to its placeholder paragraph even in an empty draft.
    const markdown = !pathname && rendered === '\n' ? '' : rendered
    renderedDocumentId = id
    lastWysiwygDocumentId = id
    renderedMarkdown = markdown
    // Persist engine undo history on every keystroke only when the document pool is disabled;
    // with the pool enabled, live history stays in Muya and serializes on LRU eviction.
    if (!isDocPoolEnabled()) {
      const engineHistory = editor.value.getHistory()
      rememberEngineHistory(id, engineHistory, markdown)
    }
    editorStore.LISTEN_FOR_CONTENT_CHANGE({
      id,
      markdown,
      wordCount: documentVideos(id).wordCount(markdown),
      cursor: editor.value.getSelectionState(),
      // Synthetic, desktop-shaped history so the store's save/dirty tracking
      // keeps working (the engine history shape is incompatible).
      history: makeSyntheticHistory(id, markdown),
      toc: editor.value.getTOC()
    })
    // Sync session sourceMarkdown with the store's trailing-newline-normalized value.
    editor.value.markActiveDocumentModified(tab.markdown)
  })

  // The engine does not emit `scroll`; listen on the scroll container directly
  // so the desktop can persist each tab's scroll position.
  scrollHandler = () => {
    const tab = currentFile.value
    if (loadingContent || !tab || tab.id !== renderedDocumentId) return
    largeViewport.onScroll()
    documentViewChanged()
    if (!sourceCode.value) updateActiveHeading(container.getBoundingClientRect().top + 80)
    if (tab.scrollTop !== container.scrollTop) editorStore.updateScrollPosition(tab.id, container.scrollTop)
  }
  container.addEventListener('scroll', scrollHandler, { passive: true })
  document.addEventListener('pointermove', handleBufferedPointerMove, true)
  document.addEventListener('pointerup', handleBufferedPointerUp, true)
  document.addEventListener('pointercancel', handleBufferedPointerUp, true)

  editor.value.on(
    'heading-copy-link',
    async ({ key, onCopied }: { key: string; onCopied?: (ok: boolean) => void }) => {
      if (largeViewport.active && !largeViewport.viewportComplete) {
        const local = editor.value?.getTOC() ?? []
        const item = local.find(heading => heading.slug === key)
        const container = getScrollContainer()
        const element = container && resolveTocHeadingElement(container, local, key)
        const anchor = (element && largeViewport.indexedAnchorFor(element)) ?? item?.anchor
        const ok = anchor ? await window.electron.clipboard.writeText(`#${anchor}`).catch(() => false) : false
        onCopied?.(ok)
        return
      }
      editorStore.REFRESH_TOC(editor.value?.getTOC() ?? [])
      const ok = await editorStore.copyGithubSlug(key)
      onCopied?.(ok)
    }
  )

  editor.value.on(
    'format-click',
    ({ event, formatType, data }: { event: MouseEvent; formatType: string; data: unknown }) => {
      const ctrlOrMeta = (isMac && event.metaKey) || (!isMac && event.ctrlKey)
      if (formatType === 'link' && (ctrlOrMeta || currentFile.value?.readOnly)) {
        editorStore.FORMAT_LINK_CLICK({
          data: data as { href: string; [key: string]: unknown },
          dirname: window.DIRNAME
        })
      } else if (formatType === 'image' && ctrlOrMeta) {
        mediaViewer.value?.openImage(data as string)
      }
    }
  )

  editor.value.on('preview-image', ({ data }: { data: string }) => {
    mediaViewer.value?.openImage(data)
  })

  // A preference toggle can change the result set under an open find bar; its
  // count/index come from a snapshot the search handlers own.
  editor.value.on('search-refreshed', (result: unknown) => {
    editorStore.SEARCH(toSearchMatches(result))
  })

  editor.value.on('preview-diagram', (payload: IPreviewDiagramPayload) => {
    const options = editor.value?.options
    mediaViewer.value?.openDiagram(
      {
        type: payload.type,
        code: payload.code,
        preview: payload.preview,
        mermaidTheme: options?.mermaidTheme ?? 'default',
        vegaTheme: options?.vegaTheme ?? 'latimes',
        plantumlServer: options?.plantumlServer ?? '',
        sequenceTheme: toSequenceTheme(sequenceTheme.value)
      },
      payload.label
    )
  })

  editor.value.on('selection-change', (changes: ISelectionChangePayload) => {
    if (largeViewport.hasPassiveScrolledCaret) return
    const { selection } = changes
    const coords = selection?.context.cursorCoords
    // 标签上的 mouseup 也会刷新选区，不能因此把滚动条定位的视口拉回旧光标。
    if (coords && !changes.preventScroll && !currentFile.value?.readOnly && !largeViewport.scrollbarDriven) {
      const followCaret = selection.kind === SelectionType.TEXT && selection.context.isCollapsed &&
        !updatingSearchSelection && !revealingAnchor
      let y = coords.y
      if (followCaret) {
        const viewport = selection.context.focusBlock.domNode?.parentElement
        if (viewport?.classList.contains('mu-code') && viewport.scrollHeight > viewport.clientHeight) {
          y = revealCodeCaret(viewport, coords)
        }
      }
      // Before the scrolling below: a 0-duration `animatedScrollTo` assigns
      // `scrollTop` at once, moving the headings out from under `y`.
      updateActiveHeading(y)

      if (typewriter.value && followCaret) {
        const startPosition = container.scrollTop
        const toPosition = startPosition + y - STANDAR_Y

        // Prevent micro shakes and unnecessary scrolling.
        if (Math.abs(startPosition - toPosition) > 2) {
          animatedScrollTo(container, toPosition, 100)
        }
      }

      // Used to fix #628: auto scroll cursor to visible if the cursor is too low.
      // Find reveals its active match after restoring focus to the search input.
      if (followCaret && container.clientHeight - y < 100) {
        const editableHeight = container.clientHeight - 100
        animatedScrollTo(container, container.scrollTop + (y - editableHeight), 0)
      } else if (followCaret && y < 100) {
        // Symmetric to #628: scroll up when the cursor rises above the top edge
        // (e.g. Arrow-Up), otherwise the caret leaves the viewport (#3329).
        animatedScrollTo(container, container.scrollTop + (y - 100), 0)
      }
    }

    selectionChange.value = changes
    if (!sourceCode.value && editor.value) {
      const hasRange = selection?.kind === SelectionType.TABLE ||
        (selection?.kind === SelectionType.TEXT && !selection.context.isCollapsed)
      setSelectionWordCountFromText(hasRange ? editor.value.getSelectedText() : '')
    }
    // Persist the caret so a click/arrow-key move (which never fires
    // `json-change`) survives an in-session tab switch — `tab.cursor` is what
    // `handleFileChange` replays on re-activation. Cheap: serialized caret only.
    if (!loadingContent && currentFile.value?.id && renderedDocumentId === currentFile.value.id && editor.value) {
      editorStore.PERSIST_CURSOR(currentFile.value.id, editor.value.getSelectionState())
    }
    pushSelectionMenuState(changes)
  })
})

onBeforeUnmount(() => {
  cancelScrollRestore()
  releaseParser()
  document.removeEventListener('pointermove', handleBufferedPointerMove, true)
  document.removeEventListener('pointerup', handleBufferedPointerUp, true)
  document.removeEventListener('pointercancel', handleBufferedPointerUp, true)
  largeViewport.dispose()
  prewarmScheduler?.dispose()
  prewarmScheduler = null
  releaseViewState?.()
  registerDocumentView(null)
  document.removeEventListener('selectionchange', readingSelectionChanged)
  bus.off('file-loaded', setMarkdownToEditor)
  bus.off('buffered-file-saved', restoreBufferedFileHistory)
  bus.off('invalidate-image-cache', handleInvalidateImageCache)
  bus.off('undo', handleUndo)
  bus.off('redo', handleRedo)
  bus.off('selectAll', handleSelectAll)
  bus.off('export', handleExport)
  bus.off('paragraph', handleEditParagraph)
  bus.off('format', handleInlineFormat)
  bus.off('begin-outline-move', beginOutlineMove)
  bus.off('searchValue', handleSearch)
  bus.off('search-visibility', handleSearchVisibility)
  bus.off('search-focus-editor', focusSearchEditor)
  bus.off('replaceValue', handReplace)
  bus.off('find-action', handleFindAction)
  bus.off('insert-image', insertImage)
  bus.off('image-uploaded', handleUploadedImage)
  bus.off('file-changed', handleFileChange)
  bus.off('background-file-reloaded', handleBackgroundFileReloaded)
  bus.off('flush-active-editor', flushActiveEditor)
  bus.off('editor-blur', blurEditor)
  bus.off('editor-focus', focusEditor)
  bus.off('copyAlternateNewlines', handleCopyPaste)
  bus.off('copyAsRich', handleCopyPaste)
  bus.off('copyAsHtml', handleCopyPaste)
  bus.off('pasteAsPlainText', handleCopyPaste)
  bus.off('duplicate', handleParagraph)
  bus.off('createParagraph', handleParagraph)
  bus.off('deleteParagraph', handleParagraph)
  bus.off('insertParagraph', handleInsertParagraph)
  bus.off('scroll-to-header', scrollToHeader)
  bus.off('scroll-to-buffered-anchor', scrollToBufferedAnchor)
  bus.off('scroll-to-anchor-element', scrollToAnchorElement)
  bus.off('screenshot-captured', handleScreenShot)
  bus.off('show-command-palette', handleModalOpening)
  bus.off('switch-spellchecker-language', switchSpellcheckLanguage)
  bus.off('open-command-spellchecker-switch-language', openSpellcheckerLanguageCommand)
  bus.off('replace-misspelling', replaceMisspelling)
  bus.off('language-changed', handleLanguageChanged)

  editorStore.SET_SELECTION_WORD_COUNT(null)

  // Remove the manual scroll listener; engine `on(...)` listeners are torn down
  // by `destroy()` → `eventCenter.unsubscribeAll()`.
  if (scrollHandler && editor.value) {
    const container = getScrollContainer()
    container?.removeEventListener('scroll', scrollHandler)
    if (container) Reflect.deleteProperty(container, 'scrollTop')
  }
  scrollHandler = null

  resizeObserverForEditor.disconnect()

  if (editor.value) {
    editor.value.destroy()
    editor.value = null
  }
})
</script>

<style>
.editor-wrapper {
  height: 100%;
  position: relative;
  /* Contain the editor's z-indexed children (e.g. the math/diagram preview
     popups at z-index 10000) in their own stacking context so they cannot
     paint above modal dialogs rendered outside the editor. */
  isolation: isolate;
  flex: 1;
  color: var(--editorColor);
}

.ag-insert-table-dialog {
  & .el-form--inline {
    display: flex;
    flex-wrap: nowrap;
    justify-content: space-between;
    align-items: center;
  }
  & .el-form--inline .el-form-item {
    margin-right: 0;
  }
  & .el-input-number {
    width: 100px;
    min-width: 0;
  }
  & .el-button {
    font-size: 13px;
    width: 70px;
  }
}

.editor-wrapper.source {
  position: absolute;
  z-index: -1;
  top: 0;
  left: 0;
  overflow: hidden;
  /* `z-index: -1` only hides the editor visually; `document.elementsFromPoint`
     ignores stacking, so muya's mousemove-driven float tools (front button/menu,
     table drag/column toolbars, preview toolbar) still re-trigger over the source
     editor. Drop the subtree from hit-testing too so they cannot (#4731). */
  pointer-events: none;
}

.editor-component {
  height: 100%;
  overflow: auto;
  box-sizing: border-box;
  cursor: default;
  overflow-anchor: none !important;
}

.editor-component:has(> .mu-estimated-block-layout) {
  overflow-anchor: auto !important;
}

.editor-component[data-virtual-document]::-webkit-scrollbar:vertical {
  display: none;
}

.editor-component .mu-container {
  padding-top: 20px;
  padding-bottom: 100vh;
}

.editor-component[data-virtual-document] .mu-container {
  padding-bottom: 24px;
}

.typewriter .editor-component {
  padding-top: calc(50vh - 136px);
  padding-bottom: calc(50vh - 54px);
}
</style>
