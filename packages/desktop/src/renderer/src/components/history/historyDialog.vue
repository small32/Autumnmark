<template>
  <dialog
    ref="dialog"
    class="version-history-dialog"
    :aria-labelledby="headingId"
    @close="emit('close')"
  >
    <header class="history-header">
      <Clock aria-hidden="true" />
      <h2 :id="headingId">
        {{ t('themeHistory.title') }}
      </h2>
      <span>{{ filename }}</span>
      <button
        type="button"
        autofocus
        :aria-label="t('dialog.close')"
        @click="dialog?.close()"
      >
        <Close aria-hidden="true" />
      </button>
    </header>
    <slot />
  </dialog>
</template>

<script setup lang="ts">
import { onMounted, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Clock, Close } from '@element-plus/icons-vue'

defineProps<{ filename?: string }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const dialog = ref<HTMLDialogElement | null>(null)
const headingId = useId()

onMounted(() => dialog.value?.showModal())
</script>

<style scoped>
.version-history-dialog {
  --studio-divider: var(--editorColor10);
  --studio-outline: color-mix(in srgb, var(--editorBgColor), var(--editorColor) 18%);
  --studio-muted: var(--editorColor60);
  --studio-toolbar: color-mix(in srgb, var(--editorBgColor), var(--editorColor) 2%);
  --studio-hover: var(--editorColor04);
  --studio-tint: var(--themeColor10);
  box-sizing: border-box;
  inset: 0;
  width: min(840px, calc(100vw - 28px));
  max-height: calc(100dvh - 28px);
  padding: 0;
  margin: auto;
  border: 1px solid var(--studio-outline);
  border-radius: 10px;
  color: var(--editorColor);
  background: var(--editorBgColor);
  box-shadow: 0 12px 40px rgb(0 0 0 / 20%);
  font: 13px/1.55 system-ui, sans-serif;
}
.version-history-dialog[open] { display: flex; flex-direction: column; }
.version-history-dialog::backdrop { background: rgb(0 0 0 / 32%); }
.version-history-dialog button:focus-visible { outline: 2px solid var(--themeColor); outline-offset: 1px; }
.version-history-dialog svg { width: 16px; height: 16px; flex: none; }
.history-header { display: flex; align-items: center; gap: 8px; padding: 11px 15px; border-bottom: 1px solid var(--studio-divider); }
.history-header h2 { margin: 0; font-size: 17px; white-space: nowrap; }
.history-header span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--studio-muted); font-size: 12px; }
.history-header button {
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  padding: 5px 8px;
  border: 1px solid var(--studio-outline);
  border-radius: 6px;
  background: var(--editorBgColor);
  color: var(--editorColor);
  font: inherit;
  cursor: pointer;
}
</style>
