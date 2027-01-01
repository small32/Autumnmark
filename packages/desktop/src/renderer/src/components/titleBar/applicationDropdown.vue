<template>
  <div
    ref="layer"
    class="application-menu-layer"
    @pointerdown.self.prevent="emit('dismiss')"
    @contextmenu.prevent
    @mousedown.prevent
  >
    <div
      v-for="(panel, depth) in panels"
      :key="depth"
      class="application-menu-surface"
      :style="{ left: panel.x + 'px', top: panel.y + 'px' }"
      @pointerenter="cancelHover"
      @pointerleave="cancelHover"
    >
      <div
        role="menu"
        :aria-label="panel.label"
        class="application-menu-popup"
        @scroll="trim(depth)"
      >
        <template
          v-for="(item, index) in panel.items"
          :key="item.command"
        >
          <div
            v-if="item.type === 'separator'"
            role="separator"
            class="menu-separator"
          />
          <button
            v-else
            class="menu-row"
            :class="{ selected: panel.active === index }"
            :role="role(item)"
            :aria-checked="checkable(item) ? item.checked : undefined"
            :aria-haspopup="item.children ? 'menu' : undefined"
            :aria-expanded="item.children ? expanded(depth, index) : undefined"
            :disabled="!item.enabled"
            :aria-label="displayLabel(item.label)"
            type="button"
            tabindex="-1"
            @pointermove="hover(depth, index)"
            @click="choose(depth, index, false)"
          >
            <span
              class="menu-mark"
              aria-hidden="true"
            >
              <svg
                v-if="checkable(item) && item.checked"
                viewBox="0 0 16 16"
              >
                <circle
                  v-if="item.type === 'radio'"
                  cx="8"
                  cy="8"
                  r="3.5"
                  fill="currentColor"
                />
                <path
                  v-else
                  d="m2.5 8 3.5 3.5 7.5-7.5"
                />
              </svg>
            </span>
            <span
              class="menu-label"
              dir="auto"
            >{{ displayLabel(item.label) }}</span>
            <svg
              v-if="item.children"
              class="submenu-arrow"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path d="m6 3.5 4.5 4.5L6 12.5" />
            </svg>
            <kbd v-else-if="item.accelerator">{{ acceleratorToLabel(item.accelerator, false) }}</kbd>
          </button>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ApplicationMenuEntry } from '@shared/types/menu'
import { acceleratorToLabel } from '@/util/accelerator'
import { displayLabel } from './menuLabel'

const props = defineProps<{
  anchor: HTMLButtonElement
  items: ApplicationMenuEntry[]
  edge: 'first' | 'last' | null
}>()
const emit = defineEmits<{
  choose: [command: number]
  switch: [direction: number]
  escape: []
  dismiss: []
}>()

interface Panel {
  items: ApplicationMenuEntry[]
  label: string
  active: number
  x: number
  y: number
}

const layer = ref<HTMLElement>()
const panels = ref<Panel[]>([])
let hoverTimer: number | undefined
let hovered: ApplicationMenuEntry | undefined

const role = (item: ApplicationMenuEntry) =>
  item.type === 'checkbox' ? 'menuitemcheckbox' : item.type === 'radio' ? 'menuitemradio' : 'menuitem'
const checkable = (item: ApplicationMenuEntry) => item.type === 'checkbox' || item.type === 'radio'
const expanded = (depth: number, index: number) => panels.value[depth].active === index && !!panels.value[depth + 1]
const element = (depth: number) => layer.value?.children[depth]?.firstElementChild as HTMLElement | undefined
const row = (depth: number, index: number) => element(depth)?.children[index] as HTMLButtonElement | undefined

function cancelHover(): void {
  hovered = undefined
  window.clearTimeout(hoverTimer)
}

function trim(depth: number): void {
  cancelHover()
  panels.value.splice(depth + 1)
}

function highlight(depth: number, index: number, keyboard: boolean): void {
  const panel = panels.value[depth]
  if (!panel || !panel.items[index]?.enabled) return
  if (panel.active !== index) {
    trim(depth)
    panel.active = index
  }
  if (keyboard) {
    const button = row(depth, index)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block: 'nearest' })
  }
}

function move(depth: number, step: number, start = panels.value[depth].active): void {
  const items = panels.value[depth].items
  let index = start < 0 ? (step < 0 ? 0 : -1) : start
  for (let i = 0; i < items.length; i++) {
    index = (index + step + items.length) % items.length
    if (items[index].enabled) {
      highlight(depth, index, true)
      break
    }
  }
}

async function show(depth: number, items: ApplicationMenuEntry[], anchor: HTMLElement, edge: 'first' | 'last' | null): Promise<void> {
  cancelHover()
  panels.value.splice(depth, Infinity, { items, label: anchor.innerText, active: -1, x: 0, y: 0 })
  const panel = panels.value[depth]
  await nextTick()
  const popup = element(depth)
  if (!popup || panel !== panels.value[depth] || !anchor.isConnected) return
  popup.scrollTop = 0
  const button = anchor.getBoundingClientRect()
  const parent = element(depth - 1)?.getBoundingClientRect()
  const top = layer.value?.getBoundingClientRect().top ?? 0
  const margin = 5
  const width = popup.offsetWidth
  const height = popup.offsetHeight
  let x = button.left
  if (parent) {
    x = parent.right + width < window.innerWidth - margin ? parent.right - 3 : parent.left - width + 3
  }
  panel.x = Math.max(margin, Math.min(x, window.innerWidth - width - margin))
  panel.y = Math.max(top, Math.min(parent ? button.top - 5 : top, window.innerHeight - height - margin))
  if (edge) move(depth, edge === 'first' ? 1 : -1)
}

function choose(depth: number, index: number, keyboard: boolean): void {
  const item = panels.value[depth]?.items[index]
  if (!item?.enabled) return
  if (!item.children) {
    emit('choose', item.command)
    return
  }
  cancelHover()
  if (expanded(depth, index)) {
    if (keyboard) move(depth + 1, 1, -1)
    return
  }
  const button = row(depth, index)
  if (!button) return
  highlight(depth, index, false)
  void show(depth + 1, item.children, button, keyboard ? 'first' : null)
}

// 鼠标停在静置位置时不应覆盖键盘选中的菜单项。
function hover(depth: number, index: number): void {
  const item = panels.value[depth].items[index]
  if (hovered === item) return
  cancelHover()
  if (expanded(depth, index)) return
  const activate = () => {
    trim(depth)
    panels.value[depth].active = item.enabled ? index : -1
    if (item.enabled && item.children) choose(depth, index, false)
  }
  // 给指针留出穿过相邻行进入子菜单的时间。
  if (panels.value.length > depth + 1) {
    hoverTimer = window.setTimeout(activate, 180)
  } else {
    highlight(depth, index, false)
    if (item.children) hoverTimer = window.setTimeout(activate, 130)
  }
  hovered = item
}

function keydown(key: string): void {
  cancelHover()
  const depth = panels.value.length - 1
  const panel = panels.value[depth]
  if (!panel) return
  switch (key) {
    case 'Home':
      move(depth, 1, -1)
      break
    case 'End':
      move(depth, -1, -1)
      break
    case 'ArrowDown':
      move(depth, 1)
      break
    case 'ArrowUp':
      move(depth, -1)
      break
    case 'ArrowRight':
      if (panel.items[panel.active]?.children) choose(depth, panel.active, true)
      else emit('switch', 1)
      break
    case 'ArrowLeft':
    case 'Escape':
      if (depth) {
        trim(depth - 1)
        highlight(depth - 1, panels.value[depth - 1].active, true)
      } else if (key === 'Escape') emit('escape')
      else emit('switch', -1)
      break
    case 'Enter':
    case ' ':
      choose(depth, panel.active, true)
      break
    default: {
      const index = panel.items.findIndex(item =>
        item.enabled && displayLabel(item.label).toLocaleLowerCase().startsWith(key.toLocaleLowerCase()))
      if (index >= 0) highlight(depth, index, true)
    }
  }
}

watch(() => props.items, items => {
  void show(0, items, props.anchor, props.edge)
}, { immediate: true })
onBeforeUnmount(cancelHover)
defineExpose({ keydown, contains: (node: Node | null) => !!layer.value?.contains(node) })
</script>

<style scoped>
.application-menu-layer {
  position: fixed;
  inset: var(--titleBarHeight) 0 0;
  z-index: 11000;
  -webkit-app-region: no-drag;
  user-select: none;
}
.application-menu-surface { position: fixed; }
.application-menu-popup {
  position: relative;
  box-sizing: border-box;
  width: max-content;
  min-width: min(232px, calc(100vw - 10px));
  max-width: min(400px, calc(100vw - 10px));
  max-height: calc(100vh - var(--titleBarHeight) - 6px);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-radius: 10px;
  background: var(--floatBgColor, var(--editorBgColor));
  color: var(--floatFontColor, var(--editorColor));
  box-shadow: 0 8px 32px rgb(0 0 0 / 18%), 0 2px 6px rgb(0 0 0 / 10%);
  border: 1px solid var(--floatBorderColor);
  padding: 4px;
  font-size: 13px;
}
.menu-row {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  width: 100%;
  min-height: 28px;
  padding: 4px 9px 4px 6px;
  text-align: start;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  border-radius: 6px;
  cursor: default;
  outline: none;
}
.menu-row.selected { background: var(--floatHoverColor, var(--editorColor10)); }
.menu-row.selected:focus-visible { outline: 1px solid var(--themeColor); outline-offset: -1px; }
.menu-row:disabled { color: var(--editorColor40); }
.menu-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.menu-mark { display: flex; color: var(--themeColor); }
svg { width: 15px; height: 15px; }
svg path { fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
kbd {
  padding-left: 14px;
  font: inherit;
  white-space: nowrap;
  font-size: 12px;
  color: var(--editorColor60);
}
.menu-row:disabled kbd { color: inherit; }
.menu-separator { border-top: 1px solid var(--editorColor10); margin: 4px 6px; }
@media (forced-colors: active) {
  .application-menu-popup { border-color: CanvasText; }
  .menu-row.selected { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
