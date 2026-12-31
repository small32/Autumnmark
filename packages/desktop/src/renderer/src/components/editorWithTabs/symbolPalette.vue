<template>
  <section class="symbol-palette" :aria-label="label('symbols')">
    <input
      ref="search"
      v-model="query"
      :placeholder="t('search.searchPlaceholder') + ' · ' + label('symbols')"
      :aria-label="label('symbols')"
      autocomplete="off"
      spellcheck="false"
      @keydown="navigate"
    >
    <nav v-if="!query.trim()">
      <button
        v-for="(_, key) in shortcuts"
        :key="key"
        type="button"
        :aria-pressed="category === key"
        @mousedown.prevent
        @click="category = category === key ? undefined : key"
      >
        {{ label(key) }}
      </button>
    </nav>
    <div ref="list" class="results" @scroll="loadMore">
      <template v-if="!browsing">
        <section v-for="(characters, key) in groups" :key="key">
          <header>{{ label(key) }}</header>
          <div class="characters">
            <button
              v-for="value in characters"
              :key="value"
              type="button"
              @mousedown.prevent
              @click="choose(value)"
            >
              {{ value }}
            </button>
          </div>
        </section>
      </template>
      <div v-else class="characters">
        <button
          v-for="(item, i) in matches.slice(0, limit)"
          :key="item.category + item.emoji"
          type="button"
          :title="item.title"
          :aria-label="item.title"
          :class="{ active: i === active }"
          @mousedown.prevent
          @click="choose(item.emoji)"
        >
          {{ item.emoji }}
        </button>
      </div>
    </div>
    <footer v-if="browsing" role="status">
      {{ matches[active]?.title ?? t('commandPalette.noResults') }}
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { t } from '@/i18n'
import { searchEmoji } from './emojiSearch'
import { shortcuts, type Category } from './symbols'

const emit = defineEmits<{ choose: [value: string] }>()
const label = (key: string) => t('preferences.editor.layout.formatToolbar.' + key)
const search = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const query = ref('')
const category = ref<Category>()
const active = ref(0)
const limit = ref(80)
const browsing = computed(() => !!query.value.trim() || !!category.value)
const matches = computed(() => searchEmoji(query.value, query.value.trim() ? undefined : category.value))
const stored = localStorage.getItem('toolbar.symbols') ?? ''
const recent = [...new Set(stored.split('|').flatMap(value =>
  Array.from(new Intl.Segmenter().segment(value), part => part.segment)))].slice(0, 16)
const groups: Record<string, string[]> = recent.length ? { recent, ...shortcuts } : shortcuts

function choose(value: string) {
  localStorage.setItem('toolbar.symbols', [value, ...recent.filter(item => item !== value)].slice(0, 16).join('|'))
  emit('choose', value)
}

onMounted(() => search.value?.focus({ preventScroll: true }))
watch([query, category], () => {
  active.value = 0
  limit.value = 80
  if (list.value) list.value.scrollTop = 0
  search.value?.focus({ preventScroll: true })
})

function loadMore() {
  const el = list.value
  if (browsing.value && el && el.scrollTop + el.clientHeight >= el.scrollHeight - 64 && limit.value < matches.value.length) {
    limit.value += 80
  }
}

async function navigate(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) {
    event.stopPropagation()
    return
  }
  if (!browsing.value || !matches.value.length) return
  if (event.key === 'Enter') {
    event.preventDefault()
    choose(matches.value[active.value].emoji)
    return
  }
  const offsets: Record<string, number> = { ArrowUp: -8, ArrowDown: 8, ArrowLeft: -1, ArrowRight: 1 }
  const offset = offsets[event.key]
  if (!offset) return
  event.preventDefault()
  active.value = Math.max(0, Math.min(matches.value.length - 1, active.value + offset))
  if (active.value >= limit.value) limit.value += 80
  await nextTick()
  list.value?.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
}
</script>

<style scoped>
.top-format-palette.symbol-palette {
  width: min(320px, calc(100% - 16px));
  max-height: min(410px, 60vh);
  display: flex;
  flex-direction: column;
  color: var(--editorColor);
}
input, nav, footer { flex-shrink: 0; }
input {
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid var(--floatBorderColor);
  border-radius: 6px;
  background: var(--editorBgColor);
  color: inherit;
}
nav { display: flex; gap: 3px; }
nav button { flex: 1; font-size: 12px; }
.results { overflow-y: auto; min-height: 0; }
.characters { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); }
button {
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 5px;
  color: inherit;
  background: transparent;
  cursor: pointer;
  font-size: 19px;
}
button:is(:hover, .active, [aria-pressed=true]) { background: var(--floatHoverColor); }
header, footer {
  margin: 3px;
  color: var(--editorColor80);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
