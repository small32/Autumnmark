<template>
  <div class="editor-container">
    <title-bar
      :filename="filename"
      :active="windowActive"
      :platform="platform"
      :is-saved="isSaved"
    />

    <div class="editor-workspace">
      <side-bar
        v-if="init"
        @open-history="preferredHistoryType = 'document'"
      />

      <div class="editor-middle">
        <recent v-if="!hasCurrentFile && init" />
        <editor-with-tabs
          v-if="hasCurrentFile && init"
          ref="editorView"
          :markdown="markdown"
          :cursor="cursor"
          :muya-index-cursor="muyaIndexCursor"
          :source-code="sourceCode"
          :split-source-position="preferencesStore.editorLayout === 'split' && !isCodePath(currentFile?.pathname) ? preferencesStore.splitSourcePosition : undefined"
          :show-tab-bar="showTabBar"
          :text-direction="textDirection"
          :platform="platform"
        />
        <command-palette />
        <about-dialog />
        <export-setting-dialog />
        <history-dialog
          v-if="preferredHistoryType"
          :filename="currentFile?.filename"
          @close="preferredHistoryType = null"
        >
          <document-versions
            :read="readMarkdown"
            :edit="editMarkdown"
            @close="preferredHistoryType = null"
          />
        </history-dialog>
        <rename />
        <import-modal
          v-if="showImport"
          v-model="showImport"
        />
        <batch-media-dialog
          v-if="batchMediaTarget"
          :target="batchMediaTarget"
          :edit="editMedia"
          @close="batchMediaTarget = null"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, watch, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useMainStore } from '@/store'
import { storeToRefs } from 'pinia'
import { addStyles, addThemeStyle, addCustomStyle, type AddStylesOptions } from '@/util/theme'
import { applyCodeBlockTheme } from '@/util/codeBlockTheme'
import Recent from '@/components/recent/index.vue'
import EditorWithTabs from '@/components/editorWithTabs/index.vue'
import { batchMediaTarget } from '@/contextMenu/batchMedia'
import type { MediaEditor } from '@/services/batchMedia'
import type { EditMarkdown } from '@shared/markdownEdits'
import { t } from '@/i18n'
import TitleBar from '@/components/titleBar/index.vue'
import SideBar from '@/components/sideBar/index.vue'
import AboutDialog from '@/components/about/index.vue'
import CommandPalette from '@/components/commandPalette/index.vue'
import ExportSettingDialog from '@/components/exportSettings/index.vue'
import Rename from '@/components/rename/index.vue'
import bus from '@/bus'
import { DEFAULT_STYLE } from '@/config'
import { prewarmSourceEditor } from '@/codeMirror'
import { useLayoutStore } from '@/store/layout'
import { useListenForMainStore } from '@/store/listenForMain'
import { usePreferencesStore } from '@/store/preferences'
import { useEditorStore } from '@/store/editor'
import { useCommandCenterStore } from '@/store/commandCenter'
import { useProjectStore } from '@/store/project'
import { useNotificationStore } from '@/store/notification'
import { startWindowSession } from '@/services/windowSession'
import { videoMime } from '@shared/embeddedImage'
import { isCodePath, usesSourceView } from '@shared/sourceView'

const BatchMediaDialog = defineAsyncComponent(() => import('@/components/batchMediaDialog.vue'))
const HistoryDialog = defineAsyncComponent(() => import('@/components/history/historyDialog.vue'))
const DocumentVersions = defineAsyncComponent(() => import('@/components/history/documentVersions.vue'))
const ImportModal = defineAsyncComponent(() => import('@/components/import/index.vue'))

const mainStore = useMainStore()
const editorView = ref<InstanceType<typeof EditorWithTabs>>()
const editMedia: MediaEditor = (id, prepare) => {
  if (!editorView.value) throw new Error(t('batchMedia.changed'))
  editorView.value.applyMediaEdits(id, prepare)
}
const readMarkdown = (id: string): string | undefined => editorView.value?.readMarkdown(id)
const editMarkdown: EditMarkdown = (id, prepare, options) => {
  if (!editorView.value) throw new Error(t('batchMedia.changed'))
  editorView.value.editMarkdown(id, prepare, options)
}
const editorStore = useEditorStore()
const preferencesStore = usePreferencesStore()
const layoutStore = useLayoutStore()
const projectStore = useProjectStore()
const listenForMainStore = useListenForMainStore()
const commandCenterStore = useCommandCenterStore()
const notificationStore = useNotificationStore()

const timer = ref<ReturnType<typeof setTimeout> | null>(null)
const showImport = ref(false)
const preferredHistoryType = ref<'document' | null>(null)

const { windowActive, platform, init } = storeToRefs(mainStore)
const { showTabBar } = storeToRefs(layoutStore)
const { theme, customCss, textDirection, zoom } = storeToRefs(preferencesStore)
const { currentFile } = storeToRefs(editorStore)
const sourceCode = computed(() => usesSourceView(currentFile.value, preferencesStore.isSourceMode))

watch(
  [() => !!currentFile.value?.readOnly, () => !!currentFile.value],
  ([readOnly, hasDocument]) => {
    window.electron.ipcRenderer.send('mt::update-document-mode', readOnly, hasDocument)
  },
  { immediate: true }
)

const filename = computed(() => currentFile.value?.filename)
const isSaved = computed(() => currentFile.value?.isSaved)
// `markdown` is read by `<editor-with-tabs>` whose prop is `required: true`.
// In template space we render that subtree only when `hasCurrentFile` is set,
// but vue-tsc can't see through the v-if guard — coalesce to '' so the prop
// type is `string`. The `<editor-with-tabs>` mount is still gated.
const markdown = computed<string>(() => currentFile.value?.markdown ?? '')
const cursor = computed(() => currentFile.value?.cursor)
// `muyaIndexCursor` is loosely typed as `unknown` on the editor store; the
// downstream prop expects `Object | undefined`. Cast at the boundary.
const muyaIndexCursor = computed<Record<string, unknown> | undefined>(
  () => currentFile.value?.muyaIndexCursor as Record<string, unknown> | undefined
)

const hasCurrentFile = computed<boolean>(() => {
  return currentFile.value?.markdown !== undefined
})

watch(() => preferencesStore.codeBlockTheme, applyCodeBlockTheme, { immediate: true })
watch(() => [theme.value, preferencesStore.localThemes] as const, ([id, library]) => addThemeStyle(id, library))

watch(customCss, (value, oldValue) => {
  if (value !== oldValue) {
    addCustomStyle({
      customCss: value
    })
  }
})

watch(zoom, (zoomValue) => {
  bus.emit('mt::window-zoom', zoomValue)
})

function fileDragKind(data: DataTransfer) {
  const items = Array.from(data.items).filter(item => item.kind === 'file')
  if (items.length > 1) return 'document'
  const type = items[0]?.type
  // Explorer can withhold the filename and MIME type until the drop.
  if (!type || type === 'application/octet-stream') return 'unknown'
  return /^(image|video)\//.test(type) ? 'media' : 'document'
}

function handleWindowDragOver(event: DragEvent) {
  const data = event.dataTransfer
  if (!data?.types.length) return
  if (data.types.includes('Files')) {
    const kind = fileDragKind(data)
    const overEditor = event.target instanceof Element && event.target.closest('.mu-editor, .source-code')
    event.preventDefault()
    if (kind === 'document') {
      if (timer.value) clearTimeout(timer.value)
      timer.value = setTimeout(() => { showImport.value = false }, 300)
      showImport.value = true
    }
    data.dropEffect = kind === 'media' && overEditor && currentFile.value?.readOnly ? 'none' : 'copy'
  } else if (!data.types.includes('text/uri-list')) {
    event.stopPropagation()
    data.dropEffect = 'none'
  }
}

function handleWindowDrop(event: DragEvent) {
  const data = event.dataTransfer
  if (!data?.types.includes('Files')) return
  const items = Array.from(data.items).filter(item => item.kind === 'file')
  const files = data.files.length
    ? Array.from(data.files)
    : items.map(item => item.getAsFile()).filter(file => file !== null)
  if (!files.length) return
  const mediaOnly = files.every(file => /^(image|video)\//.test(file.type) || videoMime(file.name))
  if (mediaOnly && !items.some(item => item.webkitGetAsEntry()?.isDirectory)) {
    if (!(event.target instanceof Element && event.target.closest('.mu-editor, .source-code'))) {
      event.preventDefault()
    }
    return
  }
  const paths = files.map(file => window.electron.webUtils.getPathForFile(file)).filter(Boolean)
  if (paths.length) {
    event.preventDefault()
    event.stopPropagation()
    showImport.value = false
    window.electron.ipcRenderer.send('mt::window::drop', paths)
  }
}

let stopSidebarContextMenu: (() => void) | undefined
let stopWindowSession: (() => void) | undefined
let stopEditListener: (() => void) | undefined
let stopViewListener: (() => void) | undefined
onUnmounted(() => {
  window.removeEventListener('dragover', handleWindowDragOver)
  window.removeEventListener('drop', handleWindowDrop, true)
  if (timer.value) clearTimeout(timer.value)
  stopSidebarContextMenu?.()
  stopWindowSession?.()
  stopEditListener?.()
  stopViewListener?.()
})

onMounted(async () => {
  if (window.marktext?.initialState) {
    preferencesStore.SET_USER_PREFERENCE(window.marktext.initialState)
  }

  mainStore.LISTEN_WIN_STATUS()
  const commandsReady = commandCenterStore.LISTEN_COMMAND_CENTER_BUS()
  layoutStore.LISTEN_FOR_LAYOUT()
  stopEditListener = listenForMainStore.LISTEN_FOR_EDIT()
  stopViewListener = listenForMainStore.LISTEN_FOR_VIEW()
  listenForMainStore.LISTEN_FOR_SHOW_DIALOG()
  listenForMainStore.LISTEN_FOR_PANDOC_EXPORT()
  listenForMainStore.LISTEN_FOR_PARAGRAPH_INLINE_STYLE()
  projectStore.LISTEN_FOR_UPDATE_PROJECT()
  projectStore.LISTEN_FOR_LOAD_PROJECT()
  stopSidebarContextMenu = projectStore.LISTEN_FOR_SIDEBAR_CONTEXT_MENU()
  preferencesStore.LISTEN_FOR_USER_PREFERENCE()
  window.electron.ipcRenderer.send('mt::ask-for-user-data')
  editorStore.LISTEN_SCREEN_SHOT()
  editorStore.LISTEN_FOR_READING_MODE()
  editorStore.LISTEN_FOR_SAVE_AS()
  editorStore.LISTEN_FOR_MOVE_TO()
  editorStore.LISTEN_FOR_SAVE()
  editorStore.REGISTER_EDITOR_COMMANDS()
  editorStore.LISTEN_FOR_RENAME()
  editorStore.LISTEN_FOR_SET_LINE_ENDING()
  editorStore.LISTEN_FOR_SET_ENCODING()
  editorStore.LISTEN_FOR_SET_FINAL_NEWLINE()
  editorStore.LISTEN_FOR_NEW_TAB()
  editorStore.LISTEN_FOR_CLOSE_TAB()
  editorStore.LISTEN_FOR_TAB_CYCLE()
  editorStore.LISTEN_FOR_SWITCH_TABS()
  editorStore.LISTEN_FOR_EXPORT_SUCCESS()
  editorStore.LISTEN_FOR_FILE_CHANGE()
  editorStore.LISTEN_WINDOW_ZOOM()
  editorStore.LISTEN_FOR_RELOAD_IMAGES()
  editorStore.LISTEN_FOR_CONTEXT_MENU()

  notificationStore.listenForNotification()

  const [stopSession] = await Promise.all([startWindowSession(), commandsReady])
  stopWindowSession = stopSession

  requestIdleCallback(() => {
    if (document.querySelector('.source-code')) return
    const { codeFontFamily, codeFontSize } = preferencesStore
    prewarmSourceEditor(codeFontFamily || DEFAULT_STYLE.codeFontFamily, codeFontSize)
  })

  window.addEventListener('dragover', handleWindowDragOver)
  window.addEventListener('drop', handleWindowDrop, true)

  nextTick(() => {
    // `initialState` from bootstrap carries nullable URL params (string|null);
    // `addStyles` requires non-null `theme` / `codeFontFamily` strings.
    // Coalesce against DEFAULT_STYLE for every nullable field.
    const init = window.marktext?.initialState
    const style: AddStylesOptions = {
      theme: init?.theme ?? DEFAULT_STYLE.theme,
      localThemes: preferencesStore.localThemes,
      codeFontFamily: init?.codeFontFamily ?? DEFAULT_STYLE.codeFontFamily,
      codeFontSize: init?.codeFontSize ?? DEFAULT_STYLE.codeFontSize,
      hideScrollbar: init?.hideScrollbar ?? DEFAULT_STYLE.hideScrollbar
    }
    addStyles(style)
  })
})
</script>

<style scoped>
.editor-container {
  --editorToolbarHeight: 36px;
  display: flex;
  flex-direction: column;
  position: absolute;
  inset: 0;
}
.editor-container .hide {
  z-index: -1;
  opacity: 0;
  position: absolute;
  left: -10000px;
}
.editor-workspace {
  display: flex;
  flex: 1;
  min-height: 0;
  /* Translucent sidebar themes need an opaque surface over the window backdrop. */
  background: var(--editorBgColor);
}

.editor-middle {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  position: relative;
}
</style>
