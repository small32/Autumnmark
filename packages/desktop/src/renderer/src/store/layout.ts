import { computed, ref, watch, onScopeDispose } from 'vue'
import { defineStore } from 'pinia'
import bus from '../bus'
import { usePreferencesStore } from './preferences'
import type { TabBarMode, WindowLayoutState } from '@shared/types/applicationState'
import {
  createDefaultLayout,
  resolveTabBarMode,
  serializeTabBarState
} from '@shared/applicationState/defaults'
import { MIN_EDITOR_WIDTH } from '@/util/editorLayout'

interface LayoutPartial {
  rightColumn?: string
  showSideBar?: boolean
  showTabBar?: boolean
  tabBarMode?: TabBarMode
  sideBarWidth?: number | string
}

type LayoutEntry = 'showSideBar' | 'showTabBar' | 'showToc'

const defaultLayout = createDefaultLayout()

const normalizeSideBarWidth = (width: unknown): number => {
  const numericWidth = Number(width)
  return Number.isFinite(numericWidth)
    ? Math.max(numericWidth, 220)
    : defaultLayout.sidebar.preferredWidthPx
}

export const useLayoutStore = defineStore('layout', () => {
  const preferencesStore = usePreferencesStore()
  let initializing = false
  const openedFilesExpanded = ref(defaultLayout.sidebar.openedFiles.expanded)
  const openedFilesHeight = ref(defaultLayout.sidebar.openedFiles.preferredHeightPx)
  let changed: (() => void) | undefined
  const rightColumn = ref(defaultLayout.sidebar.activeView)
  const showSideBar = ref(defaultLayout.sidebar.visible)
  const tabBarMode = ref<TabBarMode>(resolveTabBarMode(defaultLayout.tabBar))
  const autoTabBarVisible = ref(false)
  const showTabBar = computed(() =>
    tabBarMode.value === 'auto' ? autoTabBarVisible.value : tabBarMode.value === 'visible'
  )
  const showToc = computed(() => showSideBar.value && rightColumn.value === 'outline')
  const sideBarWidth = ref(defaultLayout.sidebar.preferredWidthPx)
  const viewportWidth = ref(window.innerWidth)
  const updateViewport = (): void => {
    viewportWidth.value = window.innerWidth
  }
  window.addEventListener('resize', updateViewport)
  onScopeDispose(() => window.removeEventListener('resize', updateViewport))
  const sideBarMaximumWidth = computed(() =>
    Math.max(220, viewportWidth.value - MIN_EDITOR_WIDTH)
  )

  const effectiveSideBarWidth = computed<number>(() => {
    return showSideBar.value ? Math.min(Number(sideBarWidth.value), sideBarMaximumWidth.value) : 0
  })

  function SET_LAYOUT(
    layout: LayoutPartial
  ): void {
    if (layout.rightColumn !== undefined) {
      const view = layout.rightColumn
      rightColumn.value = view === 'search' || view === 'outline' ? view : 'files'
    }
    if (layout.showSideBar !== undefined) showSideBar.value = !!layout.showSideBar
    if (
      layout.tabBarMode === 'auto' ||
      layout.tabBarMode === 'visible' ||
      layout.tabBarMode === 'hidden'
    ) {
      tabBarMode.value = layout.tabBarMode
    } else if (layout.showTabBar !== undefined) {
      tabBarMode.value = layout.showTabBar ? 'visible' : 'hidden'
    }
    if (layout.sideBarWidth !== undefined)
      sideBarWidth.value = normalizeSideBarWidth(layout.sideBarWidth)
  }

  function TOGGLE_LAYOUT_ENTRY(entryName: LayoutEntry): void {
    if (entryName === 'showToc') {
      SET_LAYOUT({ rightColumn: showToc.value ? 'files' : 'outline', showSideBar: true })
    } else if (entryName === 'showSideBar') showSideBar.value = !showSideBar.value
    else {
      const nextVisible = !showTabBar.value
      tabBarMode.value =
        nextVisible === autoTabBarVisible.value
          ? 'auto'
          : nextVisible
            ? 'visible'
            : 'hidden'
    }
  }

  function SET_AUTO_TAB_BAR_VISIBLE(visible: boolean): void {
    autoTabBarVisible.value = visible
  }

  function SET_SIDE_BAR_WIDTH(
    width: number | string
  ): void {
    const normalizedWidth = normalizeSideBarWidth(width)
    sideBarWidth.value = normalizedWidth
  }

  function LISTEN_FOR_LAYOUT(): void {
    window.electron.ipcRenderer.on('mt::set-view-layout', (_e, layout) => {
      const l = layout as unknown as LayoutPartial
      if (l.rightColumn) {
        SET_LAYOUT({
          ...l,
          showSideBar: true
        })
      } else {
        SET_LAYOUT(l)
      }
    })

    window.electron.ipcRenderer.on('mt::toggle-view-layout-entry', (_e, entryName) => {
      TOGGLE_LAYOUT_ENTRY(entryName as LayoutEntry)
    })

    bus.on('view:toggle-layout-entry', (entryName: unknown) => {
      TOGGLE_LAYOUT_ENTRY(entryName as LayoutEntry)
    })
  }

  function DISPATCH_LAYOUT_MENU_ITEMS(): void {
    const { windowId } = window.marktext?.env ?? {}
    window.electron.ipcRenderer.send('mt::view-layout-changed', Number(windowId), {
      showToc: showToc.value,
      showTabBar: showTabBar.value,
      showSideBar: showSideBar.value
    })
  }

  function INITIALIZE_WINDOW_LAYOUT(layout: WindowLayoutState, onChange?: () => void): void {
    initializing = true
    const state = structuredClone(layout)
    showSideBar.value = state.sidebar.visible
    rightColumn.value = state.sidebar.activeView
    sideBarWidth.value = normalizeSideBarWidth(state.sidebar.preferredWidthPx)
    tabBarMode.value = resolveTabBarMode(state.tabBar)
    openedFilesExpanded.value = state.sidebar.openedFiles.expanded
    openedFilesHeight.value = state.sidebar.openedFiles.preferredHeightPx
    preferencesStore.SET_MODE({ type: 'sourceCode', checked: state.modes.sourceCode })
    preferencesStore.SET_MODE({ type: 'focus', checked: state.modes.focus })
    preferencesStore.SET_MODE({ type: 'typewriter', checked: state.modes.typewriter })
    changed = onChange
    initializing = false
  }

  function CAPTURE_WINDOW_LAYOUT(): WindowLayoutState {
    return {
      sidebar: {
        visible: showSideBar.value,
        activeView: rightColumn.value,
        preferredWidthPx: sideBarWidth.value,
        openedFiles: {
          expanded: openedFilesExpanded.value,
          preferredHeightPx: openedFilesHeight.value
        }
      },
      tabBar: serializeTabBarState(tabBarMode.value),
      modes: {
        sourceCode: preferencesStore.sourceCode,
        focus: preferencesStore.focus,
        typewriter: preferencesStore.typewriter
      }
    }
  }

  function SET_OPENED_FILES(value: { expanded?: boolean; preferredHeightPx?: number }): void {
    if (value.expanded !== undefined) openedFilesExpanded.value = value.expanded
    if (value.preferredHeightPx !== undefined && Number.isFinite(value.preferredHeightPx))
      openedFilesHeight.value = Math.max(0, value.preferredHeightPx)
  }

  watch(
    () => [
      rightColumn.value,
      showSideBar.value,
      tabBarMode.value,
      sideBarWidth.value,
      openedFilesExpanded.value,
      openedFilesHeight.value,
      preferencesStore.sourceCode,
      preferencesStore.focus,
      preferencesStore.typewriter
    ],
    () => {
      if (!initializing) changed?.()
    },
    { flush: 'sync' }
  )

  watch([showToc, showSideBar, showTabBar], DISPATCH_LAYOUT_MENU_ITEMS)

  return {
    openedFilesExpanded,
    openedFilesHeight,
    sideBarMaximumWidth,
    INITIALIZE_WINDOW_LAYOUT,
    CAPTURE_WINDOW_LAYOUT,
    SET_OPENED_FILES,
    showToc,
    rightColumn,
    showSideBar,
    tabBarMode,
    showTabBar,
    sideBarWidth,
    effectiveSideBarWidth,
    SET_LAYOUT,
    TOGGLE_LAYOUT_ENTRY,
    SET_AUTO_TAB_BAR_VISIBLE,
    SET_SIDE_BAR_WIDTH,
    LISTEN_FOR_LAYOUT,
    DISPATCH_LAYOUT_MENU_ITEMS
  }
})
