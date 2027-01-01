<template>
  <div
    v-show="showSearch"
    class="search-bar"
  >
    <button
      type="button"
      class="plain-button search-icon-button left-arrow"
      :aria-label="t('menu.edit.replace')"
      :aria-expanded="type === 'replace'"
      @click="toggleSearchType"
    >
      <ArrowDown
        :class="{ 'arrow-right': type === 'search' }"
        aria-hidden="true"
      />
    </button>
    <div class="right-controls">
      <section class="search">
        <div
          class="input-wrapper input-focus-border"
          :class="{ error: !!displayError }"
        >
          <textarea
            ref="search"
            v-model="searchValue"
            class="find-query"
            rows="1"
            spellcheck="false"
            :aria-label="t('search.searchPlaceholder')"
            :placeholder="t('search.searchPlaceholder')"
            @keydown="handleSearchKey"
          />
          <div class="controls">
            <icon-tooltip :content="t('search.caseSensitive')">
              <button
                type="button"
                class="plain-button is-case-sensitive"
                :aria-label="t('search.caseSensitive')"
                :aria-pressed="isCaseSensitive"
                @click="toggleCtrl('isCaseSensitive')"
              >
                <span aria-hidden="true">Aa</span>
              </button>
            </icon-tooltip>
            <icon-tooltip :content="t('search.wholeWord')">
              <button
                type="button"
                class="plain-button is-whole-word"
                :aria-label="t('search.wholeWord')"
                :aria-pressed="isWholeWord"
                @click="toggleCtrl('isWholeWord')"
              >
                <span aria-hidden="true">ab</span>
              </button>
            </icon-tooltip>
            <icon-tooltip :content="regexLabel">
              <button
                type="button"
                class="plain-button is-regex"
                :aria-label="regexLabel"
                :aria-pressed="isRegexp"
                @click="toggleCtrl('isRegexp')"
              >
                <FindRegexIcon aria-hidden="true" />
              </button>
            </icon-tooltip>
          </div>
        </div>
        <div class="search-navigation">
          <div
            ref="jumpControls"
            class="search-result"
            @focusout="handleJumpFocusOut"
          >
            <button
              ref="jumpButton"
              type="button"
              class="plain-button match-counter"
              :aria-label="t('search.jumpCurrent', { current: currentMatch + ' / ' + matchTotal })"
              aria-haspopup="dialog"
              :aria-expanded="jumpOpen"
              :aria-controls="jumpOpen ? `${jumpId}-panel` : undefined"
              :disabled="!canJump"
              @click="toggleJump"
            >
              <span>
                <span class="match-current">{{ currentMatch }}</span>
                <span class="match-total">{{ ' / ' + matchTotal }}</span>
              </span>
              <ArrowDown aria-hidden="true" />
            </button>
            <form
              v-if="jumpOpen"
              :id="`${jumpId}-panel`"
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
                  maxlength="24"
                  :aria-describedby="`${jumpId}-help`"
                  :aria-invalid="jumpInvalid || undefined"
                  @input="jumpInvalid = false"
                  @keydown="handleJumpKey"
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
                :class="{ 'error-msg': jumpInvalid }"
                :role="jumpInvalid ? 'alert' : undefined"
              >
                {{ jumpHelp }}
              </p>
            </form>
          </div>
          <div class="match-arrows">
            <icon-tooltip :content="t('menu.edit.findPrevious')">
              <button
                type="button"
                class="plain-button search-icon-button"
                :aria-label="t('menu.edit.findPrevious')"
                :disabled="!canNavigate"
                @click="find('previous')"
              >
                <ArrowUp aria-hidden="true" />
              </button>
            </icon-tooltip>
            <icon-tooltip :content="t('menu.edit.findNext')">
              <button
                type="button"
                class="plain-button search-icon-button"
                :aria-label="t('menu.edit.findNext')"
                :disabled="!canNavigate"
                @click="find('next')"
              >
                <ArrowDown aria-hidden="true" />
              </button>
            </icon-tooltip>
          </div>
          <icon-tooltip :content="`${t('dialog.close')} (Escape)`">
            <button
              type="button"
              class="plain-button search-icon-button close-search"
              :aria-label="`${t('dialog.close')} (Escape)`"
              aria-keyshortcuts="Escape"
              @click="hideSearch"
            >
              <Close aria-hidden="true" />
            </button>
          </icon-tooltip>
        </div>
      </section>
      <div
        v-if="searchStatus"
        class="search-status"
      >
        <span
          v-if="!searchStatusError && (isScanning || jumpInProgress)"
          class="search-activity"
          aria-hidden="true"
        />
        <span
          :class="{ 'error-msg': searchStatusError }"
          :role="searchStatusError ? 'alert' : undefined"
        >
          {{ searchStatus }}
        </span>
        <button
          v-if="jumpInProgress"
          type="button"
          class="plain-button jump-cancel"
          @click="cancelJump"
        >
          {{ t('search.jumpCancel') }}
        </button>
      </div>
      <span
        class="search-announcement"
        role="status"
      >{{ searchAnnouncement }}</span>
      <section
        v-if="type === 'replace'"
        class="replace"
      >
        <div class="input-wrapper replace-input input-focus-border">
          <textarea
            ref="replacement"
            v-model="replaceValue"
            class="find-replacement"
            rows="1"
            spellcheck="false"
            :aria-label="t('search.replacementPlaceholder')"
            :placeholder="t('search.replacementPlaceholder')"
            @keydown="handleReplaceKey"
          />
        </div>
        <div class="button-group">
          <icon-tooltip
            :content="t('search.replaceAll')"
            :disabled="!!replacementProgress"
          >
            <button
              type="button"
              class="button right"
              :aria-label="t('search.replaceAll')"
              :disabled="!!replacementProgress || !canReplaceAll"
              @click="replace(false)"
            >
              <el-icon :size="14">
                <RefreshRight />
              </el-icon>
            </button>
          </icon-tooltip>
          <icon-tooltip
            :content="t('search.replaceSingle')"
            :disabled="!!replacementProgress"
          >
            <button
              type="button"
              class="button"
              :aria-label="t('search.replaceSingle')"
              :disabled="!!replacementProgress || !canReplaceSingle"
              @click="replace(true)"
            >
              <el-icon :size="14">
                <Switch />
              </el-icon>
            </button>
          </icon-tooltip>
        </div>
      </section>
      <div
        v-if="replacementProgress"
        class="replacement-progress"
      >
        <span role="status">
          {{ replacementProgress.phase === 'scan' ? t('largeFile.replacementScan', { percent: replacementProgress.percent }) : t('largeFile.replacementApply') }}
        </span>
        <progress
          :value="replacementProgress.phase === 'scan' ? replacementProgress.percent : undefined"
          :aria-label="t('search.replaceAll')"
          max="100"
        />
        <button
          type="button"
          class="plain-button replacement-cancel"
          :disabled="replacementProgress.phase === 'commit'"
          @click="emit('cancelReplacement')"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, computed, onMounted, onBeforeUnmount, nextTick, useId } from 'vue'
import bus from '../../bus'
import FindRegexIcon from '@/assets/icons/searchIcons/iconRegex.svg'
import { useEditorStore } from '@/store/editor'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import debounce from 'lodash/debounce'
import escapeRegExp from 'lodash/escapeRegExp'
import { ArrowDown, ArrowUp, Close, RefreshRight, Switch } from '@element-plus/icons-vue'
import IconTooltip from '@/components/iconTooltip/index.vue'
import type { BufferedReplacementProgress } from '@/components/editorWithTabs/largeFileViewport'
import type { DocumentSearchStatus } from '@/services/documentSearch'
import type { SourceSearch } from '@/components/editorWithTabs/sourceSearch'
import type { IReplaceOption, ISearchOption } from '@muyajs/core'
const props = defineProps<{
  readSelection: () => string
  replacementProgress?: BufferedReplacementProgress
  fullDocument: boolean
  viewportSelection?: () => string
  documentSearch?: DocumentSearchStatus
  sourceSearch?: SourceSearch
}>()
const emit = defineEmits<{ cancelReplacement: []; jumpToMatch: [index: number]; cancelJump: [] }>()

const { t, locale } = useI18n()

const editorStore = useEditorStore()

const showSearch = ref(false)
const isCaseSensitive = ref(false)
const isWholeWord = ref(false)
const isRegexp = ref(false)
const type = ref<'search' | 'replace'>('search')
const searchValue = ref('')
const replaceValue = ref('')
const searchErrorMsg = ref('')
const search = ref<HTMLTextAreaElement | null>(null)
const replacement = ref<HTMLTextAreaElement | null>(null)
const searchedValue = ref('')
const jumpId = useId()
const jumpOpen = ref(false)
const jumpValue = ref('')
const jumpInvalid = ref(false)
const jumpControls = ref<HTMLElement | null>(null)
const jumpButton = ref<HTMLButtonElement | null>(null)
const jumpInput = ref<HTMLInputElement | null>(null)
const searchAnnouncement = ref('')
let prefilling = false

const { currentFile } = storeToRefs(editorStore)
watch(
  () => currentFile.value?.readOnly,
  (value) => {
    if (value) hideSearch()
  }
)
const searchMatches = computed(() => currentFile.value?.searchMatches)
const selectionForFind = () => {
  if (document.activeElement?.closest('.search-bar')) return ''
  const selected = props.fullDocument
    ? props.viewportSelection?.()
    : props.sourceSearch?.getSelection() ?? props.readSelection()
  if (!selected || selected.length > 4096) return ''
  return selected.replace(/\r\n?/g, '\n')
}

const editorActions = {
  setVisible: (visible: boolean) => bus.emit('search-visibility', visible),
  search: (value: string, opt: ISearchOption) => bus.emit('searchValue', { value, opt }),
  find: (action: 'previous' | 'next') => bus.emit('find-action', action),
  selectMatch: (index: number) => emit('jumpToMatch', index),
  replace: (value: string, opt: IReplaceOption) => bus.emit('replaceValue', { value, query: searchValue.value, opt }),
  focus: () => bus.emit('search-focus-editor')
}
const actions = computed(() => props.sourceSearch ?? editorActions)

watch(searchValue, () => {
  if (!showSearch.value || prefilling) return
  closeJump()
  if (props.fullDocument) emit('cancelJump')
  debouncedSearchFn()
}, { flush: 'sync' })
watch([() => props.fullDocument, () => props.sourceSearch], ([fullDocument], [, previousSource]) => {
  if (fullDocument) previousSource?.clear()
  refreshSearch()
})

const prefillFromSelection = (selected: string) => {
  if (!selected) return
  prefilling = true
  searchValue.value = isRegexp.value ? escapeRegExp(selected) : selected
  prefilling = false
}

let refreshGeneration = 0
const refreshSearch = () => {
  const generation = ++refreshGeneration
  closeJump()
  debouncedSearchFn.cancel()
  // Closed search bar does not highlight on tab switches; reopening triggers a fresh search.
  if (!showSearch.value) return
  const id = currentFile.value?.id
  nextTick(() => {
    if (!id || generation !== refreshGeneration || currentFile.value?.id !== id || !showSearch.value) return
    actions.value.setVisible(true)
    searchFn(false)
  })
}

defineExpose({ isOpen: showSearch, refreshSearch })

const status = computed(() => {
  if (props.fullDocument) return props.documentSearch
  if (props.sourceSearch) return props.sourceSearch.status.value
  const matches = searchMatches.value
  return matches && { index: matches.index, count: matches.matches.length }
})
const highlightIndex = computed(() => status.value?.index ?? -1)
const highlightCount = computed(() => status.value?.count ?? 0)
const isScanning = computed(() => props.fullDocument && !!props.documentSearch?.scanning)
const regexLabel = computed(() => t(props.fullDocument ? 'largeFile.searchRegexScope' : 'search.useRegex'))
const displayError = computed(() => searchErrorMsg.value || (props.fullDocument && props.documentSearch?.error
  ? t(props.documentSearch.error === 'lineTooLong' ? 'largeFile.searchLongLine' : 'largeFile.searchFailed') : ''))
const canNavigate = computed(() => !displayError.value && (highlightCount.value > 0 || isScanning.value))
const canJump = computed(() => !displayError.value && highlightCount.value > 0 && searchValue.value === searchedValue.value)
const canReplaceSingle = computed(() => !displayError.value && (props.fullDocument ? highlightIndex.value >= 0 : highlightCount.value > 0))
const canReplaceAll = computed(() => props.fullDocument ? !!searchValue.value && !searchErrorMsg.value : canNavigate.value)
const numberFormat = computed(() => new Intl.NumberFormat(locale.value))
const formatNumber = (value: number) => numberFormat.value.format(value)
const currentMatch = computed(() => formatNumber(highlightIndex.value + 1))
const matchTotal = computed(() => {
  const total = props.fullDocument && props.documentSearch?.error ? '—' : formatNumber(highlightCount.value)
  return isScanning.value ? total + '…' : total
})
const jumpState = computed(() => props.fullDocument ? props.documentSearch?.jump : undefined)
const jumpInProgress = computed(() => jumpState.value?.phase === 'waiting' || jumpState.value?.phase === 'locating')
const jumpHelp = computed(() => {
  const count = formatNumber(highlightCount.value)
  if (jumpInvalid.value) return t(isScanning.value ? 'search.jumpPositiveInteger' : 'search.jumpInvalid', { count })
  return t(isScanning.value ? 'search.jumpScanningHint' : 'search.jumpRange', { count })
})
const jumpStatus = computed(() => {
  const jump = jumpState.value
  if (!jump) return ''
  const key = jump.phase === 'waiting' ? 'search.jumpWaiting' : jump.phase === 'locating' ? 'search.jumpLocating' : 'search.jumpMissing'
  return t(key, { target: formatNumber(jump.index + 1), count: formatNumber(highlightCount.value) })
})
const searchStatus = computed(() => displayError.value || jumpStatus.value || (isScanning.value
  ? t('search.scanCount', { count: formatNumber(highlightCount.value) })
  : ''))
const searchStatusError = computed(() => !!displayError.value || jumpState.value?.phase === 'outOfRange')

watch(canJump, available => {
  if (!available) closeJump()
})
watch(jumpState, (jump, previous) => {
  if (jumpInProgress.value) searchAnnouncement.value = jumpStatus.value
  else if (!jump && previous?.phase === 'locating' && previous.index === highlightIndex.value) announceJump(previous.index)
  else searchAnnouncement.value = ''
})

onMounted(() => {
  bus.on('find', listenFind)
  bus.on('replace', listenReplace)
  bus.on('findNext', listenFindNext)
  bus.on('findPrev', listenFindPrev)
  bus.on('file-loaded', refreshSearch)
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
  bus.off('file-loaded', refreshSearch)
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
  actions.value.setVisible(true)
  searchFn(false)
}

const listenFind = () => {
  if (currentFile.value?.readOnly) return
  debouncedSearchFn.flush()
  debouncedSearchFn.cancel()
  prefillFromSelection(selectionForFind())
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
  const selected = selectionForFind()
  const focusReplacement = document.activeElement === search.value || document.activeElement === replacement.value || !!selected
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
  closeJump()
  debouncedSearchFn.flush()
  debouncedSearchFn.cancel()
  searchFn(false)
  showSearch.value = false
  actions.value.setVisible(false)
}

const toggleSearchType = () => {
  if (currentFile.value?.readOnly) return
  debouncedSearchFn.flush()
  type.value = type.value === 'search' ? 'replace' : 'search'
}

const find = (action: 'previous' | 'next') => {
  closeJump()
  debouncedSearchFn.flush()
  if (!searchValue.value || displayError.value) return
  actions.value.find(action)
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
  jumpInvalid.value = false
  jumpValue.value = String((jumpState.value?.index ?? Math.max(0, highlightIndex.value)) + 1)
  jumpOpen.value = true
  await nextTick()
  jumpInput.value?.focus({ preventScroll: true })
  jumpInput.value?.select()
}

const dismissJumpOnOutsidePointer = (event: PointerEvent) => {
  if (jumpOpen.value && event.target instanceof Node && !jumpControls.value?.contains(event.target)) closeJump()
}

const handleJumpFocusOut = (event: FocusEvent) => {
  if (event.relatedTarget instanceof Node && !jumpControls.value?.contains(event.relatedTarget)) closeJump()
}

const handleJumpKey = (event: KeyboardEvent) => {
  if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault()
}

const announceJump = (index: number) => {
  searchAnnouncement.value = t('search.jumpCompleted', { target: formatNumber(index + 1) })
}

const submitJump = () => {
  if (!canJump.value) return
  const value = jumpValue.value.trim().normalize('NFKC')
  const ordinal = Number(value.replace(/[,.\p{Zs}]/gu, ''))
  const validFormat = /^\d+$|^\d{1,3}(,\d{3})+$/.test(value) || value === formatNumber(ordinal).normalize('NFKC')
  if (!validFormat || !Number.isSafeInteger(ordinal) || ordinal < 1 || (!isScanning.value && ordinal > highlightCount.value)) {
    jumpInvalid.value = true
    jumpInput.value?.focus({ preventScroll: true })
    return
  }
  closeJump(true)
  actions.value.selectMatch(ordinal - 1)
  if (!props.fullDocument) announceJump(ordinal - 1)
}

const cancelJump = () => {
  emit('cancelJump')
  if (canJump.value) jumpButton.value?.focus({ preventScroll: true })
}

const focusEditorFromInput = (event: KeyboardEvent) => {
  if (event.key === 'ArrowDown' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    actions.value.focus()
  }
}

const isLineBreak = (event: KeyboardEvent) =>
  event.key === 'Enter' && !event.metaKey && !event.shiftKey && event.ctrlKey !== event.altKey

const insertLineBreak = (event: KeyboardEvent) => {
  event.preventDefault()
  // Keep the edit on Chromium's native textarea undo stack.
  document.execCommand('insertText', false, '\n')
}

const handleSearchKey = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return
  if (isLineBreak(event)) {
    insertLineBreak(event)
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey) {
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
  if (isLineBreak(event)) {
    insertLineBreak(event)
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey) {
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
  searchedValue.value = searchValue.value
  searchAnnouncement.value = ''
  searchErrorMsg.value = ''
  if (props.fullDocument && isRegexp.value && searchValue.value.includes('\n')) {
    searchErrorMsg.value = t('largeFile.searchMultilineRegex')
  } else if (isRegexp.value) {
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
    actions.value.search('', { selectHighlight: false })
    return
  }

  actions.value.search(searchValue.value, { selectHighlight, ...getSearchOptions() })
}

const debouncedSearchFn = debounce(() => searchFn(), 150)

const replace = (isSingle = true) => {
  if (props.replacementProgress) return
  debouncedSearchFn.flush()
  if (isSingle ? !canReplaceSingle.value : !canReplaceAll.value) return
  actions.value.replace(replaceValue.value, { isSingle, ...getSearchOptions() })
}
</script>

<style scoped>
.search-bar {
  --search-rule: color-mix(in srgb, var(--sideBarTitleColor) 12%, var(--floatBgColor));

  position: absolute;
  box-sizing: border-box;
  width: min(510px, calc(100% - 24px));
  padding: 0;
  top: 0;
  right: 12px;
  border: 1px solid var(--search-rule);
  border-radius: 8px;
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

.search-icon-button {
  width: 26px;
  height: 28px;
  border-radius: 5px;
  color: var(--sideBarIconColor);
}
.search-icon-button:hover:enabled,
.controls > button:hover,
.match-counter:hover:enabled,
.match-counter[aria-expanded='true'] {
  background: var(--floatHoverColor);
}
.search-icon-button > svg {
  height: 14px;
  width: 14px;
}
.search-bar .left-arrow {
  width: 22px;
  flex: none;
  margin: 6px 0 0 2px;
}
.left-arrow > svg {
  height: 12px;
  width: 12px;
}
.left-arrow .arrow-right {
  transform: rotate(-90deg);
}

.search-bar .right-controls {
  flex: 1;
  min-width: 0;
  container-type: inline-size;
}
.replacement-progress {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 8px;
  margin: 8px 8px 6px 4px;
  color: var(--editorColor);
  font-size: 12px;
}
.replacement-progress progress {
  width: 100%;
  min-width: 28px;
  height: 8px;
  accent-color: var(--themeColor);
}
.replacement-cancel {
  padding: 3px 6px;
  color: var(--editorColor);
}
.replacement-cancel:hover:enabled {
  background: var(--floatHoverColor);
}
.search,
.replace {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 4px 0;
  margin-bottom: 4px;
}
.search {
  flex-wrap: wrap;
  justify-content: flex-end;
}
.search .input-wrapper {
  flex: 1 1 156px;
  padding: 2px;
  align-items: flex-start;
}
.search-navigation {
  display: flex;
  flex: none;
  position: relative;
  align-items: center;
  gap: 5px;
}
.match-arrows {
  display: flex;
  align-items: center;
  gap: 2px;
}
.match-arrows::after {
  content: '';
  height: 20px;
  margin-inline-start: 4px;
  border-inline-start: 1px solid var(--search-rule);
}
.replace .button-group {
  flex: none;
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
  min-width: 0;
  position: relative;
  border: 1px solid var(--search-rule);
  background: color-mix(in srgb, var(--editorBgColor) 60%, var(--inputBgColor));
  border-radius: 6px;
  overflow: visible;
}
.input-wrapper.error {
  border-color: var(--notificationErrorBg);
}
.controls {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}
.controls > button {
  width: 28px;
  height: 24px;
  border-radius: 5px;
  color: var(--sideBarIconColor);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
}
.controls > button > svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
  transform: translateY(2px);
}
.is-whole-word > span {
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
.controls > button[aria-pressed='true'] {
  border: 1px solid color-mix(in srgb, var(--themeColor) 30%, var(--floatBgColor));
  background: color-mix(in srgb, var(--themeColor) 20%, var(--floatBgColor));
  color: color-mix(in srgb, var(--editorColor) 80%, var(--themeColor));
}
.controls > button[aria-pressed='true']:hover {
  background: color-mix(in srgb, var(--themeColor) 27%, var(--floatBgColor));
}
.jump-submit {
  background: var(--buttonPrimaryBgColor);
  color: var(--buttonPrimaryFontColor);
}
.jump-submit:hover {
  background: var(--buttonPrimaryBgColorHover);
  color: var(--buttonPrimaryFontColorHover);
}
.jump-submit:focus-visible {
  outline-color: var(--buttonPrimaryFontColor);
}
.input-wrapper textarea {
  flex: 1;
  min-width: 0;
  padding: 3px 9px;
  field-sizing: content;
  resize: none;
  min-height: 26px;
  max-height: 86px;
  font-family: inherit;
  line-height: 20px;
  overflow-y: auto;
  outline: none;
  border: none;
  box-sizing: border-box;
  font-size: 14px;
  color: var(--editorColor);
  background: transparent;
}
.search-result {
  display: flex;
  flex: none;
  align-items: center;
}
.match-counter {
  min-height: 28px;
  padding-inline: 6px;
  gap: 5px;
  border-radius: 5px;
  color: var(--sideBarIconColor);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.match-current {
  color: var(--sideBarTitleColor);
  font-weight: 600;
}
.match-counter svg {
  width: 10px;
  height: 10px;
}
.search-bar .match-counter:disabled {
  opacity: 1;
}
.match-counter:disabled .match-current {
  color: inherit;
}
.match-counter:disabled svg {
  opacity: 0.4;
}
.jump-panel {
  position: absolute;
  top: calc(100% + 8px);
  inset-inline-end: 0;
  z-index: 2;
  box-sizing: border-box;
  width: min(250px, calc(100cqw - 12px));
  padding: 10px;
  border: 1px solid color-mix(in srgb, var(--sideBarTitleColor) 20%, var(--floatBgColor));
  border-radius: 6px;
  background: var(--floatBgColor);
  box-shadow: var(--floatShadow);
  color: var(--editorColor);
  font-size: 12px;
  white-space: normal;
}
.jump-panel label {
  display: block;
  margin-bottom: 6px;
  font-weight: 600;
  font-size: 13px;
}
.jump-fields {
  display: flex;
  gap: 6px;
}
.jump-fields input {
  flex: 1;
  width: 0;
  min-height: 28px;
  padding: 0 6px;
  border: 1px solid color-mix(in srgb, var(--sideBarTitleColor) 20%, var(--inputBgColor));
  border-radius: 4px;
  background: var(--inputBgColor);
  color: var(--editorColor);
  font: inherit;
}
.jump-fields input:focus-visible {
  outline: 1px solid var(--sideBarTitleColor);
}
.jump-fields input[aria-invalid='true'] {
  border-color: var(--notificationErrorBg);
}
.jump-submit {
  padding-inline: 10px;
  border-radius: 4px;
  font-weight: 600;
}
.jump-help {
  margin: 6px 0 0;
  line-height: 1.4;
  color: var(--sideBarTitleColor);
}
.search-status {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 0;
  margin: 3px 4px;
  border-top: 1px solid color-mix(in srgb, var(--sideBarTitleColor) 15%, var(--floatBgColor));
  color: var(--sideBarTitleColor);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.error-msg {
  border-inline-start: 2px solid var(--notificationErrorBg);
  padding-inline-start: 5px;
}
.jump-cancel {
  min-height: 24px;
  padding-inline: 3px;
  align-self: flex-start;
  color: var(--editorColor);
  text-decoration: underline;
}
.search-activity {
  flex: 0 0 11px;
  height: 11px;
  border: 1px solid currentColor;
  border-inline-end-color: transparent;
  border-radius: 50%;
}
@media (prefers-reduced-motion: no-preference) {
  .search-activity {
    animation: search-spin 1s linear infinite;
  }
}
@keyframes search-spin {
  to { transform: rotate(1turn); }
}
.search-announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
