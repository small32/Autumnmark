<template>
  <div class="editor-tabs">
    <div
      ref="tabContainer"
      class="scrollable-tabs"
    >
      <ul
        ref="tabDropContainer"
        class="tabs-container"
      >
        <li
          v-for="file of tabs"
          :key="file.id"
          :title="file.pathname"
          :aria-current="selectedTabId === file.id || undefined"
          :aria-label="
            file.isPreview ? t('editor.tabs.preview', { name: file.filename }) : file.filename
          "
          :class="{
            active: selectedTabId === file.id,
            preview: file.isPreview,
            unsaved: !file.isSaved
          }"
          :data-id="file.id"
          @pointerenter="handleTabPointerEnter($event, file)"
          @pointerleave="cancelTabHover"
          @click.left.stop="selectFile($event, file)"
          @mousedown.middle.prevent
          @auxclick.middle.stop.prevent="removeFileInTab(file)"
          @dblclick.stop="handleTabDblClick($event, file)"
          @contextmenu.prevent="handleContextMenu($event, file)"
        >
          <el-icon
            v-if="file.readOnly"
            class="reading-lock"
            :title="t('readingMode.title')"
            :aria-label="t('readingMode.title')"
          >
            <Lock />
          </el-icon>
          <span>{{ file.filename }}</span>
          <span
            class="unsaved-dot"
            aria-hidden="true"
          />
          <button
            type="button"
            class="plain-button close-icon"
            :aria-label="t('editor.tabs.close', { name: file.filename })"
            @click.stop="removeFileInTab(file)"
            @dblclick.stop
          >
            <el-icon :size="12">
              <Close />
            </el-icon>
          </button>
        </li>
      </ul>
    </div>
    <icon-tooltip :content="t('menu.file.newTab')">
      <button
        type="button"
        class="plain-button new-file"
        :aria-label="t('menu.file.newTab')"
        @click.stop="newFile()"
      >
        <el-icon :size="16">
          <Plus />
        </el-icon>
      </button>
    </icon-tooltip>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useEditorStore, type PrepareTabActivation } from '@/store/editor'
import { storeToRefs } from 'pinia'
import { useTabReorder } from '../useTabReorder'
import { Plus, Close, Lock } from '@element-plus/icons-vue'
import { useI18n } from 'vue-i18n'
import IconTooltip from '@/components/iconTooltip/index.vue'
import { showContextMenu } from '../../contextMenu/tabs'
import { cancelTabHover, notifyTabHover } from '@/services/tabPrewarm'
import type { IFileState } from '@shared/types/files'

const { t } = useI18n()
const editorStore = useEditorStore()
const props = defineProps<{
  canActivateImmediately: (file: IFileState) => boolean
  prepareTabActivation: PrepareTabActivation
}>()

const { selectedTabId, tabs } = storeToRefs(editorStore)

// Delay scrolling a pointer-clicked overflow tab until the OS double-click window passes (Windows default 500ms).
const CLICK_SCROLL_DELAY_MS = 500

const tabContainer = ref<HTMLElement | null>(null)
const tabDropContainer = ref<HTMLElement | null>(null)
const tabReorder = useTabReorder(tabDropContainer, tabContainer, 'horizontal')

let lastPrimaryClickTabId: string | null = null
let pendingClickScrollTabId: string | null = null
let scrollDelayTimer: ReturnType<typeof setTimeout> | null = null

const cancelDeferredScroll = (): void => {
  if (scrollDelayTimer !== null) {
    clearTimeout(scrollDelayTimer)
    scrollDelayTimer = null
  }
}

const scheduleDeferredScroll = (): void => {
  cancelDeferredScroll()
  scrollDelayTimer = setTimeout(() => {
    scrollDelayTimer = null
    pendingClickScrollTabId = null
    nextTick(scrollActiveTabIntoView)
  }, CLICK_SCROLL_DELAY_MS)
}

const handleTabPointerEnter = (event: PointerEvent, file: IFileState): void => {
  if (event.pointerType !== 'touch' && file.id && file.id !== selectedTabId.value) {
    notifyTabHover(file.id)
  }
}

const selectFile = (event: MouseEvent, file: IFileState): void => {
  const isSelected = file.id === selectedTabId.value
  if (event.detail === 1) {
    lastPrimaryClickTabId = file.id
    if (isSelected) {
      pendingClickScrollTabId = file.id
      scheduleDeferredScroll()
    }
  } else if (lastPrimaryClickTabId !== file.id) {
    lastPrimaryClickTabId = null
  }

  if (!isSelected) {
    pendingClickScrollTabId = file.id
    if (props.canActivateImmediately(file)) {
      editorStore.UPDATE_CURRENT_FILE(file)
    } else {
      editorStore.SELECT_TAB_AFTER_PAINT(file.id, props.prepareTabActivation)
    }
  }
}

const removeFileInTab = (file: IFileState): void => {
  editorStore.CLOSE_TAB(file)
}

const handleTabDblClick = (event: MouseEvent, file: IFileState): void => {
  const clickedTabId = lastPrimaryClickTabId
  lastPrimaryClickTabId = null

  if (event.button !== 0) return
  if (event.target instanceof Element && event.target.closest('button')) return
  if (tabReorder.isDblClickSuppressed()) {
    tabReorder.clearDblClickSuppression()
    return
  }
  if (clickedTabId !== file.id) return
  removeFileInTab(file)
}

const newFile = () => {
  editorStore.NEW_UNTITLED_TAB({})
}

// Keep the active tab visible when the selection changes by something other
// than a direct click on a visible tab (keyboard cycle, switch-by-index, open
// from the sidebar): the strip has `overflow: hidden` and only scrolls on the
// wheel, so an off-screen tab would otherwise stay hidden (#3958).
const scrollActiveTabIntoView = () => {
  const container = tabContainer.value
  if (!container) return
  const activeTab = container.querySelector<HTMLElement>('li.active')
  if (!activeTab) return

  const containerRect = container.getBoundingClientRect()
  const tabRect = activeTab.getBoundingClientRect()
  if (tabRect.left < containerRect.left) {
    container.scrollLeft -= containerRect.left - tabRect.left
  } else if (tabRect.right > containerRect.right) {
    container.scrollLeft += tabRect.right - containerRect.right
  }
}

const handleTabScroll = (event: WheelEvent) => {
  cancelDeferredScroll()
  pendingClickScrollTabId = null
  lastPrimaryClickTabId = null

  // Use mouse wheel value first but prioritize X value more (e.g. touchpad input).
  let delta = event.deltaY
  if (event.deltaX !== 0) {
    delta = event.deltaX
  }

  const tabsEl = tabContainer.value
  if (!tabsEl) return
  const newLeft = Math.max(0, Math.min(tabsEl.scrollLeft + delta, tabsEl.scrollWidth))
  tabsEl.scrollLeft = newLeft
}

const handleContextMenu = (event: MouseEvent, tab: IFileState) => {
  if (tab.id) {
    showContextMenu(event, tab)
  }
}

watch(
  selectedTabId,
  (activeId) => {
    const deferScroll = !!activeId && activeId === pendingClickScrollTabId
    pendingClickScrollTabId = null
    cancelDeferredScroll()
    if (deferScroll) {
      scheduleDeferredScroll()
      return
    }
    lastPrimaryClickTabId = null
    nextTick(scrollActiveTabIntoView)
  }
)

watch(
  () => tabs.value.map((tab) => tab.id).join('\0'),
  () => {
    lastPrimaryClickTabId = null
  }
)

onMounted(() => {
  tabContainer.value?.addEventListener('wheel', handleTabScroll)
})

onBeforeUnmount(() => {
  cancelDeferredScroll()
  cancelTabHover()
  tabContainer.value?.removeEventListener('wheel', handleTabScroll)
})
</script>

<style scoped>
.reading-lock {
  margin-inline-end: 6px;
  flex-shrink: 0;
}

/* Padding widens the hit area and keeps the inset focus ring off the glyph. */
.close-icon {
  padding: 2px;
  border-radius: 4px;
  transition:
    opacity 0.15s ease-in-out,
    background-color 0.15s ease-in-out;
}

.close-icon:hover {
  color: var(--focusColor);
  background-color: var(--floatHoverColor);
}

.editor-tabs {
  --file-tab-height: 26px;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  height: var(--editorToolbarHeight);
  padding-inline: 8px;
  flex-shrink: 0;
  user-select: none;
  overflow: hidden;
  &:hover > .new-file {
    opacity: 1 !important;
  }
}
.scrollable-tabs {
  flex: 0 1 auto;
  height: 100%;
  overflow: hidden;
}
.tabs-container {
  min-width: min-content;
  list-style: none;
  margin: 0;
  padding: 0;
  height: 100%;
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-y: hidden;
  z-index: 2;
  &::-webkit-scrollbar:horizontal {
    display: none;
  }
  & > li {
    transition: background-color 0.15s ease-in-out;
    position: relative;
    isolation: isolate;
    padding: 0 28px 0 8px;
    cursor: pointer;
    color: var(--editorColor60);
    font-size: 12px;
    height: var(--file-tab-height);
    max-width: 280px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    &::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: inherit;
      background: var(--themeColor10);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.15s ease-in-out;
    }
    &[aria-grabbed='true'] {
      color: var(--editorColor30) !important;
    }
    & > .close-icon {
      position: absolute;
      top: 50%;
      right: 4px;
      transform: translateY(-50%);
      width: 20px;
      height: 20px;
      margin: 0;
      box-sizing: border-box;
      opacity: 0;
    }
    &:focus {
      outline: none;
    }
    &:not(.active):hover {
      background: var(--editorColor04);
    }
    &:hover > .close-icon,
    & > .close-icon:focus-visible {
      opacity: 1;
    }
    & > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    & > .unsaved-dot {
      display: none;
      position: absolute;
      top: 50%;
      right: 11px;
      transform: translateY(-50%);
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--themeColor);
      flex-shrink: 0;
      pointer-events: none;
    }
  }
  & > li.unsaved {
    & > .unsaved-dot {
      display: block;
    }
    &:hover > .unsaved-dot,
    &:has(> .close-icon:focus-visible) > .unsaved-dot {
      visibility: hidden;
    }
  }
  & > li.active {
    animation: none;
    transition: none;
    color: var(--editorColor80);
    &::before {
      opacity: 1;
      animation: none;
      transition: none;
    }
  }
  & > li.preview > span {
    font-style: italic;
  }
}
.editor-tabs > .new-file {
  flex: 0 0 28px;
  width: 28px;
  height: var(--file-tab-height);
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: space-around;
  cursor: pointer;
  color: var(--editorColor60);
  opacity: 0;
  &:focus-visible {
    opacity: 1;
  }
}

.editor-tabs > .new-file:hover {
  background: var(--editorColor04);
  color: var(--editorColor);
}
</style>
