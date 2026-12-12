<template>
  <div
    class="editor-with-tabs"
    :style="{ '--editor-min-width': `${MIN_EDITOR_WIDTH}px` }"
  >
    <tabs
      v-show="showTabBar"
      :can-activate-immediately="canActivateImmediately"
      :prepare-tab-activation="prepareTabActivation"
    />
    <top-format-toolbar
      v-if="showFormatToolbar"
      :key="store.currentFile?.id"
      ref="formatToolbar"
      v-model:expanded="formatToolbarExpanded"
      :html-enabled="preferences.isHtmlEnabled"
      :saving-visibility="formatToolbarSaving"
      :state="formatToolbarState"
      @action="runFormatToolbarAction"
      @disable="setFormatToolbarVisibility(false, $event)"
    />
    <div class="container">
      <div
        id="buffered-document-body"
        ref="documentBody"
        class="document-body"
        :class="{ 'split-view': showSplitPreview, 'source-right': splitSourcePosition === 'right', 'split-resizing': splitResizing, 'large-file-document': !!largeFile && largeFile.bufferedViewportPartial !== false }"
        :style="{ '--split-source-ratio': splitSourceRatio }"
        :data-document-id="store.currentFile?.id"
      >
        <editor
          ref="renderedEditor"
          :source-search="sourceEditor?.sourceSearch"
          :format-toolbar-expanded="formatToolbarActive"
          :image-menu-item="imageMenuItem"
          :markdown="markdown"
          :cursor="cursor"
          :text-direction="textDirection"
          :platform="platform"
          @heading-link="headingLink = $event"
          @edit-embedded-image="handleImage"
          @large-file-source-window="showLargeFileSource"
          @large-file-source-syntax="updateLargeFileSyntax"
          @large-file-source-text="largeFileMarkdown = $event"
          @large-file-select-source="selectBufferedSource"
          @large-file-progress="showLargeFileProgress"
          @large-file-seeking="showLargeFileSeeking"
          @large-file-mounted="showLargeFileMounted"
        />
        <source-code
          v-if="sourceCode"
          ref="sourceEditor"
          :image-menu-item="imageMenuItem"
          :markdown="markdown"
          :muya-index-cursor="muyaIndexCursor"
          :text-direction="textDirection"
          :large-file-window="activeSourceWindow"
          :format-toolbar-expanded="formatToolbarActive"
          @heading-link="headingLink = $event"
          @edit-embedded-image="handleImage"
          @large-file-scroll="renderedEditor?.scrollLargeFileSource($event)"
          @large-file-edit="editLargeFileSource"
          @large-file-selection="rememberLargeFileSelection"
          @large-file-keydown="renderedEditor?.largeFileKeydown($event)"
          @large-file-before-input="renderedEditor?.largeFileBeforeInput($event)"
          @large-file-clipboard="renderedEditor?.largeFileClipboard($event)"
          @large-file-select-all="renderedEditor?.largeFileSelectAll()"
          @large-file-pointer-down="renderedEditor?.largeFilePointerDown($event)"
          @large-file-composition="forwardBufferedComposition"
          @large-file-scroll-interaction="renderedEditor?.takeLargeFileScrollControl(true)"
          @large-file-undo="renderedEditor?.undoLargeFile($event)"
        />
        <split-preview
          v-if="showSplitPreview && store.currentFile"
          ref="splitPreviewView"
          :document-id="store.currentFile.id"
          :pathname="store.currentFile.pathname"
          :markdown="largeFile ? (activeSourceWindow ? largeFileMarkdown : '') : markdown"
          :text-direction="textDirection"
          :get-source-view="sourceEditor?.getScrollView"
          :large-file-starts-document="activeSourceWindow?.startsDocument"
          :large-file-ends-document="activeSourceWindow?.endsDocument"
          :large-file-syntax="activeSourceWindow && largeFileSyntax"
          :large-file-revision="activeSourceWindow?.revision"
          :large-file-at-end="activeSourceWindow?.end"
          :large-file-scrolling="activeSourceWindow?.scrolling"
          @wheel.capture.passive="renderedEditor?.takeLargeFileScrollControl(true)"
          @pointerdown.capture="renderedEditor?.takeLargeFileScrollControl()"
          @keydown.capture="renderedEditor?.takeLargeFileScrollControl()"
        />
        <div
          v-if="showSplitPreview"
          class="split-resize-handle"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-label="t('preferences.editor.layout.resizePanes')"
          :aria-valuemin="Math.round(minPaneRatio * 100)"
          :aria-valuemax="Math.round((1 - minPaneRatio) * 100)"
          :aria-valuenow="Math.round(leftPaneRatio * 100)"
          @pointerdown="startSplitResize"
          @pointermove="moveSplitResize"
          @pointerup="endSplitResize"
          @pointercancel="endSplitResize"
          @lostpointercapture="endSplitResize"
          @keydown.left.right.home.end.prevent="resizeSplitWithKeyboard"
        />
        <div
          v-if="!loadingTab && !bufferedOpening && seekingFile"
          class="document-loading document-seeking"
          role="status"
        >
          <div class="document-seeking-message">
            <span
              class="document-seeking-spinner"
              aria-hidden="true"
            />
            <span>{{ t('largeFile.locating') }}</span>
            <el-button
              class="document-seeking-cancel"
              size="small"
              text
              @mousedown.prevent
              @click="renderedEditor?.takeLargeFileScrollControl()"
              @keydown.esc.prevent.stop="renderedEditor?.takeLargeFileScrollControl()"
            >
              {{ t('common.cancel') }}
            </el-button>
          </div>
        </div>
      </div>
      <div
        v-if="largeFile && largeFile.bufferedViewportPartial !== false && !preferences.hideScrollbar"
        :key="largeFile.id"
        class="large-file-scroll-track"
      >
        <div
          ref="largeFileScrollbar"
          class="large-file-scrollbar"
          aria-hidden="true"
          @scroll.passive="scrollLargeFile"
          @scrollend="renderedEditor?.finishLargeFileSeek()"
        >
          <div />
        </div>
        <div
          class="large-file-scroll-control"
          role="scrollbar"
          tabindex="0"
          aria-controls="buffered-document-body"
          aria-orientation="vertical"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-label="largeFile.filename"
          :aria-valuenow="Math.round(scrollProgress * 100)"
          @pointerdown="startScrollbarDrag"
          @pointermove="moveScrollbarThumb"
          @pointerup="releaseScrollbarThumb"
          @lostpointercapture="finishScrollbarDrag"
          @keydown="scrollbarKeydown"
          @wheel.prevent="scrollbarWheel"
        >
          <div class="large-file-scroll-thumb" :style="{ top: `calc(${scrollProgress} * (100% - var(--scroll-thumb-height)))` }" />
        </div>
      </div>
      <div
        v-if="loadingTab || bufferedOpening"
        class="document-loading document-opening"
        role="status"
      >
        {{ t('editor.tabs.loadingDocument', { name: (loadingTab ?? bufferedOpening)?.filename }) }}
      </div>
    </div>
    <div class="editor-footer">
      <tab-notifications />
      <div
        ref="formatToolbarFeedback"
        class="format-toolbar-feedback"
        :class="{ 'format-toolbar-feedback-visible': formatToolbarUndoVisible }"
        @mouseenter="pauseFormatToolbarUndo"
        @mouseleave="scheduleFormatToolbarUndo"
      >
        <span role="status">{{ formatToolbarUndoVisible ? t('preferences.editor.layout.formatToolbar.closed') : '' }}</span>
        <button
          v-if="formatToolbarUndoVisible"
          ref="formatToolbarUndoButton"
          type="button"
          :aria-disabled="formatToolbarSaving || undefined"
          @focus="pauseFormatToolbarUndo"
          @blur="scheduleFormatToolbarUndo"
          @click="setFormatToolbarVisibility(true, $event.detail === 0)"
        >
          {{ t('menu.edit.undo') }}
        </button>
      </div>
      <div
        v-if="store.currentFile && !loadingTab"
        class="document-status"
      >
        <slot name="document-actions" />
        <document-statistics
          :pathname="store.currentFile.pathname"
          :word-count="store.currentFile.wordCount"
          :selection-word-count="store.selectionWordCount"
          :statistics-unavailable="store.currentFile.largeFileEdits !== undefined && !store.currentFile.bufferedDocumentComplete"
          :is-saved="store.currentFile.isSaved"
          :read-only="store.currentFile.readOnly"
          :mode-changing="store.currentFile.modeChanging"
          @toggle-reading="store.SET_READ_ONLY(store.currentFile.id, $event)"
        />
        <document-image-status
          :document-id="store.currentFile.id"
          :embedded="imageCounts.embedded"
          :pending="imageCounts.pending"
          :progress="progress"
          :menu-item="imageMenuItem"
          @convert="convertCurrentImages"
        />
      </div>
    </div>
    <code-block-theme-menu
      v-if="store.currentFile && (!sourceCode || showSplitPreview)"
      :key="store.currentFile.id"
    />
    <heading-link-picker v-if="headingLink" :request="headingLink" @close="headingLink = null" />
    <embedded-image-dialog
      v-if="embeddedImage"
      :image="embeddedImage"
      :initial-tab="initialTab"
      @close="embeddedImage = null"
    />
  </div>
</template>

<script setup lang="ts">
import { MIN_EDITOR_WIDTH } from '@/util/editorLayout'
import Tabs from './tabs.vue'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, shallowReactive, watch } from 'vue'
import { embedDocumentImages, imagePasteJobs } from '@/services/pastedImages'
import notice from '@/services/notification'
import { t } from '@/i18n'
import DocumentStatistics from '../titleBar/documentStatistics.vue'
import DocumentImageStatus from './documentImageStatus.vue'
import { imageDestinationEdits, isInlineImage } from '@/util/documentImages'
import type { MediaEditor } from '@/services/batchMedia'
import { findDocumentImages, type IEmbeddedImageEdit } from '@muyajs/core'
import { setSplitTabActivation, useEditorStore, type PrepareTabActivation } from '@/store/editor'
import { documentVideos } from '@/util/videoAttachments'
import EmbeddedImageDialog from './embeddedImageDialog.vue'
import { dragOriginal, showImageMenu, type EmbeddedTab, reportImageError } from '@/util/embeddedImageActions'
import HeadingLinkPicker from './headingLinkPicker.vue'
import CodeBlockThemeMenu from './codeBlockThemeMenu.vue'
import type { HeadingLinkRequest } from '@/util/headingLinks'
import Editor from './editor.vue'
import SourceCode from './sourceCode.vue'
import TopFormatToolbar from './topFormatToolbar.vue'
import type { ToolbarAction } from './formatToolbarCommands'
import TabNotifications from './notifications.vue'
import { useSplitResize } from './useSplitResize'
import { LARGE_TAB_MARKDOWN_CHARS, onTabHover } from '@/services/tabPrewarm'
import { usePreferencesStore } from '@/store/preferences'
import type { LargeFileSourceWindow } from './largeFileViewport'
import type { IFileState } from '@shared/types/files'
import { usesMarkdownViewport } from '@shared/types/files'
import type { UserPreferences } from '@shared/types/preferences'
const SplitPreview = defineAsyncComponent(() => import('./splitPreview.vue'))

const props = defineProps<{
  markdown: string
  // Tab cursor payloads cross the store boundary as unknown.
  cursor: unknown
  muyaIndexCursor?: unknown
  sourceCode: boolean
  splitSourcePosition?: UserPreferences['splitSourcePosition']
  showTabBar: boolean
  textDirection: string
  platform: string
}>()

const embeddedImage = shallowRef<IEmbeddedImageEdit | null>(null)
const initialTab = shallowRef<EmbeddedTab>('preview')
function handleImage(image: IEmbeddedImageEdit, event?: MouseEvent) {
  if (store.currentFile) image = documentVideos(store.currentFile.id).edit(image)
  const open = (tab: EmbeddedTab) => {
    initialTab.value = tab
    embeddedImage.value = image
  }
  if (event?.type === 'dragstart') dragOriginal(image.src, image.name, image.kind)
  else if (event?.type === 'contextmenu') void showImageMenu(image, event, open).catch(error => reportImageError(error, image.kind))
  else open('preview')
}
const headingLink = shallowRef<HeadingLinkRequest | null>(null)
watch(headingLink, request => renderedEditor.value?.requestOutline(!!request && !request.file))
const store = useEditorStore()
const preferences = usePreferencesStore()
const largeFile = computed(() => usesMarkdownViewport(store.currentFile) ? store.currentFile ?? undefined : undefined)
const largeFileWindow = shallowRef<LargeFileSourceWindow>()
const largeFileSyntax = shallowRef<LargeFileSourceWindow['syntax']>()
const activeSourceWindow = computed(() =>
  largeFileWindow.value?.documentId === largeFile.value?.id ? largeFileWindow.value : undefined)
const largeFileMarkdown = ref('')
const largeFileScrollbar = ref<HTMLElement | null>(null)
const seekingFile = shallowRef<IFileState>()
const mountedBufferedId = ref<string>()
const bufferedOpening = computed(() => largeFile.value?.id !== mountedBufferedId.value ? largeFile.value : undefined)
const scrollProgress = ref(0)
let scrollbarDrag: { pointer: number; offset: number } | undefined
let appliedScrollbarTop: number | undefined
let pendingOpenSeek: number | undefined
watch(() => largeFile.value?.id, id => {
  scrollProgress.value = 0
  scrollbarDrag = undefined
  appliedScrollbarTop = undefined
  pendingOpenSeek = undefined
  if (largeFileWindow.value?.documentId !== id) {
    largeFileWindow.value = undefined
    largeFileSyntax.value = undefined
  }
  if (seekingFile.value?.id !== id) seekingFile.value = undefined
  if (mountedBufferedId.value !== id) mountedBufferedId.value = undefined
}, { flush: 'sync' })
watch(() => props.sourceCode, () => {
  if (largeFile.value) mountedBufferedId.value = undefined
})
watch(largeFileScrollbar, bar => {
  appliedScrollbarTop = undefined
  if (bar) positionLargeFileScrollbar(bar)
}, { flush: 'post' })

function showLargeFileSource(view: LargeFileSourceWindow): void {
  if (view.documentId !== largeFile.value?.id) return
  largeFileMarkdown.value = view.markdown
  largeFileSyntax.value = view.syntax
  largeFileWindow.value = view
  void nextTick(() => {
    if (view !== activeSourceWindow.value || !props.sourceCode) return
    showLargeFileMounted(view.documentId)
    // The source viewport can take DOM focus once document opening releases inert.
    if (view.focus && !documentBody.value?.inert) sourceEditor.value?.focusBufferedWindow(view)
  })
}

function updateLargeFileSyntax(id: string, revision: number, syntax: LargeFileSourceWindow['syntax']): void {
  if (activeSourceWindow.value?.documentId === id && activeSourceWindow.value.revision === revision)
    largeFileSyntax.value = syntax
}

function showLargeFileMounted(id: string): void {
  if (id !== largeFile.value?.id) return
  mountedBufferedId.value = id
  if (pendingOpenSeek === undefined) return
  // The mount event fires before the editor finishes installing its scroll anchors.
  void nextTick(() => {
    if (id !== mountedBufferedId.value || pendingOpenSeek === undefined) return
    const progress = pendingOpenSeek
    pendingOpenSeek = undefined
    renderedEditor.value?.seekLargeFile(progress, true)
  })
}

function editLargeFileSource(revision: number, markdown: string): void {
  renderedEditor.value?.editLargeFileSource(revision, markdown)
}
function selectBufferedSource(start: number, end: number): void {
  sourceEditor.value?.selectBufferedRange(start, end)
}
function forwardBufferedComposition(active: boolean, text?: string): void {
  renderedEditor.value?.largeFileComposition(active, text)
}

function rememberLargeFileSelection(revision: number, anchor: number, focus: number, anchorSticky?: string, focusSticky?: string): void {
  renderedEditor.value?.rememberLargeFileSelection(revision, anchor, focus, anchorSticky, focusSticky)
}

function showLargeFileProgress(id: string, progress: number): void {
  if (id !== largeFile.value?.id || scrollbarDrag || pendingOpenSeek !== undefined) return
  scrollProgress.value = progress
  const bar = largeFileScrollbar.value
  if (bar) positionLargeFileScrollbar(bar)
}

function showLargeFileSeeking(id: string, loading: boolean): void {
  if (id === largeFile.value?.id) seekingFile.value = loading ? largeFile.value : undefined
}

function positionLargeFileScrollbar(bar: HTMLElement): void {
  const top = scrollProgress.value * (bar.scrollHeight - bar.clientHeight)
  if (Math.abs(bar.scrollTop - top) < 1) return
  bar.scrollTop = top
  appliedScrollbarTop = bar.scrollTop
}

function scrollLargeFile(event: Event): void {
  const bar = largeFileScrollbar.value
  if (!bar || event.currentTarget !== bar) return
  if (appliedScrollbarTop !== undefined && Math.abs(bar.scrollTop - appliedScrollbarTop) < 1) return
  appliedScrollbarTop = undefined
  const max = bar.scrollHeight - bar.clientHeight
  if (max <= 0) return
  seekFromScrollbar(bar.scrollTop / max)
}

function seekFromScrollbar(progress: number): void {
  scrollProgress.value = Math.min(Math.max(progress, 0), 1)
  const bar = largeFileScrollbar.value
  if (bar) positionLargeFileScrollbar(bar)
  if (bufferedOpening.value || pendingOpenSeek !== undefined) {
    pendingOpenSeek = scrollProgress.value
    return
  }
  renderedEditor.value?.seekLargeFile(scrollProgress.value)
}

function startScrollbarDrag(event: PointerEvent): void {
  const control = event.currentTarget as HTMLElement
  const thumb = control.firstElementChild
  if (event.button !== 0 || !event.isPrimary || !thumb) return
  const bounds = thumb.getBoundingClientRect()
  scrollbarDrag = { pointer: event.pointerId, offset: event.target === thumb ? event.clientY - bounds.top : bounds.height / 2 }
  control.setPointerCapture(event.pointerId)
  if (event.target !== thumb) moveScrollbarThumb(event)
}

function moveScrollbarThumb(event: PointerEvent): void {
  if (scrollbarDrag?.pointer !== event.pointerId) return
  const control = event.currentTarget as HTMLElement
  const bounds = control.getBoundingClientRect()
  const travel = bounds.height - (control.firstElementChild?.getBoundingClientRect().height ?? 0)
  if (travel <= 0) return
  const progress = Math.min(Math.max((event.clientY - bounds.top - scrollbarDrag.offset) / travel, 0), 1)
  if (progress !== scrollProgress.value) seekFromScrollbar(progress)
}

function releaseScrollbarThumb(event: PointerEvent): void {
  moveScrollbarThumb(event)
  finishScrollbarDrag(event)
}

function finishScrollbarDrag(event: PointerEvent): void {
  if (scrollbarDrag?.pointer !== event.pointerId) return
  scrollbarDrag = undefined
  renderedEditor.value?.finishLargeFileSeek()
}

function scrollbarKeydown(event: KeyboardEvent): void {
  const steps: Record<string, number> = { ArrowUp: -0.01, ArrowDown: 0.01, PageUp: -0.1, PageDown: 0.1, Home: -1, End: 1 }
  if (!Object.hasOwn(steps, event.key)) return
  event.preventDefault()
  seekFromScrollbar(scrollProgress.value + steps[event.key])
}

function scrollbarWheel(event: WheelEvent): void {
  seekFromScrollbar(scrollProgress.value + Math.sign(event.deltaY) * 0.01)
}
const documentBody = ref<HTMLElement | null>(null)
const loadingTab = computed(() => {
  const id = store.pendingTabSelection?.id
  if (!id) return undefined
  const file = store.tabs.find(tab => tab.id === id)
  return file && (usesMarkdownViewport(file) || file.markdown.length >= LARGE_TAB_MARKDOWN_CHARS) ? file : undefined
})
const showSplitPreview = computed(() => !!props.splitSourcePosition && props.sourceCode)
const formatToolbar = ref<InstanceType<typeof TopFormatToolbar> | null>(null)
const formatToolbarExpanded = ref(false)
const formatToolbarSaving = ref(false)
const formatToolbarUndoVisible = ref(false)
const formatToolbarFeedback = ref<HTMLElement | null>(null)
const formatToolbarUndoButton = ref<HTMLButtonElement | null>(null)
let formatToolbarUndoTimer: ReturnType<typeof setTimeout> | undefined
const showFormatToolbar = computed(() => preferences.showTopFormatToolbar && !preferences.focus &&
  !!store.currentFile && !store.currentFile.readOnly &&
  (!props.sourceCode || showSplitPreview.value))
const formatToolbarActive = computed(() => showFormatToolbar.value && formatToolbarExpanded.value &&
  !loadingTab.value && !bufferedOpening.value && !seekingFile.value &&
  !store.currentFile?.modeChanging && !store.currentFile?.largeFileSaving && !store.currentFile?.bufferedHistoryRebasing)
watch(showFormatToolbar, visible => {
  if (!visible) formatToolbarExpanded.value = false
}, { flush: 'sync' })
watch(() => preferences.showTopFormatToolbar, enabled => {
  if (enabled) hideFormatToolbarUndo()
}, { flush: 'sync' })
let focusedSource: HTMLElement | undefined
// Release inert before file-changed runs. CodeMirror keeps the same input across document swaps.
watch([documentBody, loadingTab, bufferedOpening], ([body, switchingTab, openingBuffer]) => {
  if (!body) return
  const loading = switchingTab ?? openingBuffer
  if (loading && !body.inert && showSplitPreview.value) {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && body.contains(focused) && focused.closest('.source-code')) {
      focusedSource = focused
    }
  }
  body.inert = !!loading
  if (!loading && focusedSource) {
    const input = focusedSource
    focusedSource = undefined
    void nextTick(() => {
      if (!body.inert && input.isConnected && document.activeElement === document.body) input.focus({ preventScroll: true })
    })
  }
}, { flush: 'sync' })
const {
  sourceRatio: splitSourceRatio, leftRatio: leftPaneRatio, minPaneRatio, resizing: splitResizing,
  startResize: startSplitResize, moveResize: moveSplitResize, endResize: endSplitResize,
  resizeWithKeyboard: resizeSplitWithKeyboard
} = useSplitResize(documentBody, showSplitPreview, () => props.splitSourcePosition === 'right')
const sourceEditor = ref<InstanceType<typeof SourceCode> | null>(null)
const renderedEditor = ref<InstanceType<typeof Editor> | null>(null)
const splitPreviewView = ref<InstanceType<typeof SplitPreview> | null>(null)
const canActivateImmediately = (file: IFileState): boolean =>
  usesMarkdownViewport(file) ? renderedEditor.value?.isBufferedTabReady(file) ?? false : (props.sourceCode
    ? splitPreviewView.value?.canActivateImmediately?.(file) ?? false
    : renderedEditor.value?.canActivateImmediately(file) ?? false)
const prepareTabActivation: PrepareTabActivation = (file, isPending) => {
  if (usesMarkdownViewport(file)) return renderedEditor.value?.prewarmBufferedTab(file)
  return props.sourceCode ? splitPreviewView.value?.prepareTabActivation(file, isPending) :
    renderedEditor.value?.prepareTabActivation(file, isPending)
}
const stopHoverPrewarm = onTabHover(id => {
  const file = store.tabs.find(tab => tab.id === id)
  if (file && !store.pendingTabSelection) void renderedEditor.value?.prewarmBufferedTab(file)
})
onMounted(() => {
  setSplitTabActivation({ canActivateImmediately, prepareTabActivation })
  renderedEditor.value?.setBufferedSourceAccess(
    () => sourceEditor.value?.getSourceScroller() ?? undefined,
    (x, y) => sourceEditor.value?.getBufferedPointerOffset(x, y),
    offset => sourceEditor.value?.getBufferedSourceAnchor(offset),
    () => sourceEditor.value?.stopEndFollow()
  )
})
onBeforeUnmount(() => {
  stopHoverPrewarm()
  setSplitTabActivation(null)
  pauseFormatToolbarUndo()
})
const activeEditor = computed(() => props.sourceCode ? sourceEditor.value : renderedEditor.value)
const formatToolbarState = computed(() => {
  if (!formatToolbarActive.value) return null
  const state = activeEditor.value?.formatToolbarState
  return renderedEditor.value?.canFormatViewportSelection() ? state ?? null : null
})

function runFormatToolbarAction(action: ToolbarAction): void {
  if (formatToolbarActive.value && renderedEditor.value?.canFormatViewportSelection())
    activeEditor.value?.runFormatToolbarAction(action)
}

function pauseFormatToolbarUndo(): void {
  clearTimeout(formatToolbarUndoTimer)
}

function hideFormatToolbarUndo(): void {
  pauseFormatToolbarUndo()
  formatToolbarUndoVisible.value = false
}

function scheduleFormatToolbarUndo(): void {
  pauseFormatToolbarUndo()
  if (formatToolbarUndoVisible.value && !formatToolbarFeedback.value?.matches(':hover, :focus-within'))
    formatToolbarUndoTimer = setTimeout(hideFormatToolbarUndo, 8000)
}

async function setFormatToolbarVisibility(enabled: boolean, moveFocus: boolean): Promise<void> {
  if (formatToolbarSaving.value || preferences.showTopFormatToolbar === enabled) return
  formatToolbarSaving.value = true
  try {
    const result = await window.electron.ipcRenderer.invoke('mt::preferences::update', { showTopFormatToolbar: enabled })
    if (result.status !== 'persisted') throw new Error(result.reason)
    preferences.SET_USER_PREFERENCE({ showTopFormatToolbar: result.preferences.showTopFormatToolbar })
    if (!formatToolbarFeedback.value) return

    if (enabled) {
      formatToolbarExpanded.value = showFormatToolbar.value
    } else {
      formatToolbarUndoVisible.value = true
      scheduleFormatToolbarUndo()
    }
    if (moveFocus) {
      await nextTick()
      if (enabled) formatToolbar.value?.focusCloseButton()
      else formatToolbarUndoButton.value?.focus({ preventScroll: true })
    }
  } catch {
    void notice.notify({ type: 'error', message: t('preferences.general.startup.failure') })
  } finally {
    formatToolbarSaving.value = false
  }
}

const applyMediaEdits: MediaEditor = (id, prepare) => {
  const view = props.sourceCode ? sourceEditor.value : renderedEditor.value
  if (!view) throw new Error(t('batchMedia.changed'))
  view.applyMediaEdits(id, prepare)
}
defineExpose({ applyMediaEdits, bufferedOpening })
const imageCounts = shallowRef({ embedded: 0, pending: 0 })
const imageCountsCache = new Map<string, { markdown: string; counts: { embedded: number; pending: number } }>()
const computeImageCounts = (markdown: string): { embedded: number; pending: number } => {
  const images = findDocumentImages(markdown)
  const pending = images.filter(image => !isInlineImage(image.src)).length
  return { embedded: images.length - pending, pending }
}
watch([() => store.currentFile?.id, () => props.markdown, () => largeFile.value?.bufferedDocumentComplete], ([id, markdown, complete], previous, onCleanup) => {
  if (!id || (largeFile.value && !complete)) {
    imageCounts.value = { embedded: 0, pending: 0 }
    return
  }
  const text = markdown ?? ''
  const cached = imageCountsCache.get(id)
  if (cached && cached.markdown === text) {
    imageCounts.value = cached.counts
    return
  }
  // Never run a synchronous micromark full-document scan on the tab-switch click stack.
  const refresh = () => {
    const counts = computeImageCounts(text)
    imageCountsCache.set(id, { markdown: text, counts })
    if (store.currentFile?.id === id && (props.markdown ?? '') === text) {
      imageCounts.value = counts
    }
  }
  if (id !== previous?.[0]) {
    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(refresh, { timeout: 200 })
      onCleanup(() => cancelIdleCallback(handle))
    } else {
      const timer = setTimeout(refresh, 0)
      onCleanup(() => clearTimeout(timer))
    }
  } else {
    const timer = setTimeout(refresh, 160)
    onCleanup(() => clearTimeout(timer))
  }
}, { immediate: true })

const busy = shallowReactive(new Set<string>())
const ready = shallowReactive(new Map<string, { pathname?: string | null; converted: Map<string, string> }>())
const imageMenuItem = computed(() => {
  const tab = store.currentFile
  const count = imageCounts.value.pending
  const key = count ? 'convertAll' : imageCounts.value.embedded ? 'allEmbedded' : 'noImages'
  return {
    id: 'embedDocumentImages',
    label: t('documentImages.' + key, { count }),
    enabled: !!tab && !tab.readOnly && !tab.modeChanging && count > 0 && !busy.has(tab.id),
    click: () => { if (tab?.id === store.currentFile?.id) void convertCurrentImages() }
  }
})

async function convertCurrentImages() {
  const tab = store.currentFile
  if (!tab || tab.readOnly || tab.modeChanging || busy.has(tab.id)) return
  store.flushActiveEditor()
  const sources = findDocumentImages(tab.markdown).map(image => image.src).filter(src => !isInlineImage(src))
  if (!sources.length) return
  const { id, pathname } = tab
  busy.add(id)
  try {
    const converted = await embedDocumentImages(sources, tab)
    if (converted.size && store.tabs.some(file => file.id === id)) ready.set(id, { pathname, converted })
  } finally {
    busy.delete(id)
  }
}

// A tab can change editors during a download. Commit through its live editor so undo and concurrent typing survive.
watch([() => store.currentFile, () => props.sourceCode ? sourceEditor.value : renderedEditor.value,
  () => store.currentFile && ready.get(store.currentFile.id)], ([tab, view, result]) => {
  if (!tab || !view || !result) return
  ready.delete(tab.id)
  if (!tab.readOnly && !tab.modeChanging && tab.pathname === result.pathname) {
    view.applyMediaEdits(tab.id, markdown => imageDestinationEdits(markdown, result.converted))
  }
}, { flush: 'post' })
watch(() => store.tabs.map(tab => tab.id), ids => {
  const live = new Set(ids)
  for (const id of ready.keys()) if (!live.has(id)) ready.delete(id)
  for (const id of imageCountsCache.keys()) if (!live.has(id)) imageCountsCache.delete(id)
})
const progress = computed(() => {
  const totals = { completed: 0, total: 0, failed: 0 }
  for (const job of imagePasteJobs) {
    if (!job.visible || job.tabId !== store.currentFile?.id) continue
    totals.completed += job.completed
    totals.total += job.total
    totals.failed += job.failed
  }
  return totals
})
watch([() => props.sourceCode, () => store.currentFile?.id, () => store.currentFile?.readOnly], () => {
  embeddedImage.value = null
  headingLink.value = null
})

</script>

<style scoped>
.editor-footer {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: none;
}
.format-toolbar-feedback {
  position: absolute;
  inset-block-end: calc(100% + 52px);
  left: 50%;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: calc(100% - 24px);
  width: max-content;
  color: var(--editorColor80);
  font-size: 12px;
  overflow-wrap: anywhere;
  transform: translateX(-50%);
  pointer-events: none;
}
.format-toolbar-feedback-visible {
  padding: 4px 6px 4px 10px;
  border: 1px solid var(--floatBorderColor);
  border-radius: 7px;
  background: var(--floatBgColor);
  pointer-events: auto;
}
.format-toolbar-feedback button {
  min-height: 24px;
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--themeColor);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.format-toolbar-feedback button:is(:hover, :focus-visible) {
  background: var(--floatHoverColor);
}
@media (pointer: coarse) {
  .format-toolbar-feedback button {
    min-width: 44px;
    min-height: 44px;
  }
}
.document-status {
  position: absolute;
  inset-inline-end: 16px;
  bottom: calc(100% + 14px);
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border: 1px solid var(--floatBorderColor);
  border-radius: 10px;
  background: var(--floatBgColor);
  box-shadow: 0 2px 9px var(--editorColor10);
  color: var(--editorColor);
  font-variant-numeric: tabular-nums;
}
.editor-with-tabs {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  container-type: inline-size;
  display: flex;
  flex-direction: column;

  overflow: hidden;
  background: var(--editorBgColor);
  & > .container {
    display: flex;
    position: relative;
    min-height: 0;
    flex: 1;
    overflow-x: auto;
    overflow-y: hidden;
  }
}
.document-body {
  position: relative;
  flex: 1;
  min-width: var(--editor-min-width);
  container-type: inline-size;
  height: 100%;
  overflow: hidden;
}
.large-file-scroll-track {
  --scroll-thumb-height: 18px;
  position: relative;
  z-index: 4;
  flex: 0 0 8px;
  background: var(--floatHoverColor);
  user-select: none;
}
.large-file-scrollbar, .large-file-scroll-control {
  position: absolute;
  inset: 0;
}
.large-file-scrollbar {
  overflow: hidden scroll;
  scrollbar-width: none;
}
.large-file-scrollbar > div {
  width: 1px;
  height: 8000000px;
}
.large-file-scroll-control {
  touch-action: none;
}
.large-file-scroll-control:focus-visible {
  outline: 1px solid var(--themeColor);
  outline-offset: -1px;
}
.large-file-scroll-thumb {
  position: absolute;
  inset-inline: 0;
  height: var(--scroll-thumb-height);
  background: var(--editorColor30);
}
.large-file-scroll-control:hover .large-file-scroll-thumb,
.large-file-scroll-control:active .large-file-scroll-thumb {
  background: var(--editorColor50);
}
.large-file-document :deep(.split-preview::-webkit-scrollbar:vertical) {
  display: none;
}
.split-view {
  --split-source-width: calc((100% - 1px) * var(--split-source-ratio, 0.5));
  display: grid;
  grid-template-columns: var(--split-source-width) 1px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  grid-template-areas: 'source divider preview';
  direction: ltr;
  background: var(--editorColor10);
}
.split-view.source-right {
  grid-template-columns: minmax(0, 1fr) 1px var(--split-source-width);
  grid-template-areas: 'preview divider source';
}
.split-view > .source-code {
  grid-area: source;
}
.split-view > .split-preview-pane {
  grid-area: preview;
  background: var(--editorBgColor);
}
.split-resize-handle {
  position: relative;
  z-index: 2;
  grid-area: divider;
  justify-self: center;
  width: 11px;
  cursor: col-resize;
  touch-action: none;
}
.split-resize-handle::before {
  position: absolute;
  inset: 0 5px;
  background: var(--editorColor10);
  content: '';
}
.split-resize-handle:hover::before,
.split-resize-handle:focus-visible::before,
.split-resizing > .split-resize-handle::before {
  background: var(--themeColor);
}
.split-resize-handle:focus-visible::before {
  inset-inline: 4px;
}
.split-resizing {
  cursor: col-resize;
  user-select: none;
}
.document-loading {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--editorBgColor);
  color: var(--editorColor60);
  font-size: 13px;
  overflow-wrap: anywhere;
  text-align: center;
}
.document-opening {
  pointer-events: none;
}
.document-loading.document-seeking {
  align-items: end;
  background: transparent;
  color: var(--editorColor);
  pointer-events: none;
}
.document-seeking-message {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: 8px;
  background: var(--floatBgColor);
  box-shadow: var(--floatShadow);
}
.document-seeking-cancel {
  pointer-events: auto;
}
.document-seeking-spinner {
  flex: 0 0 16px;
  height: 16px;
  box-sizing: border-box;
  border: 2px solid var(--editorColor30);
  border-top-color: var(--editorColor);
  border-radius: 50%;
  animation: document-seeking-spin 0.8s linear infinite;
}
@keyframes document-seeking-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .document-seeking-spinner { animation: none; }
}
</style>

<style>
.mu-embedded-image:not(.mu-embedded-picture),
.embedded-image-chip {
  display: inline-flex;
  align-items: center;
  border: 1px solid;
  border-radius: 4px;
  padding: 0.1em 0.45em;
  font: 0.85em var(--codeFontFamily, monospace);
  vertical-align: middle;
  cursor: pointer;
}
.mu-embedded-image:not(.mu-embedded-picture) {
  border-color: var(--editorColor10);
  background: var(--floatHoverColor);
  color: var(--editorColor);
  flex-direction: column;
  max-width: 100%;
}
.embedded-image-chip {
  color: inherit;
  border-color: color-mix(in srgb, currentColor 25%, transparent);
  background: color-mix(in srgb, currentColor 8%, transparent);
}
.mu-embedded-video video {
  max-width: 100%;
  max-height: 36vh;
  object-fit: contain;
  cursor: default;
}
.mu-embedded-video > button {
  max-width: 100%;
  border: 0;
  padding: 0.15em 0.4em;
  background: transparent;
  color: inherit;
  font: inherit;
  overflow-wrap: anywhere;
  cursor: grab;
}
.mu-embedded-video > button:is(:hover, :focus-visible) {
  text-decoration: underline;
}
</style>
