<template>
  <header
    class="title-bar-editor-bg"
    :class="{
      'tabs-visible': showTabBar && !!filename && !isFullScreen,
      'mica-title-bar': micaTitleBar && showCustomTitleBar && active && !isFullScreen,
      'full-screen': isFullScreen,
      'pointer-revealed': pointerRevealed
    }"
    @pointermove="revealTitleBar"
    @pointerleave="pointerRevealed = false"
  >
    <div
      class="title-bar"
      :class="[
        { active: active },
        { 'tabs-visible': showTabBar && !!filename },
        { frameless: titleBarStyle === 'custom' },
        { 'has-menubar': showCustomTitleBar },
        { 'native-menubar': showNativeMenuBar },
        { isOsx: isOsx }
      ]"
    >
      <application-menu v-if="showInAppMenuBar" />
      <div
        v-if="titleBarStyle !== 'native' || isOsx"
        class="title"
        @dblclick.stop="toggleMaxmizeOnMacOS"
      >
        <span
          class="title-brand"
          :class="{ 'with-filename': filename }"
        >
          <img
            v-if="filename"
            :src="AppLogo"
            alt=""
            width="16"
            height="16"
            draggable="false"
          >
          <span class="brand-name">{{ APP_NAME }}</span>
        </span>
        <template v-if="filename">
          <span
            class="save-dot"
            :class="{ show: !isSaved }"
          />
          <bdi
            class="filename"
            :class="{ isOsx }"
            :title="filename"
            @click="rename"
          >{{ filename }}</bdi>
        </template>
      </div>
      <div class="title-actions">
        <div :class="showInAppMenuBar ? 'statistics-toolbar title-no-drag' : 'right-toolbar'">
          <button
            v-if="updates.showProgressButton"
            type="button"
            class="plain-button update-trigger title-no-drag"
            :aria-label="t('updates.title')"
            :title="updates.status"
            aria-haspopup="dialog"
            @click="updates.visible = true"
          >
            <el-icon :size="16">
              <Warning v-if="updates.state.phase === 'error'" />
              <CircleCheck v-else-if="updates.state.phase === 'ready'" />
              <Download v-else />
            </el-icon>
            <span>{{ updates.percent === null ? t('updates.title') : `${updates.percent}%` }}</span>
          </button>
          <button
            v-if="isFullScreen"
            type="button"
            class="plain-button exit-full-screen title-no-drag"
            :aria-label="t('menu.window.exitFullScreen')"
            :title="t('menu.window.exitFullScreen')"
            @mousedown.prevent
            @click="exitFullScreen"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M3 7h4V3m6 0v4h4M3 13h4v4m6 0v-4h4" />
            </svg>
            <span>{{ t('menu.window.exitFullScreen') }}</span>
          </button>
        </div>
        <div
          v-if="titleBarStyle === 'custom' && !isFullScreen && !isOsx"
          class="right-toolbar window-controls"
          :class="[{ 'title-no-drag': titleBarStyle === 'custom' }]"
        >
          <icon-tooltip :content="t('titleBar.minimize')">
            <button
              type="button"
              class="plain-button frameless-titlebar-button frameless-titlebar-minimize"
              :aria-label="t('titleBar.minimize')"
              @click.stop="handleMinimizeClick"
            >
              <span>
                <svg
                  width="10"
                  height="10"
                >
                  <path :d="windowIconMinimize" />
                </svg>
              </span>
            </button>
          </icon-tooltip>
          <icon-tooltip :content="maximizeLabel">
            <button
              type="button"
              class="plain-button frameless-titlebar-button frameless-titlebar-toggle"
              :aria-label="maximizeLabel"
              @click.stop="handleMaximizeClick"
            >
              <span>
                <svg
                  width="10"
                  height="10"
                >
                  <path
                    v-show="!isMaximized"
                    :d="windowIconMaximize"
                  />
                  <path
                    v-show="isMaximized"
                    :d="windowIconRestore"
                  />
                </svg>
              </span>
            </button>
          </icon-tooltip>
          <icon-tooltip
            :content="t('titleBar.close')"
            placement="bottom-end"
          >
            <button
              type="button"
              class="plain-button frameless-titlebar-button frameless-titlebar-close"
              :aria-label="t('titleBar.close')"
              @click.stop="handleCloseClick"
            >
              <span>
                <svg
                  width="10"
                  height="10"
                >
                  <path :d="windowIconClose" />
                </svg>
              </span>
            </button>
          </icon-tooltip>
        </div>
      </div>
    </div>
    <div
      v-if="showFullScreenHint"
      class="full-screen-hint"
      role="status"
    >
      {{ t('titleBar.fullScreenHint', { keys: fullScreenKeys }) }}
    </div>
  </header>
</template>

<script setup lang="ts">
import { usePreferencesStore } from '@/store/preferences.js'
import { useLayoutStore } from '@/store/layout.js'
import { useCommandCenterStore } from '@/store/commandCenter'
import { acceleratorToLabel } from '@/util/accelerator'
import { listenForFullScreenEscape } from './fullScreenEscape'
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { storeToRefs } from 'pinia'
import { minimizePath, restorePath, maximizePath, closePath } from '../../assets/window-controls.js'
import { isMac as isOsxPlatform } from '@/util'
import { buildWindowTitle } from './windowTitle'
import { useEditorStore } from '@/store/editor'
import { useI18n } from 'vue-i18n'
import { useAutoUpdatesStore } from '@/store/autoUpdates'
import { CircleCheck, Download, Warning } from '@element-plus/icons-vue'
import IconTooltip from '@/components/iconTooltip/index.vue'
import ApplicationMenu from './applicationMenu.vue'
import AppLogo from '@/assets/images/logo.png'
import { APP_NAME } from '@shared/brand'

const props = defineProps<{
  filename?: string
  active?: boolean
  platform?: string
  isSaved?: boolean
}>()

const preferencesStore = usePreferencesStore()
const layoutStore = useLayoutStore()
const editorStore = useEditorStore()
const commandCenter = useCommandCenterStore()
const updates = useAutoUpdatesStore()
const { t } = useI18n()

const isOsx = isOsxPlatform
const micaTitleBar = window.marktext?.env?.micaTitleBar
const windowIconMinimize = minimizePath
const windowIconRestore = restorePath
const windowIconMaximize = maximizePath
const windowIconClose = closePath

const isFullScreen = ref(false)
const isMaximized = ref(false)
const pointerRevealed = ref(false)
const revealTitleBar = (event: PointerEvent): void => {
  if (isFullScreen.value && !event.buttons) pointerRevealed.value = true
}

const showFullScreenHint = ref(false)
const fullScreenKeys = computed(() => {
  const accelerator = commandCenter.getAccelerator('window.toggle-full-screen')
  if (!accelerator) return 'Esc'
  const shortcut = acceleratorToLabel(accelerator, isOsx)
  return t('titleBar.fullScreenKeys', { shortcut })
})

const exitFullScreen = (): void => {
  window.electron.windowControl.setFullScreen(false)
}

watch(isFullScreen, (active, _, onCleanup) => {
  if (!active) return
  showFullScreenHint.value = true
  const timer = window.setTimeout(() => { showFullScreenHint.value = false }, 3000)
  const stopListening = listenForFullScreenEscape(exitFullScreen)
  onCleanup(() => {
    window.clearTimeout(timer)
    showFullScreenHint.value = false
    pointerRevealed.value = false
    stopListening()
  })
})

onMounted(async () => {
  try {
    const [fs, max] = await Promise.all([
      window.electron.windowControl.isFullScreen(),
      window.electron.windowControl.isMaximized()
    ])
    isFullScreen.value = !!fs
    isMaximized.value = !!max
  } catch {
    // Window state is best-effort; keep the previous values if the query fails.
  }
})

const titleBarStyle = computed(() => window.marktext?.env?.titleBarStyle ?? preferencesStore.titleBarStyle)
const { showTabBar } = storeToRefs(layoutStore)

const showCustomTitleBar = computed(() => titleBarStyle.value === 'custom' && !isOsx)
const showNativeMenuBar = computed(() => titleBarStyle.value === 'native' && !isOsx)
const showInAppMenuBar = computed(() => showCustomTitleBar.value || showNativeMenuBar.value)

const maximizeLabel = computed(() =>
  isMaximized.value ? t('titleBar.restore') : t('titleBar.maximize')
)

watch(
  () => props.filename,
  filename => { document.title = buildWindowTitle(filename) },
  { immediate: true }
)

const handleCloseClick = () => {
  window.electron.windowControl.close()
}

const handleMaximizeClick = () => {
  if (isFullScreen.value) {
    exitFullScreen()
    return
  }
  if (isMaximized.value) window.electron.windowControl.unmaximize()
  else window.electron.windowControl.maximize()
}

const toggleMaxmizeOnMacOS = () => {
  if (isOsx) {
    handleMaximizeClick()
  }
}

const handleMinimizeClick = () => {
  window.electron.windowControl.minimize()
}

const rename = () => {
  if (props.platform === 'darwin') {
    editorStore.RESPONSE_FOR_RENAME()
  }
}

const onMaximize = () => {
  isMaximized.value = true
}
const onUnmaximize = () => {
  isMaximized.value = false
}
const onEnterFullScreen = () => {
  isFullScreen.value = true
}
const onLeaveFullScreen = () => {
  isFullScreen.value = false
}

const offMaximize = window.electron.ipcRenderer.on('mt::window-maximize', onMaximize)
const offUnmaximize = window.electron.ipcRenderer.on('mt::window-unmaximize', onUnmaximize)
const offEnterFullScreen = window.electron.ipcRenderer.on(
  'mt::window-enter-full-screen',
  onEnterFullScreen
)
const offLeaveFullScreen = window.electron.ipcRenderer.on(
  'mt::window-leave-full-screen',
  onLeaveFullScreen
)

onBeforeUnmount(() => {
  offMaximize()
  offUnmaximize()
  offEnterFullScreen()
  offLeaveFullScreen()
})
</script>

<style scoped>
.title-bar-editor-bg {
  flex: none;
  background: var(--editorBgColor);
}
.full-screen {
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  z-index: 1000;
  background: transparent;
}
.full-screen .title-bar {
  -webkit-app-region: no-drag;
  background: var(--floatBgColor);
  transform: translateY(-100%);
  transition: transform 140ms ease-in 120ms;
}
.full-screen:is(.pointer-revealed, :focus-within, :has([aria-expanded="true"])) {
  height: var(--titleBarHeight);
}
.full-screen:is(.pointer-revealed, :focus-within, :has([aria-expanded="true"])) .title-bar {
  transform: translateY(0);
  box-shadow: 0 2px 8px var(--floatBorderColor);
  transition: transform 140ms ease-out;
}
/* 菜单展开期间标题栏拖动区保持 no-drag，避免点击被原生窗口拖动吞掉。 */
.title-bar:has(.application-menubar [aria-expanded="true"]) {
  -webkit-app-region: no-drag;
}
.full-screen:focus-within .title-bar {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .full-screen .title-bar {
    transition-duration: 0s !important;
  }
}
.exit-full-screen {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-inline: 4px 8px;
  padding: 4px 8px;
  border-radius: 5px;
  white-space: nowrap;
  font-size: 13px;
  color: var(--editorColor);
  background: var(--editorColor10);
}
.exit-full-screen:is(:hover, :focus-visible) {
  color: var(--themeColor);
  background: var(--themeColor10);
}
@media (max-width: 900px) {
  .exit-full-screen > span { display: none; }
}
.full-screen-hint {
  position: absolute;
  top: calc(var(--titleBarHeight) + 12px);
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: 85%;
  padding: 9px 16px;
  border: 1px solid var(--floatBorderColor);
  border-radius: 8px;
  color: var(--editorColor);
  background: var(--floatBgColor);
  box-shadow: 0 4px 14px var(--floatBorderColor);
  font-size: 14px;
  pointer-events: none;
  user-select: none;
}
.title-bar {
  -webkit-app-region: drag;
  user-select: none;
  background: transparent;
  height: var(--titleBarHeight);
  box-sizing: border-box;
  color: var(--editorColor50);
  position: relative;
  z-index: 2;
  transition: color 0.4s ease-in-out;
  cursor: default;
}
.active {
  color: var(--editorColor);
}
.title {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  padding-inline: 8px;
  height: 100%;
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
}
.title-brand {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  line-height: 16px;
}
.title-brand.with-filename {
  padding-inline-end: 8px;
  border-inline-end: 1px solid var(--editorColor30);
}
.title-bar.isOsx .title {
  margin-inline: 90px;
}
.filename {
  overflow: hidden;
  text-overflow: ellipsis;
}
.filename.isOsx { -webkit-app-region: no-drag; }
.filename.isOsx:hover { color: var(--themeColor); }
.title-actions { display: flex; justify-content: flex-end; align-items: center; height: 100%; }
/* On macOS the full-height title leaves no second row for the absolutely positioned toolbar. */
.title-bar.isOsx .title-actions {
  display: contents;
}
.save-dot {
  flex: none;
  margin-inline: 4px;
  width: 8px;
  height: 8px;
  display: inline-block;
  border-radius: 50%;
  background: var(--highlightThemeColor);
  opacity: 0.7;
  visibility: hidden;
}
.save-dot.show {
  visibility: visible;
}
.has-menubar {
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) minmax(0, max-content) minmax(max-content, 1fr);
}
.title-bar.native-menubar {
  -webkit-app-region: no-drag;
  display: flex;
  justify-content: space-between;
  border-bottom: 1px solid var(--sideBarBorderColor);
}
.has-menubar,
.native-menubar {
  align-items: center;
  background: color-mix(
    in srgb,
    color-mix(in srgb, var(--sideBarBgColor), var(--editorBgColor)),
    var(--editorColor) 7%
  );
}
.title-bar-editor-bg.mica-title-bar,
.mica-title-bar .has-menubar {
  background: transparent;
}
.has-menubar :deep(.application-menubar) {
  width: max-content;
  max-width: min(55vw, calc(100vw - 200px));
}
.native-menubar :deep(.application-menubar) {
  flex: 1 1 auto;
}
.native-menubar .title-actions {
  flex: none;
}
.update-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-inline: 2px;
  padding: 4px 6px;
  border-radius: 5px;
  color: var(--themeColor);
  background: var(--themeColor10);
  white-space: nowrap;
  font-size: 12px;
}

.right-toolbar .update-trigger > span {
  display: none;
}

.statistics-toolbar {
  flex: none;
  padding-left: 8px;
  height: 100%;
  display: flex;
  align-items: center;
}
.has-menubar .window-controls {
  position: static;
  flex: none;
}
@media (max-width: 900px) {
  .update-trigger > span { display: none; }
}
@media (max-width: 760px) {
  .title-brand.with-filename { padding-inline-end: 0; border: 0; }
  .title-brand.with-filename .brand-name { display: none; }
  .has-menubar :deep(.application-menubar) { max-width: 48vw; }
}
.right-toolbar {
  height: 100%;
  position: absolute;
  top: 0;
  right: 0;
  width: 190px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  & .item {
    margin-right: 10px;
  }
}

.title-no-drag {
  -webkit-app-region: no-drag;
}
.frameless-titlebar-button {
  position: relative;
  display: block;
  width: 46px;
  height: var(--titleBarHeight);
  color: var(--editorColor);
}
.window-controls {
  width: 138px;
}
.frameless-titlebar-button > span {
  position: absolute;
  display: inline-flex;
  top: 50%;
  left: 50%;
  transform: translateX(-50%) translateY(-50%);
}
.frameless-titlebar-close:hover {
  background-color: rgb(228, 79, 79);
}
.frameless-titlebar-minimize:hover,
.frameless-titlebar-toggle:hover {
  background-color: var(--editorColor10);
}
.frameless-titlebar-button svg {
  fill: currentColor;
}
.frameless-titlebar-close:hover svg {
  fill: #ffffff;
}
</style>
