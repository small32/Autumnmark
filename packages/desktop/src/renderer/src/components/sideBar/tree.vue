<template>
  <div
    ref="treeView"
    class="tree-view"
  >
    <div
      v-if="openedFilesInSidebar"
      ref="openedFilesSection"
      class="opened-files"
    >
      <div class="title">
        <button
          type="button"
          class="plain-button opened-files-toggle"
          :aria-expanded="showOpenedFiles"
          aria-controls="sidebar-opened-files-list"
          @click.stop="toggleOpenedFiles()"
        >
          <el-icon
            class="icon-arrow"
            :class="{ fold: !showOpenedFiles }"
            :size="12"
            aria-hidden="true"
          >
            <ArrowRight />
          </el-icon>
          <span class="text-overflow">{{ t('sideBar.tree.openedFiles') }}</span>
        </button>
        <icon-tooltip :content="t('sideBar.tree.saveAll')">
          <button
            type="button"
            class="plain-button section-action"
            :aria-label="t('sideBar.tree.saveAll')"
            @click.stop="saveAll(false)"
          >
            <svg
              class="icon"
              aria-hidden="true"
            >
              <use xlink:href="#icon-save-all" />
            </svg>
          </button>
        </icon-tooltip>
        <icon-tooltip :content="t('sideBar.tree.closeAll')">
          <button
            type="button"
            class="plain-button section-action"
            :aria-label="t('sideBar.tree.closeAll')"
            @click.stop="saveAll(true)"
          >
            <svg
              class="icon"
              aria-hidden="true"
            >
              <use xlink:href="#icon-close-all" />
            </svg>
          </button>
        </icon-tooltip>
      </div>
      <div
        v-show="showOpenedFiles"
        id="sidebar-opened-files-list"
        ref="openedFilesList"
        class="opened-files-list"
        :style="{ maxHeight: `${openedFilesMaxHeight}px` }"
      >
        <transition-group name="list">
          <opened-file
            v-for="tab of tabs"
            :key="tab.id"
            :file="tab"
          />
        </transition-group>
      </div>
      <div
        v-if="showOpenedFiles && tabCount > MIN_VISIBLE_ROWS"
        ref="resizeHandle"
        class="opened-files-resize"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="t('sideBar.tree.resizeOpenedFiles')"
        :aria-valuenow="openedFilesMaxHeight"
        :aria-valuemin="minimumHeight"
        :aria-valuemax="maximumHeight"
        tabindex="0"
        @pointerdown="startResize"
        @pointermove="handleResizeMove"
        @pointerup="handleResizeEnd"
        @pointercancel="handleResizeEnd"
        @lostpointercapture="handleResizeEnd"
        @keydown="handleResizeKeydown"
      />
    </div>

    <div
      ref="treeWrapper"
      class="project-trees tree-wrapper"
      :aria-busy="movingTreeItem"
      :class="{ 'no-project': !roots.length }"
      tabindex="0"
      @mousedown="handleTreeMouseDown"
      @click="handleTreeClick"
      @focusout="handleTreeFocusOut"
      @keydown="handleTreeKeydown"
    >
      <h2
        v-if="roots.length"
        class="folder-section-title"
      >
        {{ t('sideBar.tree.folders') }}
      </h2>
      <div
        v-for="root in roots"
        :key="root.key"
        class="project-tree"
        :data-tree-root="root.key"
      >
        <div
          :ref="el => registerRootRow(root, el as HTMLElement | null)"
          class="project-root"
          :class="{
            active: activeItem?.pathname === root.tree.pathname,
            'multi-selected': projectStore.IS_MULTI_SELECTED(root.tree.pathname)
          }"
          :data-tree-path="root.tree.pathname"
          data-tree-directory="true"
          role="button"
          tabindex="0"
          :title="root.error || root.pathname"
          :aria-expanded="!root.tree.isCollapsed"
          @click.stop="handleRootClick($event, root)"
          @contextmenu.prevent="handleRootContextMenu($event, root)"
          @keydown="handleRootKeydown($event, root)"
        >
          <el-icon
            class="icon-arrow"
            :class="{ fold: root.tree.isCollapsed }"
            :size="12"
            aria-hidden="true"
          >
            <ArrowRight />
          </el-icon>
          <el-icon
            class="root-folder-icon"
            :size="16"
            aria-hidden="true"
          >
            <FolderOpened />
          </el-icon>
          <span class="text-overflow">{{ projectStore.ROOT_LABEL(root) }}</span>
        </div>
        <div
          v-show="!root.tree.isCollapsed"
          class="tree-contents"
        >
          <div
            v-if="root.status !== 'ready'"
            class="root-status"
            role="status"
          >
            {{
              t(
                root.status === 'loading'
                  ? 'sideBar.tree.loadingFolder'
                  : 'sideBar.tree.unavailableFolder'
              )
            }}
          </div>
          <folder
            v-for="folder of visibleFolders(root.tree.folders)"
            :key="folder.id"
            :folder="folder"
          />
          <input
            v-if="createCacheDirname === root.pathname"
            :ref="
              (el) => {
                if (el) input = el as HTMLInputElement
              }
            "
            v-model="nameInputValue"
            type="text"
            class="new-input"
            @keypress.enter="handleInputEnter"
          >
          <file
            v-for="file of visibleFiles(root.tree.files)"
            :key="file.id"
            :file="file"
          />
          <div
            v-if="
              root.status === 'ready' &&
                !root.tree.files.length &&
                !root.tree.folders.length &&
                createCacheDirname !== root.pathname
            "
            class="empty-project"
          >
            <span>{{ t('sideBar.tree.emptyProject') }}</span>
            <div class="centered-group">
              <button
                class="button-primary"
                @click.stop="createFile(root)"
              >
                {{ t('sideBar.tree.createFile') }}
              </button>
            </div>
          </div>
        </div>
      </div>
      <div
        v-if="!roots.length"
        class="open-project"
      >
        <div class="centered-group">
          <EmptyStateButton
            :label="t('sideBar.tree.openFolder')"
            @click="projectStore.ASK_FOR_OPEN_PROJECT()"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, provide, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { isCodePath } from '@shared/sourceView'
import { useProjectStore } from '@/store/project'
import { useEditorStore } from '@/store/editor'
import { useLayoutStore } from '@/store/layout'
import { usePreferencesStore } from '@/store/preferences'
import Folder from './treeFolder.vue'
import File from './treeFile.vue'
import { useHiddenSidebarFiles } from './useHiddenSidebarFiles'
import OpenedFile from './treeOpenedTab.vue'
import { MIN_VISIBLE_ROWS, useOpenedFilesResize } from './useOpenedFilesResize'
import { useTabReorder } from '../useTabReorder'
import { useTreeDragDrop } from './useTreeDragDrop'
import EmptyStateButton from '@/components/emptyStateButton.vue'
import IconTooltip from '@/components/iconTooltip/index.vue'
import bus from '../../bus'
import notice from '../../services/notification'
import { showRootContextMenu } from '../../contextMenu/sideBar'
import type { RootView } from '@/store/project'
import { useI18n } from 'vue-i18n'
import { ArrowRight, FolderOpened } from '@element-plus/icons-vue'
import { PATH_SEPARATOR } from '@/config'
import { isMac } from '@/util'
import { computeRevealScrollTop } from '@/util/revealTreeRow'
import {
  isEditableTarget,
  isInsideTreeScope,
  isNameInput,
  keepsSidebarSelection,
  shouldTrashSelection
} from './trashKey'
import { shouldRenameSelection } from './renameKey'
import { TREE_ROW_REGISTRY_KEY, toRowKey, type TreeRowRegistry } from './rowRegistry'
import type { TabDescriptor } from './types'

const { t } = useI18n()

const props = defineProps<{ tabs?: TabDescriptor[] }>()

const input = ref<HTMLInputElement | null>(null)
const treeWrapper = ref<HTMLDivElement | null>(null)

const rootRows = new Map<string, HTMLElement>()
const rowRegistry: TreeRowRegistry = new Map()
provide(TREE_ROW_REGISTRY_KEY, rowRegistry)

const projectStore = useProjectStore()
const editorStore = useEditorStore()
const layoutStore = useLayoutStore()
const showOpenedFiles = computed({
  get: () => layoutStore.openedFilesExpanded,
  set: (expanded) => layoutStore.SET_OPENED_FILES({ expanded })
})
const preferencesStore = usePreferencesStore()
const { visibleFiles, visibleFolders } = useHiddenSidebarFiles()

const { roots, createCache } = storeToRefs(projectStore)
const { clipboard } = storeToRefs(projectStore)
const { activeItem } = storeToRefs(projectStore)
const { renameCache } = storeToRefs(projectStore)
const { nameInputValue } = storeToRefs(projectStore)
const { openedFilesInSidebar } = storeToRefs(preferencesStore)

// The create cache is empty when no input is shown.
const createCacheDirname = computed<string | undefined>(() => {
  const cache = createCache.value as { dirname?: string }
  return cache.dirname
})

const tabCount = computed(() => props.tabs?.length ?? 0)

const {
  treeView,
  openedFilesSection,
  openedFilesList,
  resizeHandle,
  openedFilesMaxHeight,
  minimumHeight,
  maximumHeight,
  startResize,
  handleResizeMove,
  handleResizeEnd,
  handleResizeKeydown
} = useOpenedFilesResize(
  tabCount,
  computed(
    () =>
      openedFilesInSidebar.value &&
      showOpenedFiles.value &&
      layoutStore.showSideBar &&
      layoutStore.rightColumn === 'files'
  ),
  {
    preferredHeight: computed({
      get: () => layoutStore.openedFilesHeight,
      set: (preferredHeightPx) => layoutStore.SET_OPENED_FILES({ preferredHeightPx })
    }),
    persist: (preferredHeightPx) => layoutStore.SET_OPENED_FILES({ preferredHeightPx })
  }
)

useTabReorder(openedFilesList, openedFilesList, 'vertical')

const saveAll = (isClose: boolean): void => {
  editorStore.ASK_FOR_SAVE_ALL(isClose)
}

const createFile = (root: RootView): void => {
  projectStore.SELECT_SINGLE(root.tree)
  bus.emit('SIDEBAR::new', 'file')
}

const toggleRoot = (root: RootView): void => {
  projectStore.SELECT_SINGLE(root.tree)
  projectStore.SET_FOLDER_COLLAPSED(root.tree, !root.tree.isCollapsed)
}

const handleRootClick = (event: MouseEvent, root: RootView): void => {
  // Roots are single-select targets and cannot join a multi-selection, so
  // Ctrl/Cmd+click must not drop the current selection either.
  if (event.ctrlKey || event.metaKey) return
  toggleRoot(root)
}

const handleRootContextMenu = (
  event: { clientX: number; clientY: number },
  root: RootView
): void => {
  projectStore.CHANGE_ACTIVE_ITEM(root.tree)
  showRootContextMenu(
    event,
    !!clipboard.value,
    root.status === 'ready',
    () => {
      void window.electron.ipcRenderer.invoke('mt::project-remove-root', root.key)
    },
    () => {
      void window.electron.ipcRenderer.invoke('mt::project-retry-root', root.key)
    },
    root.tree
  )
}

const handleRootKeydown = (event: KeyboardEvent, root: RootView): void => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    toggleRoot(root)
  } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault()
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    handleRootContextMenu({ clientX: rect.left, clientY: rect.bottom }, root)
  }
}

const focusRoot = (key: unknown): void => {
  const row = typeof key === 'string' ? rootRows.get(key) : undefined
  if (row?.isConnected) row.focus()
  else document.querySelector<HTMLButtonElement>('.side-bar .add-folder-button')?.focus()
}

const registerRootRow = (root: RootView, row: HTMLElement | null): void => {
  const pathname = toRowKey(root.tree.pathname)
  if (row) {
    rootRows.set(root.key, row)
    rowRegistry.set(pathname, row)
  } else {
    rootRows.delete(root.key)
    rowRegistry.delete(pathname)
  }
}

const toggleOpenedFiles = (): void => {
  showOpenedFiles.value = !showOpenedFiles.value
}

const findRow = (pathname: string): HTMLElement | undefined => {
  const key = toRowKey(pathname)
  const row = rowRegistry.get(key)
  if (row) return row
  // Windows paths can differ in case.
  for (const [registered, element] of rowRegistry) {
    if (window.fileUtils.isSamePathSync(registered, key)) return element
  }
  return undefined
}

const scrollRowIntoView = (container: HTMLElement, row: HTMLElement): void => {
  const containerRect = container.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  const scrollTop = computeRevealScrollTop({
    rowTopInContent: rowRect.top - containerRect.top + container.scrollTop,
    rowHeight: rowRect.height,
    viewportHeight: container.clientHeight,
    scrollHeight: container.scrollHeight,
    scrollTop: container.scrollTop
  })
  if (scrollTop !== null) container.scrollTop = scrollTop
}

// An explicit reveal owns tree-update retries until the user navigates to another document or clicks the tree.
let explicitReveal: { pathname: string; select: boolean; documentId: string | undefined } | null = null
let revealVersion = 0

const revealPath = async (
  pathname: string | null | undefined,
  { force = false, select = false }: { force?: boolean; select?: boolean } = {}
): Promise<void> => {
  if (force) {
    if (!pathname) return
    explicitReveal = { pathname, select, documentId: editorStore.currentFile?.id }
  } else {
    if (projectStore.movingSource) return
    if (explicitReveal && explicitReveal.documentId === editorStore.currentFile?.id) {
      pathname = explicitReveal.pathname
      select = explicitReveal.select
      force = true
    } else explicitReveal = null
  }
  if (!pathname) return
  const version = ++revealVersion
  // Initial restoration keeps deliberate folds until the user navigates to another tab.
  if (!force && projectStore.restoringSession) return
  if (!force && !preferencesStore.autoRevealInSidebar) return
  const root = projectStore.FIND_ROOT(pathname)
  if (!root || root.status !== 'ready') return
  let node = projectStore.FIND_TREE_NODE(pathname)
  // Code files stay out of the tree. Keep the original reveal target for watcher retries.
  if (force && !node && isCodePath(pathname)) {
    let folder = window.path.dirname(projectStore.TREE_PATH(pathname))
    while (!node && folder !== root.pathname) {
      node = projectStore.FIND_TREE_NODE(folder)
      const parent = window.path.dirname(folder)
      if (parent === folder) break
      folder = parent
    }
    node ??= root.tree
    pathname = node.pathname
    if (node.isDirectory && node.isCollapsed) projectStore.SET_FOLDER_COLLAPSED(node, false)
  }
  if (!node) return
  if (root.tree.isCollapsed) {
    if (!force) return
    projectStore.SET_FOLDER_COLLAPSED(root.tree, false)
  }
  // Hidden views have no visible row to scroll into view.
  if (!layoutStore.showSideBar || layoutStore.rightColumn !== 'files') return
  if (node !== root.tree && !projectStore.REVEAL_PATH(pathname)) return
  if (select) projectStore.CHANGE_ACTIVE_ITEM(node)

  await nextTick()
  if (version !== revealVersion || (!force && projectStore.movingSource)) return
  const container = treeWrapper.value
  // Hidden views report a zero-size viewport.
  if (!container || container.offsetParent === null) return

  const row = findRow(projectStore.TREE_PATH(pathname))
  if (row) scrollRowIntoView(container, row)
}

const handleRevealPath = (pathname: unknown): void => {
  void revealPath(typeof pathname === 'string' ? pathname : null, { force: true, select: true })
}

const { busy: movingTreeItem } = useTreeDragDrop(treeWrapper, pathname => {
  void revealPath(pathname, { force: true, select: true })
}, findRow)

const handleInputFocus = (): void => {
  const root = roots.value.find((root) => root.pathname === createCacheDirname.value)
  if (root) projectStore.SET_FOLDER_COLLAPSED(root.tree, false)
  nextTick(() => {
    if (input.value) {
      input.value.focus()
    }
  })
}

const handleInputEnter = (): void => {
  projectStore.CREATE_FILE_DIRECTORY(nameInputValue.value)
}

const focusTree = (): void => {
  treeWrapper.value?.focus()
}

const handleTreeClick = (event: MouseEvent): void => {
  if (isEditableTarget(event.target)) return
  focusTree()
}

const handleTreeMouseDown = (event: MouseEvent): void => {
  if (isEditableTarget(event.target)) return
  explicitReveal = null
  revealVersion++
  // Draggable rows need the native mousedown action; the click handler restores tree focus afterward.
  const draggableRow = event.target instanceof Element && event.target.closest('[draggable="true"]')
  if (event.button === 0 && !draggableRow) event.preventDefault()
  focusTree()
}

// An inline input closing (rename commit / Escape) drops focus to <body>.
const handleTreeFocusOut = (event: FocusEvent): void => {
  if (!isNameInput(event.target)) return
  nextTick(() => {
    if (document.activeElement === document.body) focusTree()
  })
}

const handleDocumentClick = (event: MouseEvent): void => {
  const { target } = event
  if (!target) return
  if (isNameInput(target)) return

  if (isInsideTreeScope(target) && !keepsSidebarSelection(target)) {
    projectStore.CLEAR_SELECTION()
  }
  projectStore.COMMIT_NAME_INPUT()
}

const handleDocumentContextMenu = (event: MouseEvent): void => {
  const { target } = event
  if (isNameInput(target)) return

  // Right-clicking opens a native menu whose actions read the selection when
  // clicked, so a rename committed here could leave the menu targeting the old
  // path. Cancel the pending input instead (the pre-#3207 behavior); the
  // click-away path above still commits.
  projectStore.CLEAR_NAME_INPUT_STATE()
}

const handleTreeKeydown = (event: KeyboardEvent): void => {
  const { target, key, metaKey } = event
  const editableTarget = isEditableTarget(target)

  if (key === 'Escape') {
    projectStore.CLEAR_NAME_INPUT_STATE()
    projectStore.CLEAR_SELECTION()
  }

  const isEditingName = !!renameCache.value || !!createCacheDirname.value
  const shouldRename = shouldRenameSelection({
    key,
    selection: activeItem.value,
    projectRootPath: projectStore.FIND_ROOT(activeItem.value?.pathname || '')?.pathname,
    pathSeparator: PATH_SEPARATOR,
    isEditingName,
    editableTarget
  })
  if (shouldRename) {
    event.preventDefault()
    event.stopPropagation()
    return bus.emit('SIDEBAR::rename')
  }

  const shouldTrash = shouldTrashSelection({
    key,
    metaKey,
    isMac,
    selection: activeItem.value,
    projectRootPath: projectStore.FIND_ROOT(activeItem.value?.pathname || '')?.pathname,
    pathSeparator: PATH_SEPARATOR,
    isEditingName,
    editableTarget
  })
  if (shouldTrash) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) bus.emit('SIDEBAR::remove')
    return
  }
}

// The row can arrive after the tab does: opening a project delivers its
// contents incrementally, so every tree change is a new chance to reveal.
watch(
  () => [projectStore.treeVersion, editorStore.currentFile?.pathname, projectStore.movingSource] as const,
  ([, pathname]) => {
    revealPath(pathname)
  },
  { flush: 'post' }
)

// Showing a hidden sidebar can resume auto-reveal. Switching its tabs keeps
// the remembered file viewport instead.
watch(
  () => layoutStore.showSideBar,
  (visible) => {
    if (visible && layoutStore.rightColumn === 'files') revealPath(editorStore.currentFile?.pathname)
  },
  { flush: 'post' }
)

const hideSelectedItems = async (): Promise<void> => {
  // Hide the whole Ctrl/Cmd+click selection in one write, or just the active row.
  const paths = projectStore.SELECTION_PATHS()
  if (!paths.length) return
  try {
    const saved = await preferencesStore.HIDE_SIDEBAR_ITEMS(paths)
    if (saved) {
      projectStore.CLEAR_SELECTION()
      return
    }
  } catch {
    // IPC failure is handled below together with a rejected write.
  }
  // Keep the selection intact on failure so the action can be retried.
  notice.notify({
    type: 'error',
    title: t('contextMenu.sideBar.hide'),
    message: t('preferences.general.sidebar.restoreFailed')
  })
}

onMounted(() => {
  bus.on('SIDEBAR::focus-root', focusRoot)
  bus.on('SIDEBAR::show-new-input', handleInputFocus)
  bus.on('SIDEBAR::focus-tree', focusTree)
  bus.on('SIDEBAR::reveal-path', handleRevealPath)
  bus.on('SIDEBAR::hide', hideSelectedItems)
  // Capture phase: several click targets (project/collapse headings, editor
  // tabs) call `@click.stop`, which would otherwise keep the click-away commit
  // from running.
  document.addEventListener('click', handleDocumentClick, true)
  document.addEventListener('contextmenu', handleDocumentContextMenu)
  revealPath(editorStore.currentFile?.pathname)
})

onUnmounted(() => {
  bus.off('SIDEBAR::focus-root', focusRoot)
  bus.off('SIDEBAR::show-new-input', handleInputFocus)
  bus.off('SIDEBAR::focus-tree', focusTree)
  bus.off('SIDEBAR::reveal-path', handleRevealPath)
  bus.off('SIDEBAR::hide', hideSelectedItems)
  document.removeEventListener('click', handleDocumentClick, true)
  document.removeEventListener('contextmenu', handleDocumentContextMenu)
})
</script>

<style scoped>
.tree-wrapper :deep(.tree-drop-target) {
  background: var(--sideBarItemHoverBgColor);
  outline: 1px solid var(--themeColor);
  outline-offset: -1px;
}

.tree-wrapper :deep(.tree-drag-source) {
  opacity: 0.5;
}

.tree-wrapper[aria-busy='true'] {
  cursor: progress;
}

.list-enter-active,
.list-leave-active {
  transition: all 0.2s;
}
.list-enter, .list-leave-to
  /* .list-leave-active for below version 2.1.8 */ {
  opacity: 0;
  transform: translateX(-50px);
}
.tree-view {
  --tree-chevron-width: 17px;
  --tree-node-min-width: 104px;
  --tree-node-height: 26px;
  font-size: 13px;
  color: var(--sideBarColor);
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  padding-top: 6px;
}

.icon-arrow {
  flex: none;
  margin-right: 5px;
  transition: transform 0.25s ease-out;
  transform: rotate(90deg);
  color: var(--sideBarIconColor);
}

.icon-arrow.fold {
  transform: rotate(0);
}

.opened-files {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  margin-inline: 8px;
  padding-bottom: 12px;
}

.opened-files > .title {
  height: 26px;
  padding: 0 7px;
  display: flex;
  align-items: center;
}

.opened-files-toggle,
.folder-section-title {
  font-size: 12px;
  font-weight: 600;
}

.opened-files-toggle {
  flex: 1;
  min-width: 0;
  height: 100%;
  justify-content: flex-start;
}

/* The action buttons stay in the tab order so focus can reveal them. */
.section-action {
  margin-left: 8px;
  clip-path: inset(50%);
}
.opened-files > .title:hover > .section-action,
.opened-files > .title:focus-within > .section-action {
  clip-path: none;
}

.section-action:hover {
  color: var(--highlightThemeColor);
}
.opened-files-list {
  overflow-x: hidden;
  overflow-y: auto;
  flex: 1;
}

.opened-files-list::-webkit-scrollbar:vertical {
  width: 8px;
}

.opened-files-resize {
  height: 4px;
  flex-shrink: 0;
  cursor: row-resize;
  touch-action: none;
  user-select: none;
}

.opened-files-resize:hover,
.opened-files-resize:focus-visible {
  background: var(--iconColor);
}

.opened-files-resize:focus-visible {
  outline: 1px solid var(--focusColor);
  outline-offset: -1px;
}

.project-trees {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 4px 8px 8px;
}
.project-trees.no-project {
  display: flex;
  flex-direction: column;
}

.folder-section-title {
  margin: 0;
  padding: 0 7px;
  line-height: 26px;
}

.project-tree + .project-tree {
  margin-top: 8px;
}

.project-root {
  display: flex;
  align-items: center;
  height: 30px;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--sideBarItemHoverBgColor);
  color: var(--editorColor80);
  font-weight: 600;
  cursor: pointer;
}

.project-root:hover {
  background: color-mix(in srgb, var(--sideBarBgColor), var(--editorColor) 8%);
}

.project-root.active {
  background: var(--themeColor20);
}

.project-root.multi-selected {
  background: var(--themeColor20);
  box-shadow: inset 0 0 0 1px var(--focusColor);
}

.project-root:focus-visible {
  outline: 1px solid var(--focusColor);
  outline-offset: -1px;
}

.project-root > .text-overflow {
  min-width: 0;
}

.root-folder-icon {
  flex: none;
  margin-right: 5px;
  color: var(--sideBarIconColor);
}

.tree-view :deep(.folder-contents) {
  margin-inline-start: 16px;
}

.tree-contents {
  margin-top: 3px;
  margin-inline-start: 23px;
}

.root-status {
  padding: 8px 0;
}

.open-project {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-around;
  align-items: center;
  padding-bottom: 100px;
}

.open-project .centered-group {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.open-project .el-button {
  margin-top: 20px;
}

.tree-view :deep(.new-input) {
  outline: none;
  height: 22px;
  box-sizing: border-box;
  margin: 5px 0 5px var(--tree-chevron-width);
  padding: 0 6px;
  color: var(--sideBarColor);
  border: 1px solid var(--focusColor);
  background: var(--inputBgColor);
  width: calc(100% - var(--tree-chevron-width) - 7px);
  min-width: calc(var(--tree-node-min-width) - var(--tree-chevron-width) - 7px);
  border-radius: 3px;
}
.tree-wrapper {
  position: relative;
}
.tree-wrapper:focus-visible {
  outline: none;
}
.tree-wrapper:focus-within :deep(.side-bar-file.active),
.tree-wrapper:focus-within :deep(.folder-name.active) {
  outline: 1px solid var(--focusColor);
  outline-offset: -1px;
}
.tree-wrapper:not(:focus-within) :deep(.side-bar-file.active),
.tree-wrapper:not(:focus-within) :deep(.folder-name.active) {
  background: color-mix(in srgb, var(--themeColor20) 55%, transparent);
}
.empty-project {
  font-size: 14px;
  display: flex;
  flex-direction: column;
  padding-top: 40px;
  align-items: center;
  color: var(--sideBarTextColor);
  & button {
    margin-top: 10px;
  }
}

.empty-project > a {
  color: var(--highlightThemeColor);
  text-align: center;
  margin-top: 15px;
  text-decoration: none;
}
.bold {
  font-weight: 600;
}
</style>
