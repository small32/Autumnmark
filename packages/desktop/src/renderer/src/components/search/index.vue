<template>
  <div
    v-show="showSearch"
    class="search-bar"
  >
    <button
      type="button"
      class="plain-button left-arrow"
      :aria-label="t('menu.edit.replace')"
      :aria-expanded="type === 'replace'"
      @click="toggleSearchType"
    >
      <el-icon
        :size="14"
        :class="{ 'arrow-right': type === 'search' }"
      >
        <ArrowDown />
      </el-icon>
    </button>
    <div class="right-controls">
      <section class="search">
        <div
          class="input-wrapper input-focus-border"
          :class="{ error: !!searchErrorMsg }"
        >
          <input
            ref="search"
            v-model="searchValue"
            type="text"
            :placeholder="t('search.searchPlaceholder')"
            @keydown="handleSearchKey"
          >
          <div class="controls">
            <div
              ref="jumpControls"
              class="search-result"
              @focusout="handleJumpFocusOut"
            >
              <button
                ref="jumpButton"
                type="button"
                class="plain-button match-counter"
                :aria-label="canJump ? t('search.jumpCurrent', { current: highlightIndex + 1, count: highlightCount }) : undefined"
                :aria-expanded="jumpOpen"
                :aria-controls="jumpOpen ? jumpId : undefined"
                :disabled="!canJump"
                @click="toggleJump"
              >
                {{ highlightIndex + 1 }} / {{ highlightCount }}
                <ArrowDown
                  v-if="canJump"
                  aria-hidden="true"
                />
              </button>
              <form
                v-if="jumpOpen"
                :id="jumpId"
                class="jump-panel"
                role="dialog"
                :aria-labelledby="`${jumpId}-label`"
                @submit.prevent="submitJump"
              >
                <label
                  :id="`${jumpId}-label`"
                  :for="`${jumpId}-input`"
                >{{ t('search.jumpToMatch') }}</label>
                <div class="jump-fields">
                  <input
                    :id="`${jumpId}-input`"
                    ref="jumpInput"
                    v-model="jumpValue"
                    type="text"
                    inputmode="numeric"
                    autocomplete="off"
                    :aria-describedby="`${jumpId}-help`"
                    :aria-invalid="jumpInvalid || undefined"
                    @input="jumpInvalid = false"
                    @keydown.enter="handleJumpEnter"
                  >
                  <button
                    type="submit"
                    class="plain-button jump-submit"
                  >
                    {{ t('search.jump') }}
                  </button>
                </div>
                <p
                  :id="`${jumpId}-help`"
                  class="jump-help"
                  :role="jumpInvalid ? 'alert' : undefined"
                >
                  {{ t(jumpInvalid ? 'search.jumpInvalid' : 'search.jumpRange', { count: highlightCount }) }}
                </p>
              </form>
            </div>
            <icon-tooltip :content="t('search.caseSensitive')">
              <button
                type="button"
                class="plain-button is-case-sensitive"
                :class="{ active: isCaseSensitive }"
                :aria-label="t('search.caseSensitive')"
                :aria-pressed="isCaseSensitive"
                @click="toggleCtrl('isCaseSensitive')"
              >
                <FindCaseIcon aria-hidden="true" />
              </button>
            </icon-tooltip>
            <icon-tooltip :content="t('search.wholeWord')">
              <button
                type="button"
                class="plain-button is-whole-word"
                :class="{ active: isWholeWord }"
                :aria-label="t('search.wholeWord')"
                :aria-pressed="isWholeWord"
                @click="toggleCtrl('isWholeWord')"
              >
                <FindWordIcon aria-hidden="true" />
              </button>
            </icon-tooltip>
            <icon-tooltip :content="t('search.useRegex')">
              <button
                type="button"
                class="plain-button is-regex"
                :class="{ active: isRegexp }"
                :aria-label="t('search.useRegex')"
                :aria-pressed="isRegexp"
                @click="toggleCtrl('isRegexp')"
              >
                <FindRegexIcon aria-hidden="true" />
              </button>
            </icon-tooltip>
          </div>
          <div
            v-if="searchErrorMsg"
            class="error-msg"
          >
            {{ searchErrorMsg }}
          </div>
        </div>
        <div class="button-group">
          <icon-tooltip :content="t('menu.edit.findPrevious')">
            <button
              type="button"
              class="button right"
              :aria-label="t('menu.edit.findPrevious')"
              :disabled="!canNavigate"
              @click="find('previous')"
            >
              <el-icon :size="14">
                <ArrowUp />
              </el-icon>
            </button>
          </icon-tooltip>
          <icon-tooltip :content="t('menu.edit.findNext')">
            <button
              type="button"
              class="button"
              :aria-label="t('menu.edit.findNext')"
              :disabled="!canNavigate"
              @click="find('next')"
            >
              <el-icon :size="14">
                <ArrowDown />
              </el-icon>
            </button>
          </icon-tooltip>
        </div>
      </section>
      <section
        v-if="type === 'replace'"
        class="replace"
      >
        <div class="input-wrapper replace-input input-focus-border">
          <input
            ref="replacement"
            v-model="replaceValue"
            type="text"
            :placeholder="t('search.replacementPlaceholder')"
            @keydown="handleReplaceKey"
          >
        </div>
        <div class="button-group">
          <icon-tooltip :content="t('search.replaceAll')">
            <button
              type="button"
              class="button right"
              :aria-label="t('search.replaceAll')"
              :disabled="!canNavigate"
              @click="replace(false)"
            >
              <el-icon :size="14">
                <RefreshRight />
              </el-icon>
            </button>
          </icon-tooltip>
          <icon-tooltip :content="t('search.replaceSingle')">
            <button
              type="button"
              class="button"
              :aria-label="t('search.replaceSingle')"
              :disabled="!canNavigate"
              @click="replace(true)"
            >
              <el-icon :size="14">
                <Switch />
              </el-icon>
            </button>
          </icon-tooltip>
        </div>
      </section>
      <span
        class="jump-announcement"
        role="status"
      >{{ jumpAnnouncement }}</span>
    </div>
    <icon-tooltip :content="`${t('dialog.close')} (Escape)`">
      <button
        type="button"
        class="plain-button close-search"
        :aria-label="`${t('dialog.close')} (Escape)`"
        aria-keyshortcuts="Escape"
        @click="hideSearch"
      >
        <el-icon :size="14">
          <Close />
        </el-icon>
      </button>
    </icon-tooltip>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, computed, onMounted, onBeforeUnmount, nextTick, useId } from 'vue'
import bus from '../../bus'
import FindCaseIcon from '@/assets/icons/searchIcons/iconCase.svg'
import FindWordIcon from '@/assets/icons/searchIcons/iconWord.svg'
import FindRegexIcon from '@/assets/icons/searchIcons/iconRegex.svg'
import { useEditorStore } from '@/store/editor'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import debounce from 'lodash/debounce'
import escapeRegExp from 'lodash/escapeRegExp'
import { ArrowDown, ArrowUp, Close, RefreshRight, Switch } from '@element-plus/icons-vue'
import IconTooltip from '@/components/iconTooltip/index.vue'

const { t } = useI18n()
const { readSelection } = defineProps<{ readSelection: () => string }>()

const editorStore = useEditorStore()

const showSearch = ref(false)
const isCaseSensitive = ref(false)
const isWholeWord = ref(false)
const isRegexp = ref(false)
const type = ref<'search' | 'replace'>('search')
const searchValue = ref('')
const replaceValue = ref('')
const searchErrorMsg = ref('')
const search = ref<HTMLInputElement | null>(null)
const replacement = ref<HTMLInputElement | null>(null)
const jumpId = useId()
const jumpOpen = ref(false)
const jumpValue = ref('')
const jumpInvalid = ref(false)
const jumpControls = ref<HTMLElement | null>(null)
const jumpButton = ref<HTMLButtonElement | null>(null)
const jumpInput = ref<HTMLInputElement | null>(null)
const jumpAnnouncement = ref('')
let prefilling = false

const { currentFile } = storeToRefs(editorStore)
watch(
  () => currentFile.value?.readOnly,
  (value) => {
    if (value) hideSearch()
  }
)
const searchMatches = computed(() => currentFile.value?.searchMatches)
const readSingleLineSelection = () => {
  const selected = readSelection()
  return selected.includes('\n') ? '' : selected
}

watch(searchValue, () => {
  if (!showSearch.value || prefilling) return
  closeJump()
  debouncedSearchFn()
}, { flush: 'sync' })

const prefillFromSelection = (selected: string) => {
  if (!selected || document.activeElement?.closest('.search-bar')) return
  prefilling = true
  searchValue.value = isRegexp.value ? escapeRegExp(selected) : selected
  prefilling = false
}

const refreshSearch = () => {
  closeJump()
  debouncedSearchFn.cancel()
  nextTick(() => {
    if (!currentFile.value) return
    bus.emit('search-visibility', showSearch.value)
    searchFn(false)
  })
}

const highlightIndex = computed(() => {
  return searchMatches.value ? searchMatches.value.index : -1
})

const highlightCount = computed(() => {
  return searchMatches.value ? searchMatches.value.matches.length : 0
})
const canNavigate = computed(() => !searchErrorMsg.value && highlightCount.value > 0)
const canJump = computed(() => canNavigate.value && searchValue.value === searchMatches.value?.value)

watch(canJump, available => {
  if (!available) closeJump()
})

onMounted(() => {
  bus.on('find', listenFind)
  bus.on('replace', listenReplace)
  bus.on('findNext', listenFindNext)
  bus.on('findPrev', listenFindPrev)
  bus.on('file-changed', refreshSearch)
  document.addEventListener('keyup', docKeyup)
  document.addEventListener('pointerdown', dismissJumpOnOutsidePointer)
  bus.on('search-blur', blurSearch)
})

onBeforeUnmount(() => {
  bus.off('find', listenFind)
  bus.off('replace', listenReplace)
  bus.off('findNext', listenFindNext)
  bus.off('findPrev', listenFindPrev)
  bus.off('file-changed', refreshSearch)
  debouncedSearchFn.cancel()
  document.removeEventListener('keyup', docKeyup)
  document.removeEventListener('pointerdown', dismissJumpOnOutsidePointer)
  bus.off('search-blur', blurSearch)
})

const toggleCtrl = (ctrl: 'isCaseSensitive' | 'isWholeWord' | 'isRegexp') => {
  debouncedSearchFn.cancel()
  switch (ctrl) {
    case 'isCaseSensitive':
      isCaseSensitive.value = !isCaseSensitive.value
      break
    case 'isWholeWord':
      isWholeWord.value = !isWholeWord.value
      break
    case 'isRegexp':
      isRegexp.value = !isRegexp.value
      break
  }
  searchFn()
}

const openSearch = (mode: 'search' | 'replace') => {
  type.value = mode
  showSearch.value = true
  bus.emit('search-visibility', true)
  searchFn(false)
}

const listenFind = () => {
  if (currentFile.value?.readOnly) return
  debouncedSearchFn.flush()
  debouncedSearchFn.cancel()
  prefillFromSelection(readSingleLineSelection())
  openSearch(showSearch.value ? type.value : 'search')
  nextTick(() => {
    search.value?.focus()
    // Select the existing term so re-opening Find types over it instead of
    // appending to the previous query (#3458).
    search.value?.select()
  })
}

const listenReplace = () => {
  if (currentFile.value?.readOnly) return
  debouncedSearchFn.flush()
  debouncedSearchFn.cancel()
  const selected = readSingleLineSelection()
  const focusReplacement = document.activeElement === search.value || !!selected
  prefillFromSelection(selected)
  openSearch('replace')
  nextTick(() => {
    const input = focusReplacement ? replacement.value : search.value
    input?.focus()
    input?.select()
  })
}

const navigate = (action: 'previous' | 'next') => {
  if (currentFile.value?.readOnly) return
  if (!showSearch.value) {
    openSearch('search')
  }
  if (!searchValue.value) {
    nextTick(() => search.value?.focus())
    return
  }
  find(action)
}

const listenFindNext = () => navigate('next')
const listenFindPrev = () => navigate('previous')

const docKeyup = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && !event.isComposing && showSearch.value) {
    if (jumpOpen.value) closeJump(true)
    else hideSearch()
  }
}

const blurSearch = () => hideSearch()

const hideSearch = () => {
  if (!showSearch.value) return
  debouncedSearchFn.flush()
  debouncedSearchFn.cancel()
  searchFn(false)
  showSearch.value = false
  bus.emit('search-visibility', false)
}

const toggleSearchType = () => {
  if (currentFile.value?.readOnly) return
  debouncedSearchFn.flush()
  type.value = type.value === 'search' ? 'replace' : 'search'
}

const find = (action: 'previous' | 'next') => {
  closeJump()
  debouncedSearchFn.flush()
  if (!searchValue.value || searchErrorMsg.value) return
  bus.emit('find-action', action)
}

const closeJump = (restoreFocus = false) => {
  if (!jumpOpen.value) return
  jumpOpen.value = false
  if (restoreFocus) jumpButton.value?.focus({ preventScroll: true })
}

const toggleJump = async() => {
  if (jumpOpen.value) {
    closeJump(true)
    return
  }
  if (!canJump.value) return
  jumpValue.value = String(Math.max(1, highlightIndex.value + 1))
  jumpInvalid.value = false
  jumpAnnouncement.value = ''
  jumpOpen.value = true
  await nextTick()
  jumpInput.value?.focus({ preventScroll: true })
  jumpInput.value?.select()
}

const dismissJumpOnOutsidePointer = (event: PointerEvent) => {
  if (jumpOpen.value && event.target instanceof Node && !jumpControls.value?.contains(event.target)) {
    closeJump()
  }
}

const handleJumpFocusOut = (event: FocusEvent) => {
  if (event.relatedTarget instanceof Node && !jumpControls.value?.contains(event.relatedTarget)) {
    closeJump()
  }
}

const handleJumpEnter = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) event.preventDefault()
}

const submitJump = () => {
  if (!canJump.value) return
  const value = jumpValue.value.trim().normalize('NFKC')
  const ordinal = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > highlightCount.value) {
    jumpInvalid.value = true
    jumpInput.value?.focus({ preventScroll: true })
    return
  }
  closeJump(true)
  bus.emit('find-jump', ordinal - 1)
  if (highlightIndex.value === ordinal - 1) {
    jumpAnnouncement.value = t('search.jumpCompleted', { target: ordinal })
  }
}

const focusEditorFromInput = (event: KeyboardEvent) => {
  if (event.key === 'ArrowDown' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    bus.emit('search-focus-editor')
  }
}

const handleSearchKey = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey) {
    event.preventDefault()
    replace(false)
  } else if (event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && type.value === 'replace') {
    event.preventDefault()
    replacement.value?.focus()
  } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault()
    find(event.shiftKey ? 'previous' : 'next')
  } else {
    focusEditorFromInput(event)
  }
}

const handleReplaceKey = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey) {
    event.preventDefault()
    replace(false)
  } else if (event.key === 'Tab' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault()
    search.value?.focus()
  } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey) {
    event.preventDefault()
    replace(!event.metaKey)
  } else {
    focusEditorFromInput(event)
  }
}

const getSearchOptions = () => ({
  isCaseSensitive: isCaseSensitive.value,
  isWholeWord: isWholeWord.value,
  isRegexp: isRegexp.value
})

const searchFn = (selectHighlight = true) => {
  closeJump()
  jumpAnnouncement.value = ''
  searchErrorMsg.value = ''
  if (isRegexp.value) {
    try {
      const pattern = new RegExp(searchValue.value)
      if (searchValue.value && pattern.test('')) {
        searchErrorMsg.value = t('search.regexMatchEmpty', { pattern: searchValue.value })
      }
    } catch {
      searchErrorMsg.value = t('search.invalidRegex', { pattern: searchValue.value })
    }
  }
  if (searchErrorMsg.value) {
    bus.emit('searchValue', { value: '', opt: { selectHighlight: false } })
    return
  }

  bus.emit('searchValue', {
    value: searchValue.value,
    opt: {
      selectHighlight,
      ...getSearchOptions()
    }
  })
}

const debouncedSearchFn = debounce(() => searchFn(), 150)

const replace = (isSingle = true) => {
  debouncedSearchFn.flush()
  if (!canNavigate.value) return
  bus.emit('replaceValue', {
    value: replaceValue.value,
    opt: {
      isSingle,
      ...getSearchOptions()
    }
  })
}
</script>

<style scoped>
.search-bar {
  position: absolute;
  width: 432px;
  padding: 0;
  top: 0;
  right: 20px;
  border-radius: 3px;
  z-index: 999;
  box-shadow: var(--floatShadow);
  background: var(--floatBgColor);
  display: flex;
  flex-direction: row;
}
.search-bar button:disabled {
  opacity: 0.4;
  cursor: default;
}

.search-bar .left-arrow {
  width: 20px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.search-bar .left-arrow:hover {
  background: var(--floatHoverColor);
}
.search-bar .left-arrow svg {
  height: 12px;
  width: 12px;
}
.search-bar .left-arrow .arrow-right {
  transform: rotate(-90deg);
}

.search-bar .right-controls {
  flex: 1;
}
.search-bar .close-search {
  flex: 0 0 24px;
  height: 28px;
  margin: 4px 4px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 3px;
  color: var(--sideBarIconColor);
}
.search-bar .close-search:hover {
  background: var(--floatHoverColor);
}
.search,
.replace {
  height: 28px;
  display: flex;
  padding: 4px 10px 0 4px;
  margin-bottom: 5px;
}

.search-bar .button {
  outline: none;
  cursor: pointer;
  box-sizing: border-box;
  height: 28px;
  width: 28px;
  text-align: center;
  padding: 5px;
  display: inline-block;
  font-weight: 500;
  color: var(--sideBarIconColor);
  &.left {
    margin-right: 10px;
  }
  &.right {
    margin-left: 10px;
  }
}
.button.active {
  color: var(--themeColor);
}
.search-bar .button > svg {
  width: 16px;
  height: 16px;
}
.search-bar .button:active {
  opacity: 0.5;
}
.input-wrapper {
  display: flex;
  flex: 1;
  position: relative;
  border: 1px solid var(--inputBgColor);
  background: var(--inputBgColor);
  border-radius: 3px;
  overflow: visible;
}
.input-wrapper.error {
  border: 1px solid var(--notificationErrorBg);
  border-bottom-right-radius: 0;
  border-bottom-left-radius: 0;
}
/* The toggles are 24px targets (WCAG 2.5.8) laid edge to edge, which keeps
   the icons where the 20px boxes with 2px margins put them. */
.input-wrapper .controls {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  padding-inline-end: 10px;
  color: var(--sideBarTitleColor);
  font-size: 12px;
  & > button {
    width: 24px;
    height: 24px;
    &:hover {
      color: var(--sideBarIconColor);
    }
    & > svg {
      fill: var(--sideBarIconColor);
      &:hover {
        fill: var(--highlightThemeColor);
      }
    }
    &.active svg {
      fill: var(--highlightThemeColor);
    }
  }
}

.input-wrapper .error-msg {
  position: absolute;
  top: 27px;
  width: calc(100% + 2px);
  height: 28px;
  left: -1px;
  padding: 0 8px;
  box-sizing: border-box;
  border-bottom-left-radius: 3px;
  border-bottom-right-radius: 3px;
  background: var(--notificationErrorBg);
  line-height: 28px;
  color: #ffffff;
  font-size: 14px;
  z-index: 1;
}

.input-wrapper > input {
  flex: 1;
  min-width: 0;
  padding: 0 8px;
  height: 26px;
  outline: none;
  border: none;
  box-sizing: border-box;
  font-size: 14px;
  color: var(--editorColor);
  padding: 0 8px;
  background: transparent;
}
.match-counter {
  min-height: 24px;
  gap: 4px;
  padding-inline: 5px;
  border-radius: 3px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.match-counter:hover:enabled,
.match-counter[aria-expanded='true'] {
  background: var(--floatHoverColor);
}
.match-counter svg {
  width: 10px;
  height: 10px;
}
.jump-panel {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 2;
  box-sizing: border-box;
  width: min(240px, 100%);
  padding: 10px;
  border-radius: 4px;
  background: var(--floatBgColor);
  box-shadow: var(--floatShadow);
  color: var(--editorColor);
}
.jump-panel label {
  display: block;
  margin-bottom: 6px;
  font-weight: 600;
}
.jump-fields {
  display: flex;
  gap: 6px;
}
.jump-fields input {
  flex: 1;
  min-width: 0;
  min-height: 26px;
  padding-inline: 6px;
  border: 1px solid var(--sideBarTitleColor);
  border-radius: 3px;
  background: var(--inputBgColor);
  color: inherit;
  font: inherit;
}
.jump-fields input:focus-visible {
  outline: 2px solid var(--sideBarTitleColor);
  outline-offset: -2px;
}
.jump-fields input[aria-invalid='true'] {
  border-color: var(--notificationErrorBg);
}
.jump-submit {
  padding-inline: 8px;
  border-radius: 3px;
  background: var(--buttonPrimaryBgColor);
  color: var(--buttonPrimaryFontColor);
}
.jump-submit:hover {
  background: var(--buttonPrimaryBgColorHover);
  color: var(--buttonPrimaryFontColorHover);
}
.jump-submit:focus-visible {
  outline-color: currentColor;
}
.jump-help {
  margin: 6px 0 0;
  line-height: 1.4;
}
.jump-help[role='alert'] {
  border-inline-start: 2px solid var(--notificationErrorBg);
  padding-inline-start: 5px;
}
.jump-announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
