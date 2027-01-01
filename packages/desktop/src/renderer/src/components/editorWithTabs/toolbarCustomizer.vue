<template>
  <button
    :id="compact ? undefined : 'setting-topFormatToolbarItems'"
    type="button"
    class="customize-toolbar"
    :aria-label="label('customize')"
    :title="label('customize')"
    @mousedown.prevent
    @click="dialog?.showModal()"
  >
    <Setting aria-hidden="true" />
    <span v-if="!compact">{{ label('customize') }}</span>
  </button>
  <teleport to="body">
    <dialog
      ref="dialog"
      class="toolbar-settings"
      :aria-label="label('customize')"
    >
      <header>
        <strong>{{ label('customize') }}</strong>
        <button
          type="button"
          @click="save(defaultToolbarItems)"
        >
          {{ label('reset') }}
        </button>
      </header>
      <section>
        <div
          v-for="(item, index) in choices"
          :key="item"
        >
          <label>
            <input
              type="checkbox"
              :checked="items.includes(item)"
              @change="toggle(item)"
            >
            {{ title(item) }}
          </label>
          <template v-if="index < items.length">
            <button
              v-for="direction in [-1, 1]"
              :key="direction"
              type="button"
              :aria-label="label(direction < 0 ? 'up' : 'down') + ' ' + title(item)"
              :disabled="!items[index + direction]"
              @click="move(index, direction)"
            >
              {{ direction < 0 ? '↑' : '↓' }}
            </button>
          </template>
        </div>
      </section>
      <footer>
        <button
          type="button"
          @click="dialog?.close()"
        >
          {{ label('done') }}
        </button>
      </footer>
    </dialog>
  </teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Setting } from '@element-plus/icons-vue'
import { defaultToolbarItems, normalizeToolbarItems, toolbarItems } from '@shared/preferences/toolbar'
import { usePreferencesStore } from '@/store/preferences'
import { t } from '@/i18n'
import { toolbarBlockTypes } from './formatToolbarCommands'

defineProps<{ compact?: boolean }>()
const preferences = usePreferencesStore()
const dialog = ref<HTMLDialogElement>()
const items = computed(() => normalizeToolbarItems(preferences.topFormatToolbarItems))
const choices = computed(() => [...items.value, ...toolbarItems.filter(id => !items.value.includes(id))])
const label = (key: string) => t('preferences.editor.layout.formatToolbar.' + key)
const names: Record<string, string> = {
  strong: 'menu.format.bold', em: 'menu.format.italic', del: 'menu.format.strikethrough',
  sup: 'menu.format.superscript', sub: 'menu.format.subscript', link: 'menu.format.hyperlink'
}

function title(id: string) {
  const block = toolbarBlockTypes.find(([type]) => type === id)
  if (block) return t('menu.paragraph.' + block[1])
  if (names[id]) return t(names[id])
  return label(id === 'blockType' ? 'paragraphType' : id === 'color' ? 'colors' : id)
}

function save(value: string[]) {
  preferences.SET_SINGLE_PREFERENCE({ type: 'topFormatToolbarItems', value: [...value] })
}

function toggle(id: string) {
  save(items.value.includes(id) ? items.value.filter(item => item !== id) : [...items.value, id])
}

function move(index: number, direction: number) {
  const order = [...items.value]
  const [item] = order.splice(index, 1)
  order.splice(index + direction, 0, item)
  save(order)
}
</script>

<style scoped>
.customize-toolbar,
.toolbar-settings button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: 4px;
  padding: 5px 8px;
  color: inherit;
  background: transparent;
  cursor: pointer;
}
.customize-toolbar svg { width: 15px; height: 15px; }
.toolbar-settings {
  width: min(340px, 85vw);
  max-height: 80vh;
  padding: 16px;
  margin: auto;
  border: 1px solid var(--floatBorderColor);
  border-radius: 10px;
  background: var(--editorBgColor);
  color: var(--editorColor);
  font-size: 14px;
  box-shadow: 0 8px 32px rgb(0 0 0 / 18%);
}
.toolbar-settings::backdrop { background: rgb(0 0 0 / 25%); }
.toolbar-settings :is(header, footer, section > div, label) {
  display: flex;
  align-items: center;
  gap: 6px;
}
.toolbar-settings header { justify-content: space-between; }
.toolbar-settings footer { justify-content: end; }
.toolbar-settings section {
  margin: 10px 0;
  padding: 6px 0;
  max-height: 55vh;
  overflow-y: auto;
  border-block: 1px solid var(--floatBorderColor);
}
.toolbar-settings label { flex: 1; min-height: 32px; cursor: pointer; }
.toolbar-settings input { accent-color: var(--themeColor); }
.toolbar-settings button:disabled { opacity: .35; cursor: default; }
.customize-toolbar:hover,
.toolbar-settings button:enabled:hover { background: var(--floatHoverColor); }
</style>