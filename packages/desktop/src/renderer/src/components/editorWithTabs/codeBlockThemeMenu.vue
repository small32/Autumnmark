<template>
  <div
    :id="codeBlockSettings.popoverId"
    ref="popover"
    class="code-block-theme-menu"
    popover="auto"
    role="dialog"
    :aria-label="codeBlockSettings.label()"
    @beforetoggle="setAnchor"
    @toggle="focusSelection"
    @keydown="moveFocus"
  >
    <ul>
      <li
        v-for="option in options"
        :key="option.value"
      >
        <button
          type="button"
          :aria-current="option.value === preferences.codeBlockTheme || undefined"
          @click="selectTheme(option.value)"
        >
          <Check aria-hidden="true" />
          {{ option.label }}
        </button>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Check } from '@element-plus/icons-vue'
import { usePreferencesStore } from '@/store/preferences'
import { codeBlockSettings, codeBlockThemeOptions, saveCodeBlockTheme } from '@/util/codeBlockTheme'

const props = defineProps<{ documentId?: string }>()
const preferences = usePreferencesStore()
const options = computed(codeBlockThemeOptions)
const popover = ref<HTMLElement>()
let anchor: Element | null = null

onBeforeUnmount(() => anchor?.classList.remove('code-block-theme-anchor'))
watch(() => props.documentId, () => {
  if (popover.value?.matches(':popover-open')) popover.value.hidePopover()
  anchor?.classList.remove('code-block-theme-anchor')
  anchor = null
})

function setAnchor(event: ToggleEvent): void {
  anchor?.classList.remove('code-block-theme-anchor')
  anchor = event.newState === 'open' ? event.source : null
  anchor?.classList.add('code-block-theme-anchor')
}

function focusSelection(event: ToggleEvent): void {
  if (event.newState === 'open') popover.value?.querySelector<HTMLButtonElement>('[aria-current]')?.focus()
}

function moveFocus(event: KeyboardEvent): void {
  const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (!offset || !(event.target instanceof HTMLButtonElement) || !popover.value) return
  const buttons = Array.from(popover.value.querySelectorAll('button'))
  const index = buttons.indexOf(event.target)
  if (index < 0) return
  event.preventDefault()
  buttons[(index + offset + buttons.length) % buttons.length].focus()
}

function selectTheme(value: string): void {
  popover.value?.hidePopover()
  if (value !== preferences.codeBlockTheme) void saveCodeBlockTheme(value)
}
</script>

<style scoped>
:global(.code-block-theme-anchor) {
  anchor-name: --code-block-theme-trigger;
}

.code-block-theme-menu {
  inset: auto;
  position: fixed;
  position-anchor: --code-block-theme-trigger;
  top: anchor(bottom);
  right: anchor(right);
  position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
  position-visibility: anchors-visible;
  width: 190px;
  max-height: min(320px, 55vh);
  margin: 4px 0;
  padding: 4px;
  color: var(--editorColor);
  background: var(--floatBgColor);
  border: 1px solid var(--floatBorderColor);
  border-radius: 8px;
  box-shadow: 0 8px 20px rgb(0 0 0 / 16%);
  overflow: auto;
  overscroll-behavior: contain;
}

ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  color: inherit;
  font: inherit;
  text-align: start;
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}

button:is(:hover, :focus-visible) {
  background: var(--floatHoverColor);
}

button svg {
  flex: 0 0 14px;
  visibility: hidden;
}

button[aria-current] svg {
  color: var(--themeColor);
  visibility: visible;
}
</style>
