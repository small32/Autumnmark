<template>
  <div class="toolbar-font-size">
    <input
      ref="sizeInput"
      v-model="sizeText"
      type="text"
      autocomplete="off"
      :spellcheck="false"
      :aria-label="sizeLabel"
      :title="htmlEnabled ? label('fontSizeHint') : label('htmlDisabled')"
      :placeholder="sizeLabel + ' · ' + (currentSize === 'mixed' ? label('mixed') : 'px')"
      :disabled="disabled"
      @input="clearSizeError"
      @change="commitSize"
      @keydown.enter="submitSize"
      @keydown.esc.stop="discardSize"
      @blur="discardSize"
    >
    <span class="toolbar-size-presets">
      <select
        :value="currentSize ?? ''"
        :aria-label="label('fontSizePresets')"
        :title="htmlEnabled ? label('fontSizePresets') : label('htmlDisabled')"
        :disabled="disabled"
        @change="pickSize"
      >
        <option
          v-if="currentSize && !sizePresets.some(option => option.value === currentSize)"
          :value="currentSize"
          disabled
        >
          {{ currentSize === 'mixed' ? label('mixed') : currentSize }}
        </option>
        <option
          v-for="option in sizePresets"
          :key="option.value"
          :value="option.value"
        >
          {{ option.label }}
        </option>
      </select>
      <ArrowDown aria-hidden="true" />
    </span>
  </div>
  <el-select-v2
    ref="family"
    class="toolbar-font-family"
    size="small"
    filterable
    default-first-option
    popper-class="pref-dropdown toolbar-font-family-menu"
    :model-value="familyValue"
    :options="familyOptions"
    :aria-label="label('fontFamily')"
    :title="htmlEnabled ? label('fontFamily') : label('htmlDisabled')"
    :placeholder="familyPlaceholder"
    :no-match-text="t('preferences.fontStack.noMatches')"
    :disabled="disabled"
    @change="setFamily"
    @visible-change="onFamilyVisibilityChange"
  />
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowDown } from '@element-plus/icons-vue'
import { validInlineStyleValue, type TInlineStyleSelection } from '@muyajs/core'
import { t } from '@/i18n'
import '@/prefComponents/common/dropdownAppearance.css'
import { loadSystemFontFamilies, parseFontFamilies } from '@/util/fontFamilies'

const props = defineProps<{
  documentId?: string
  styles?: TInlineStyleSelection | null
  htmlEnabled: boolean
}>()
const emit = defineEmits<{
  change: [property: 'font-size' | 'font-family', value: string | null]
  'close-family': []
}>()
const label = (key: string) => t('preferences.editor.layout.formatToolbar.' + key)
const disabled = computed(() => !props.htmlEnabled || !props.styles)
const sizeLabel = computed(() => t('preferences.editor.textEditor.fontSize'))
const sizeInput = ref<HTMLInputElement>()
const family = ref<{ blur: () => void }>()
const sizePresets = computed(() => [
  { value: '', label: label('default') },
  { value: '0.875em', label: label('small') },
  { value: '1.125em', label: label('large') },
  ...[10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72].map(size => ({ value: size + 'px', label: size + 'px' }))
])
const currentSize = computed(() => props.styles?.['font-size'] ?? null)
const sizeDraft = ref<string | null>(null)
const sizeText = computed({
  get: () => sizeDraft.value ?? (currentSize.value === 'mixed' ? '' : currentSize.value ?? ''),
  set: (value: string) => { sizeDraft.value = value }
})

watch(currentSize, () => { sizeDraft.value = null })
watch(() => props.documentId, () => {
  sizeDraft.value = null
  sizeInput.value?.setCustomValidity('')
  if (document.activeElement?.closest('.toolbar-font-family')) family.value?.blur()
})

function clearSizeError(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  input.setCustomValidity('')
}

function discardSize(event: Event) {
  sizeDraft.value = null
  clearSizeError(event)
}

function commitSize(event: Event) {
  if (disabled.value || sizeDraft.value === null) return
  const input = event.currentTarget as HTMLInputElement
  const raw = sizeDraft.value.trim().toLowerCase()
  const value = /\d$/.test(raw) ? raw + 'px' : raw
  if (value && (!validInlineStyleValue('font-size', value) || Number.parseFloat(value) <= 0)) {
    input.setCustomValidity(label('fontSizeHint'))
    input.reportValidity()
    return
  }
  sizeDraft.value = null
  if ((value || null) !== currentSize.value) emit('change', 'font-size', value || null)
}

function submitSize(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  if (currentSize.value === 'mixed' && sizeDraft.value === null) sizeDraft.value = ''
  commitSize(event)
}

function pickSize(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('change', 'font-size', value || null)
}

const genericFamilies = [['sans-serif', 'sansSerif'], ['serif', 'serif'], ['monospace', 'monospace']] as const
const installedFonts = shallowRef<string[]>([])
const currentFamily = computed(() => props.styles?.['font-family'])
const familyPlaceholder = computed(() => label('fontFamily') + ' · ' + label(currentFamily.value === 'mixed' ? 'mixed' : 'default'))
const familyValue = computed(() => {
  const value = currentFamily.value
  if (value === 'mixed') return undefined
  if (!value) return ''
  if (genericFamilies.some(([family]) => family === value)) return value
  const names = parseFontFamilies(value)
  return names.length === 1 && installedFonts.value.includes(names[0]) ? JSON.stringify(names[0]) : value
})
const familyOptions = computed(() => {
  const options = [
    { value: '', label: label('default') },
    ...genericFamilies.map(([value, name]) => ({ value, label: label(name) })),
    ...installedFonts.value.map(font => ({ value: JSON.stringify(font), label: font }))
  ]
  const value = familyValue.value
  if (value && !options.some(option => option.value === value))
    options.push({ value, label: parseFontFamilies(value).join(', ') })
  return options
})

async function setFamily(value: string) {
  const id = props.documentId
  // The picker refocuses its search field after change. Return focus to the formatted selection afterwards.
  await nextTick()
  if (id === props.documentId) emit('change', 'font-family', value || null)
}

function onFamilyVisibilityChange(open: boolean) {
  if (!open) emit('close-family')
}

onMounted(async() => {
  installedFonts.value = await loadSystemFontFamilies()
})
</script>

<style scoped>
.toolbar-font-size,
.toolbar-font-family {
  box-sizing: border-box;
  max-width: 100%;
  font: inherit;
}
.toolbar-font-size {
  display: flex;
  width: 10em;
  height: 27px;
  border: 1px solid var(--floatBorderColor);
  border-radius: 4px;
}
.toolbar-font-size input {
  flex: 1;
  min-width: 0;
  padding: 0 5px;
  border: 0;
  background-color: transparent;
  color: inherit;
  font: inherit;
}
.toolbar-font-size input::placeholder {
  color: var(--editorColor80);
}
.toolbar-font-size:focus-within {
  outline: 1px solid var(--themeColor);
}
.toolbar-font-size:has(:disabled) {
  opacity: 0.48;
}
.toolbar-size-presets {
  position: relative;
  display: grid;
  place-items: center;
  width: 22px;
}
.toolbar-size-presets select {
  position: absolute;
  inset: 0;
  width: 100%;
  padding: 0;
  border: 0;
  appearance: none;
  background: transparent;
  color: transparent;
  font: inherit;
  cursor: pointer;
}
.toolbar-size-presets option {
  background: var(--editorBgColor);
  color: var(--editorColor);
}
.toolbar-size-presets svg {
  width: 12px;
  color: var(--editorColor80);
  pointer-events: none;
}
.toolbar-font-family {
  width: 12em;
  --el-fill-color-blank: var(--editorBgColor);
  --el-border-color: var(--floatBorderColor);
  --el-text-color-regular: var(--editorColor);
  --el-text-color-placeholder: var(--editorColor80);
}
.toolbar-font-family :deep(.el-select__wrapper) {
  min-height: 27px;
  font: inherit;
}
</style>
