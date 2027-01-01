<template>
  <div
    ref="menubar"
    class="application-menubar"
    role="menubar"
    :aria-label="t('titleBar.applicationMenu')"
    @focusout="handleFocusOut"
  >
    <button
      v-for="(category, index) in categories"
      :key="category.index"
      type="button"
      role="menuitem"
      class="plain-button application-menubar__item"
      :class="{ 'is-open': openIndex === category.index }"
      :disabled="!category.enabled"
      :tabindex="focusedIndex === index ? 0 : -1"
      aria-haspopup="menu"
      :aria-expanded="openIndex === category.index"
      @mousedown.prevent
      @focus="focusedIndex = index"
      @pointerenter="hoverCategory(category)"
      @click="openMenu(category, $event.detail ? null : 'first')"
      @keydown="handleKeydown($event, index)"
    >
      {{ displayLabel(category.label) }}
    </button>
  </div>
  <Teleport to="body">
    <application-dropdown
      v-if="anchor && currentItems?.length"
      ref="dropdown"
      :items="currentItems"
      :anchor="anchor"
      :edge="initialEdge"
      @choose="close($event, 'dismiss')"
      @escape="close(null, 'escape')"
      @switch="moveCategory"
      @dismiss="dismiss"
    />
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ApplicationMenuCategory, ApplicationMenuSnapshot } from '@shared/types/menu'
import ApplicationDropdown from './applicationDropdown.vue'
import { displayLabel } from './menuLabel'

const { t, locale } = useI18n()
const categories = ref<ApplicationMenuCategory[]>([])
const menubar = ref<HTMLElement | null>(null)
const focusedIndex = ref(0)
const openIndex = ref<number | null>(null)
const anchor = shallowRef<HTMLButtonElement | null>(null)
const initialEdge = ref<'first' | 'last' | null>(null)
const snapshot = shallowRef<ApplicationMenuSnapshot | null>(null)
const dropdown = ref<InstanceType<typeof ApplicationDropdown>>()
const currentItems = computed(() => snapshot.value?.categories.find(item => item.index === openIndex.value)?.items)
let request = 0

interface MenuFocus {
  element: HTMLElement
  documentId?: string
  selection?: { range: Range; backward: boolean }
}

let altPending = false
let returnFocus: MenuFocus | undefined

const loadCategories = async (): Promise<void> => {
  dismiss()
  try {
    categories.value = await window.electron.windowControl.getApplicationMenuCategories()
    if (!categories.value[focusedIndex.value]?.enabled) {
      focusedIndex.value = categories.value.findIndex((category) => category.enabled)
    }
  } catch (error) {
    console.error('Failed to load application menu', error)
  }
}

watch(locale, loadCategories, { immediate: true })
const offCategoriesChanged = window.electron.ipcRenderer.on(
  'mt::menu::application-categories-changed',
  loadCategories
)

const rememberFocus = (element: Element | null): void => {
  returnFocus = undefined
  if (!(element instanceof HTMLElement) || element === document.body) return

  const documentId = element.closest<HTMLElement>('.document-body')?.dataset.documentId
  returnFocus = { element, documentId }
  const editor = element.closest('.editor-component')
  const selection = document.getSelection()
  if (!editor || !selection?.rangeCount) return

  const range = selection.getRangeAt(0)
  if (editor.contains(range.commonAncestorContainer)) {
    returnFocus.selection = {
      range: range.cloneRange(),
      backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
    }
  }
}

const leaveMenu = (): void => {
  const previous = returnFocus
  returnFocus = undefined
  const active = document.activeElement
  if (previous?.element.isConnected &&
      previous.documentId === previous.element.closest<HTMLElement>('.document-body')?.dataset.documentId) {
    const { element, selection } = previous
    element.focus({ preventScroll: true })
    if (document.activeElement === element) {
      if (selection && element.closest('.editor-component')?.contains(selection.range.commonAncestorContainer)) {
        const { startContainer, startOffset, endContainer, endOffset } = selection.range
        document.getSelection()?.setBaseAndExtent(
          selection.backward ? endContainer : startContainer,
          selection.backward ? endOffset : startOffset,
          selection.backward ? startContainer : endContainer,
          selection.backward ? startOffset : endOffset
        )
      }
      return
    }
  }

  const editors = document.querySelectorAll<HTMLElement>(
    '.document-body :is(.CodeMirror .cm-content, .editor-wrapper:not(.source) .editor-component)'
  )
  const editor = Array.from(editors).find(element => element.getClientRects().length && !element.closest('[inert]'))
  editor?.focus({ preventScroll: true })
  if (document.activeElement === active && active instanceof HTMLElement) active.blur()
}

const handleFocusOut = (event: FocusEvent): void => {
  if (openIndex.value === null && event.relatedTarget instanceof Node && !menubar.value?.contains(event.relatedTarget)) {
    returnFocus = undefined
  }
}

const blocksAlt = (target: Element | null): boolean => {
  if (openIndex.value !== null) return true
  if (target?.closest('input, textarea, select') && !target.closest('.CodeMirror')) return true
  const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
  return Array.from(dialogs).some(dialog => dialog.getClientRects().length && getComputedStyle(dialog).visibility === 'visible')
}

const isPlainAlt = (event: KeyboardEvent): boolean =>
  event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
  !event.isComposing && !event.getModifierState('AltGraph')

const cancelAlt = (): void => { altPending = false }

const handleAltDown = (event: KeyboardEvent): void => {
  if (event.repeat && isPlainAlt(event)) return
  altPending = isPlainAlt(event) && !blocksAlt(document.activeElement)
}

const handleAltUp = (event: KeyboardEvent): void => {
  if (event.key !== 'Alt') return
  const wasPending = altPending
  cancelAlt()
  const active = document.activeElement
  if (!wasPending || !isPlainAlt(event) || blocksAlt(active)) return

  if (menubar.value?.contains(active)) {
    event.preventDefault()
    event.stopPropagation()
    leaveMenu()
    return
  }

  const first = menubar.value?.querySelector<HTMLButtonElement>('button:enabled')
  if (first) {
    event.preventDefault()
    event.stopPropagation()
    rememberFocus(active)
    first.focus()
  }
}

const openMenu = async (category: ApplicationMenuCategory, edge: 'first' | 'last' | null = null): Promise<void> => {
  if (!category.enabled || openIndex.value === category.index) return
  const index = categories.value.indexOf(category)
  const button = menubar.value?.querySelectorAll('button')[index]
  if (!button) return
  if (edge) button.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  const opening = openIndex.value === null
  if (opening && !menubar.value?.contains(document.activeElement)) rememberFocus(document.activeElement)

  openIndex.value = category.index
  anchor.value = button
  initialEdge.value = edge
  if (!opening) return

  const ticket = ++request
  try {
    const tree = await window.electron.windowControl.openApplicationMenu()
    if (ticket !== request) {
      if (tree) finish(tree.serial, null)
      return
    }
    snapshot.value = tree
    if (!currentItems.value?.length) dismiss()
  } catch (error) {
    if (ticket === request) dismiss()
    console.error('Failed to open application menu', error)
  }
}

function hoverCategory(category: ApplicationMenuCategory): void {
  if (openIndex.value !== null) void openMenu(category)
}

function finish(serial: number, command: number | null): void {
  void window.electron.windowControl.finishApplicationMenu(serial, command)
    .catch(error => console.error('Failed to finish application menu', error))
}

function close(command: number | null, reason: 'dismiss' | 'escape' | 'blur'): void {
  if (openIndex.value === null) return
  const tree = snapshot.value
  const button = anchor.value
  const active = document.activeElement
  const inMenu = menubar.value?.contains(active) || dropdown.value?.contains(active)
  request++
  openIndex.value = null
  snapshot.value = null
  anchor.value = null
  if (inMenu && reason === 'escape') {
    button?.focus({ preventScroll: true })
  } else if ((inMenu || (command !== null && returnFocus && active !== returnFocus.element)) && reason !== 'blur') {
    // 剪贴板类菜单动作在主进程收到命令时立即读取当前焦点控件。
    leaveMenu()
  } else {
    returnFocus = undefined
  }
  if (tree) finish(tree.serial, command)
}

function dismiss(): void {
  close(null, 'dismiss')
}

function outside(event: PointerEvent): void {
  cancelAlt()
  if (openIndex.value === null || !(event.target instanceof Node)) return
  if (menubar.value?.contains(event.target) || dropdown.value?.contains(event.target)) return
  dismiss()
}

function blurMenu(): void {
  cancelAlt()
  close(null, 'blur')
}

function moveCategory(direction: number): void {
  const enabled = categories.value.filter(item => item.enabled)
  const current = enabled.findIndex(item => item.index === openIndex.value)
  if (current < 0) return
  const next = enabled[(current + direction + enabled.length) % enabled.length]
  void openMenu(next, 'first')
}

function handleMenuKey(event: KeyboardEvent): void {
  if (openIndex.value === null || event.isComposing) return
  if (event.key === 'Tab' || isPlainAlt(event)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    dismiss()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    dismiss()
    return
  }
  // 鼠标打开菜单时焦点仍留在编辑器，退格和删除键不应改动文档。
  if (event.key === 'Backspace' || event.key === 'Delete') {
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  if (event.key.length > 1 && !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', 'Escape'].includes(event.key)) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (dropdown.value) dropdown.value.keydown(event.key)
  else if (event.key === 'Escape') close(null, 'escape')
}

const stopWindowEvents = (['mt::window-maximize', 'mt::window-unmaximize', 'mt::window-enter-full-screen',
  'mt::window-leave-full-screen'] as const).map(channel => window.electron.ipcRenderer.on(channel, dismiss))

onMounted(() => {
  window.addEventListener('keydown', handleAltDown, true)
  window.addEventListener('keydown', handleMenuKey, true)
  window.addEventListener('keyup', handleAltUp, true)
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('blur', blurMenu)
  window.addEventListener('resize', dismiss)
})
onBeforeUnmount(() => {
  blurMenu()
  offCategoriesChanged()
  for (const stop of stopWindowEvents) stop()
  window.removeEventListener('keydown', handleAltDown, true)
  window.removeEventListener('keydown', handleMenuKey, true)
  window.removeEventListener('keyup', handleAltUp, true)
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('blur', blurMenu)
  window.removeEventListener('resize', dismiss)
})

const handleKeydown = (event: KeyboardEvent, index: number): void => {
  if (openIndex.value !== null) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    leaveMenu()
    return
  }
  const buttons = Array.from(
    menubar.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []
  )
  const current = buttons.indexOf(event.currentTarget as HTMLButtonElement)
  let next: number
  switch (event.key) {
    case 'ArrowRight':
      next = (current + 1) % buttons.length
      break
    case 'ArrowLeft':
      next = (current + buttons.length - 1) % buttons.length
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = buttons.length - 1
      break
    case 'Enter':
    case ' ':
    case 'ArrowDown':
    case 'ArrowUp':
      event.preventDefault()
      event.stopPropagation()
      void openMenu(categories.value[index], event.key === 'ArrowUp' ? 'last' : 'first')
      return
    default:
      return
  }
  event.preventDefault()
  buttons[next]?.focus()
}
</script>

<style scoped>
.application-menubar {
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.application-menubar__item {
  flex: none;
  height: 26px;
  padding: 0 9px;
  border-radius: 4px;
  color: inherit;
  font-size: 13px;
  white-space: nowrap;
}

.application-menubar__item:not(:disabled):hover {
  background: var(--editorColor10);
}

.application-menubar__item:not(:disabled):active,
.application-menubar__item:not(:disabled).is-open {
  background: color-mix(in srgb, var(--editorColor) 18%, transparent);
}

.application-menubar__item:disabled {
  color: var(--editorColor40);
  cursor: default;
}

@media (max-width: 900px) {
  .application-menubar__item {
    padding: 0 6px;
  }
}

@media (max-width: 650px) {
  .application-menubar__item {
    padding-inline: 3px;
  }
}
</style>
