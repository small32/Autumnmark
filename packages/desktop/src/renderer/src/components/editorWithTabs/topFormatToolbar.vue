<template>
  <div
    ref="root"
    class="top-format-toolbar"
    @keydown.esc="closePaletteWithKeyboard"
  >
    <button
      v-if="!expanded"
      ref="foldButton"
      class="top-format-fold"
      type="button"
      :aria-label="label('expand')"
      :title="label('expand')"
      :aria-controls="toolbarId"
      aria-expanded="false"
      @mousedown.prevent
      @click="toggleExpanded"
    >
      <ArrowDown aria-hidden="true" />
    </button>
    <div
      v-show="expanded"
      :id="toolbarId"
      class="top-format-controls"
      role="group"
      :aria-label="t('preferences.editor.layout.topFormatToolbar')"
    >
      <div
        class="top-format-commands"
        @mousedown.capture="guardComposition"
        @click.capture="guardComposition"
      >
        <template
          v-for="item in commands"
          :key="item.id"
        >
          <select
            v-if="item.id === 'blockType'"
            class="top-format-type"
            :aria-label="label('paragraphType')"
            :title="label('paragraphType')"
            :value="displayState?.block ?? ''"
            :disabled="!displayState?.blockTypes.length"
            @change="setBlock"
          >
            <option
              value=""
              disabled
            >
              {{ label('paragraphType') }}
            </option>
            <option
              v-for="[type, name] in toolbarBlockTypes"
              :key="type"
              :value="type"
              :disabled="!displayState?.blockTypes.includes(type)"
            >
              {{ t('menu.paragraph.' + name) }}
            </option>
          </select>
          <button
            v-else-if="item.mark"
            type="button"
            :class="'mark-' + item.mark.type"
            :aria-label="t(item.mark.label)"
            :title="t(item.mark.label)"
            :aria-pressed="item.mark.type === 'link' ? undefined : !!displayState?.formats.includes(item.mark.type)"
            :aria-description="!htmlEnabled && (item.mark.type === 'sup' || item.mark.type === 'sub') ? label('htmlDisabled') : undefined"
            :disabled="markDisabled(item.mark.type)"
            @mousedown.prevent
            @click="emit('action', { kind: 'format', type: item.mark.type })"
          >
            <Link
              v-if="item.mark.type === 'link'"
              aria-hidden="true"
            />
            <span
              v-else-if="item.mark.type === 'sup'"
              aria-hidden="true"
            >x<sup>2</sup></span>
            <span
              v-else-if="item.mark.type === 'sub'"
              aria-hidden="true"
            >x<sub>2</sub></span>
            <span
              v-else
              aria-hidden="true"
            >{{ item.mark.symbol }}</span>
          </button>
          <button
            v-else-if="item.id === 'symbols'"
            type="button"
            class="mark-symbols"
            :aria-label="label('symbols')"
            :aria-expanded="symbolsOpen"
            :aria-controls="symbolsOpen ? paletteId : undefined"
            :disabled="!displayState?.symbols"
            @mousedown.prevent
            @click="toggleSymbolsPalette"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
            >
              <circle
                cx="8"
                cy="8"
                r="7"
              />
              <path
                stroke-linecap="round"
                d="M5.5 6.25v.5m5-.5v.5M5 9.5a3.5 3.5 0 0 0 6 0"
              />
            </svg>
          </button>
          <button
            v-else-if="item.id === 'color'"
            ref="paletteButton"
            class="top-format-color"
            type="button"
            :aria-label="label('colors')"
            :title="htmlEnabled ? label('colors') : label('htmlDisabled')"
            :aria-expanded="paletteOpen"
            :aria-controls="paletteOpen ? paletteId : undefined"
            :disabled="!htmlEnabled || !displayState?.styles"
            @mousedown.prevent
            @click="toggleColorPalette"
          >
            <span
              aria-hidden="true"
              :style="{ color: displayColor('color'), backgroundColor: displayColor('background-color') }"
            >A</span>
            <ArrowDown aria-hidden="true" />
          </button>
          <toolbar-font-controls
            v-else-if="item.id === 'font' && expanded"
            :document-id="documentId"
            :styles="displayState?.styles"
            :html-enabled="htmlEnabled"
            @close-family="restoreFontSelection"
            @change="(property, value) => emit('action', { kind: 'style', property, value })"
          />
          <button
            v-else-if="item.block"
            type="button"
            :disabled="!displayState?.blockTypes.includes(item.block[0])"
            :aria-pressed="displayState?.block === item.block[0]"
            @mousedown.prevent
            @click="emit('action', { kind: 'block', type: item.block[0] })"
          >
            {{ t('menu.paragraph.' + item.block[1]) }}
          </button>
        </template>
        <button
          type="button"
          class="top-format-center"
          :aria-label="centerContent ? t('editor.tabs.disableCenteredContent') : t('editor.tabs.enableCenteredContent')"
          :title="centerContent ? t('editor.tabs.disableCenteredContent') : t('editor.tabs.enableCenteredContent')"
          :aria-pressed="centerContent"
          @mousedown.prevent
          @click="toggleCenterContent"
        >
          <Rank aria-hidden="true" />
        </button>
      </div>
      <div class="top-format-actions">
        <toolbar-customizer compact />
        <button
          ref="collapseButton"
          type="button"
          :aria-label="label('collapse')"
          :title="label('collapse')"
          :aria-controls="toolbarId"
          aria-expanded="true"
          @mousedown.prevent
          @click="toggleExpanded"
        >
          <ArrowUp aria-hidden="true" />
        </button>
      </div>
    </div>
    <div
      v-if="expanded && paletteOpen && state?.styles"
      :id="paletteId"
      class="top-format-palette"
    >
      <div
        v-for="section in COLOR_SECTIONS"
        :key="section.type"
      >
        <div class="top-format-palette-label">
          {{ label(section.type === 'color' ? 'textColor' : 'backgroundColor') }}
        </div>
        <div class="top-format-swatches">
          <button
            v-for="swatch in section.swatches"
            :key="swatch.value ?? ''"
            class="top-format-swatch"
            type="button"
            :aria-label="swatchLabel(swatch.label, swatch.value)"
            :title="swatchLabel(swatch.label, swatch.value)"
            :aria-pressed="state.styles[colorProperty(section.type)] === swatch.value"
            @mousedown.prevent
            @click="chooseColor(colorProperty(section.type), swatch.value)"
          >
            <span
              aria-hidden="true"
              :class="{ 'default-swatch': !swatch.value }"
              :style="{ backgroundColor: swatch.value ?? undefined }"
            />
          </button>
        </div>
      </div>
    </div>
    <symbol-palette
      v-if="expanded && symbolsOpen && state?.symbols"
      :id="paletteId"
      class="top-format-palette"
      @choose="chooseSymbol"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { ArrowDown, ArrowUp, Link, Rank } from '@element-plus/icons-vue'
import { COLOR_SECTIONS, type InlineStyleProperty } from '@muyajs/core'
import { t } from '@/i18n'
import { usePreferencesStore } from '@/store/preferences'
import { normalizeToolbarItems } from '@shared/preferences/toolbar'
import { toolbarBlockTypes, type ToolbarAction, type ToolbarState } from './formatToolbarCommands'
import ToolbarCustomizer from './toolbarCustomizer.vue'
import ToolbarFontControls from './toolbarFontControls.vue'

const SymbolPalette = defineAsyncComponent(() => import('./symbolPalette.vue'))

const props = defineProps<{
  documentId?: string
  expanded: boolean
  composing: boolean
  htmlEnabled: boolean
  state: ToolbarState | null
}>()
const emit = defineEmits<{
  'update:expanded': [expanded: boolean]
  action: [action: ToolbarAction]
}>()

// 组合输入期间旧选区仅用于显示，不能用于执行命令。
const formatting = computed<{ id?: string; state: ToolbarState | null }>(previous => ({
  id: props.documentId,
  state: props.composing ? (previous?.id === props.documentId ? previous?.state ?? null : null) : props.state
}))
const displayState = computed(() => formatting.value.state)
function guardComposition(event: MouseEvent) {
  if (!props.composing) return
  event.preventDefault()
  event.stopPropagation()
}

const toolbarId = useId()
const paletteId = useId()
const root = ref<HTMLElement | null>(null)
const foldButton = ref<HTMLButtonElement | null>(null)
const collapseButton = ref<HTMLButtonElement | null>(null)
const paletteButton = ref<HTMLButtonElement | null>(null)
const paletteOpen = ref(false)
const symbolsOpen = ref(false)
const selectionHighlight = 'format-toolbar-selection'
let editorSelection: { editor: HTMLElement; range?: Range; backward: boolean } | undefined
const preferencesStore = usePreferencesStore()
const centerContent = computed(() => preferencesStore.centerContent)
function toggleCenterContent(): void {
  preferencesStore.SET_SINGLE_PREFERENCE({ type: 'centerContent', value: !preferencesStore.centerContent })
}
const label = (key: string) => t('preferences.editor.layout.formatToolbar.' + key)
const marks = [
  { type: 'strong', symbol: 'B', label: 'menu.format.bold' },
  { type: 'em', symbol: 'I', label: 'menu.format.italic' },
  { type: 'del', symbol: 'S', label: 'menu.format.strikethrough' },
  { type: 'sup', label: 'menu.format.superscript' },
  { type: 'sub', label: 'menu.format.subscript' },
  { type: 'link', label: 'menu.format.hyperlink' }
] as const
function markDisabled(type: string) {
  if (type === 'link') return !displayState.value?.link
  if (type === 'sup' || type === 'sub') return !props.htmlEnabled || !displayState.value?.script
  return !displayState.value?.inline
}
const commands = computed(() => normalizeToolbarItems(preferencesStore.topFormatToolbarItems).map(id => ({
  id,
  mark: marks.find(mark => mark.type === id),
  block: toolbarBlockTypes.find(([type]) => type === id)
})))
watch(commands, () => {
  paletteOpen.value = false
  symbolsOpen.value = false
})
watch(() => props.documentId, () => {
  paletteOpen.value = false
  symbolsOpen.value = false
  clearEditorSelection()
})
const readValue = (event: Event) => (event.target as HTMLSelectElement).value
const colorProperty = (type: 'color' | 'bg_color') => type === 'color' ? 'color' : 'background-color'

async function toggleExpanded(event: MouseEvent): Promise<void> {
  const expanded = !props.expanded
  emit('update:expanded', expanded)
  if (event.detail === 0) {
    await nextTick()
    const button = expanded ? collapseButton.value : foldButton.value
    button?.focus({ preventScroll: true })
  }
}

function setBlock(event: Event) {
  const choice = toolbarBlockTypes.find(([value]) => value === readValue(event))
  if (choice) emit('action', { kind: 'block', type: choice[0] })
}

function toggleColorPalette() {
  const open = !paletteOpen.value
  symbolsOpen.value = false
  paletteOpen.value = open
}

function toggleSymbolsPalette() {
  const open = !symbolsOpen.value
  paletteOpen.value = false
  symbolsOpen.value = open
}

function chooseSymbol(value: string) {
  symbolsOpen.value = false
  emit('action', { kind: 'symbol', value })
}

function chooseColor(property: InlineStyleProperty, value: string | null) {
  paletteOpen.value = false
  emit('action', { kind: 'style', property, value })
}

function displayColor(property: InlineStyleProperty) {
  const value = displayState.value?.styles?.[property]
  return value === 'mixed' ? undefined : value ?? undefined
}

function swatchLabel(name: string, value: string | null) {
  return value ? `${label(name)} (${value})` : label('default')
}

function closePaletteWithKeyboard(event: KeyboardEvent) {
  if (!paletteOpen.value && !symbolsOpen.value) return
  event.stopPropagation()
  paletteOpen.value = false
  symbolsOpen.value = false
  paletteButton.value?.focus()
}

function rememberEditorSelection(event: FocusEvent) {
  if (!props.expanded || !props.htmlEnabled || !props.state?.styles || !(event.target instanceof HTMLElement) ||
      !(event.relatedTarget instanceof Node) || !root.value?.contains(event.relatedTarget)) return
  const editor = event.target.closest<HTMLElement>('.editor-component[contenteditable="true"], .source-code .CodeMirror .cm-content')
  if (!editor) return
  // Blink still exposes the editor range on focusout. The font search input owns the native selection after that.
  const selection = document.getSelection()
  const nativeRange = selection?.rangeCount ? selection.getRangeAt(0) : undefined
  const range = nativeRange && editor.contains(nativeRange.commonAncestorContainer) ? nativeRange.cloneRange() : undefined
  editorSelection = { editor, range, backward: selection?.direction === 'backward' }
  if (range && !range.collapsed) CSS.highlights.set(selectionHighlight, new Highlight(range))
}

function clearEditorSelection() {
  if (!editorSelection) return
  editorSelection = undefined
  CSS.highlights.delete(selectionHighlight)
}

function restoreFontSelection() {
  const saved = editorSelection
  if (!saved || !document.activeElement?.closest('.toolbar-font-family')) return
  clearEditorSelection()
  const { editor, range, backward } = saved
  if (!editor.isConnected || !editor.checkVisibility() || editor.closest('[inert]')) return
  if (range && !editor.contains(range.commonAncestorContainer)) return
  editor.focus({ preventScroll: true })
  if (range) {
    const { startContainer, startOffset, endContainer, endOffset } = range
    const selection = document.getSelection()
    if (backward) selection?.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset)
    else selection?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset)
  }
}

function closeOutside(event: Event) {
  const target = event.target
  if (!(target instanceof Element) || root.value?.contains(target)) return
  if (!target.closest('.toolbar-font-family-menu')) clearEditorSelection()
  paletteOpen.value = false
  symbolsOpen.value = false
}

watch(() => props.expanded && props.htmlEnabled && !!props.state?.styles, canSetStyle => {
  if (!canSetStyle) {
    clearEditorSelection()
    paletteOpen.value = false
    symbolsOpen.value = false
  }
})
onMounted(() => {
  root.value?.parentElement?.addEventListener('focusout', rememberEditorSelection)
  document.addEventListener('pointerdown', closeOutside, true)
  document.addEventListener('focusin', closeOutside)
})
onBeforeUnmount(() => {
  root.value?.parentElement?.removeEventListener('focusout', rememberEditorSelection)
  clearEditorSelection()
  document.removeEventListener('pointerdown', closeOutside, true)
  document.removeEventListener('focusin', closeOutside)
})
</script>

<style scoped>
:global(.editor-component :not(.mu-hide)::highlight(format-toolbar-selection)) {
  color: var(--editor-color);
  background-color: var(--selection-color, var(--selectionColor));
}
.top-format-toolbar {
  position: relative;
  z-index: 5;
  flex: none;
  color: var(--editorColor);
}
.top-format-toolbar::before {
  position: absolute;
  inset-block-start: 100%;
  inset-inline: 0;
  height: 15px;
  background: linear-gradient(color-mix(in srgb, var(--themeColor) 7%, transparent), transparent);
  pointer-events: none;
  content: '';
}
.top-format-fold {
  position: absolute;
  top: 100%;
  right: 8px;
  display: grid;
  place-items: center;
  width: 30px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: color-mix(in srgb, var(--editorColor) 63%, var(--editorBgColor));
  cursor: pointer;
}
.top-format-fold svg {
  width: 13px;
  height: 13px;
  stroke: currentColor;
  stroke-width: 24;
  transform: scale(1.12, 0.66);
}
.top-format-fold:is(:hover, :focus-visible) {
  color: var(--themeColor);
}
.top-format-controls {
  --action-size: 26px;
  --action-group-width: calc(2 * var(--action-size) + 9px);
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, max-content) minmax(var(--action-group-width), 1fr);
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  background: var(--editorBgColor);
  font-size: 13px;
}
.top-format-commands {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 3px;
  grid-column: 2;
  min-width: 0;
}
.top-format-controls button,
.top-format-controls select,
.top-format-swatch {
  height: 27px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 4px;
  background-color: transparent;
  color: inherit;
  font: inherit;
}
.top-format-controls button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 2px;
  min-width: 27px;
}
.top-format-actions {
  position: relative;
  grid-column: 3;
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 3px;
  padding-inline-start: 6px;
}
.top-format-actions::before {
  position: absolute;
  inset-inline-start: 0;
  top: 50%;
  width: 1px;
  height: 12px;
  background: var(--floatBorderColor);
  transform: translateY(-50%);
  content: '';
}
.top-format-actions button {
  width: var(--action-size);
  min-width: var(--action-size);
  height: var(--action-size);
  padding: 0;
  color: color-mix(in srgb, var(--editorColor) 68%, var(--editorBgColor));
  cursor: pointer;
}
.top-format-actions button:is(:hover, :focus-visible) {
  color: var(--editorColor);
}
.top-format-center[aria-pressed="true"] {
  color: var(--themeColor);
  background-color: var(--floatHoverColor);
}
.top-format-center svg {
  stroke-width: 1.6;
}
.top-format-actions svg {
  transform: scaleY(0.8);
}
.top-format-type {
  max-width: 148px;
}
.top-format-controls option {
  background: var(--editorBgColor);
  color: var(--editorColor);
}
.top-format-controls :is(button, select):not(:disabled):hover,
.top-format-controls button[aria-pressed="true"],
.top-format-controls .top-format-color[aria-expanded="true"],
.top-format-swatch:hover {
  background-color: var(--floatHoverColor);
}
.top-format-controls button[aria-pressed="true"],
.top-format-swatch[aria-pressed="true"] {
  border-color: var(--themeColor);
}
.top-format-controls :disabled {
  opacity: 0.48;
}
.top-format-controls svg {
  width: 15px;
  height: 15px;
}
.top-format-controls .top-format-color svg {
  width: 10px;
}
.top-format-controls .mark-strong {
  font-weight: 700;
}
.top-format-controls .mark-em {
  font-style: italic;
}
.mark-del {
  text-decoration: line-through;
}
.mark-sup span,
.mark-sub span {
  line-height: 1;
}
.mark-sup sup,
.mark-sub sub {
  position: relative;
  font-size: 0.72em;
  line-height: 0;
  vertical-align: baseline;
}
.mark-sup sup {
  top: -0.45em;
}
.mark-sub sub {
  bottom: -0.25em;
}
.top-format-color span {
  padding: 0 2px;
  border-bottom: 2px solid currentColor;
  line-height: 1.2;
}
.top-format-palette {
  position: absolute;
  top: calc(100% + 7px);
  left: 50%;
  display: grid;
  gap: 8px;
  box-sizing: border-box;
  width: min(252px, calc(100% - 16px));
  padding: 8px;
  border: 1px solid var(--floatBorderColor);
  border-radius: 8px;
  background: var(--floatBgColor);
  box-shadow: 0 3px 12px var(--editorColor20);
  transform: translateX(-50%);
}
.top-format-palette-label {
  margin: 0 0 3px 3px;
  color: var(--editorColor80);
  font-size: 12px;
}
.top-format-swatches {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 2px;
}
.top-format-swatch {
  display: grid;
  place-items: center;
  min-width: 0;
  padding: 0;
}
.top-format-swatch span {
  position: relative;
  width: 15px;
  height: 15px;
  border: 1px solid var(--editorColor20);
  border-radius: 3px;
}
.default-swatch::before {
  position: absolute;
  inset-inline-start: 1px;
  top: 6px;
  width: 12px;
  height: 1px;
  background-color: currentColor;
  transform: rotate(-45deg);
  content: '';
}
@container (max-width: 460px) {
  .top-format-controls {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 4px;
  }
  .top-format-commands {
    grid-area: 1 / 1;
  }
  .top-format-actions {
    grid-area: 1 / 2;
  }
}
@media (pointer: coarse) {
  .top-format-fold {
    align-items: start;
    width: 44px;
    height: 44px;
    padding-block-start: 2.5px;
  }
  .top-format-controls {
    --action-size: 44px;
  }
}
</style>