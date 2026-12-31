<template>
  <el-dialog
    :model-value="true"
    :title="t('batchMedia.title')"
    width="min(480px, 90vw)"
    append-to-body
    align-center
    :show-close="phase !== 'converting'"
    :close-on-click-modal="phase !== 'converting'"
    :close-on-press-escape="phase !== 'converting'"
    @close="emit('close')"
  >
    <p class="target">
      {{ target.pathname }}
    </p>
    <p role="status">
      {{ status }}
    </p>
    <div
      v-if="phase !== 'done'"
      class="media-types"
    >
      <el-checkbox
        v-model="selection.image"
        :disabled="phase !== 'ready'"
      >
        {{ t('batchMedia.images', { count: displayedImageCount }) }}
      </el-checkbox>
      <el-checkbox
        v-model="selection.video"
        :disabled="phase !== 'ready' || isUpload"
      >
        {{ t('batchMedia.videos', { count: counts.video }) }}
      </el-checkbox>
    </div>
    <div
      v-if="phase !== 'done'"
      class="destinations"
      role="radiogroup"
      :aria-label="t('mediaConversion.storage')"
    >
      <div
        v-for="option in destinations"
        :key="option.value"
        class="destination"
        :class="{ selected: destination === option.value, unavailable: option.disabled }"
      >
        <input
          :id="`media-destination-${option.value}`"
          v-model="destination"
          type="radio"
          name="media-destination"
          :value="option.value"
          :disabled="phase !== 'ready' || option.disabled"
          :aria-describedby="`media-hint-${option.value}`"
        >
        <span>
          <label :for="`media-destination-${option.value}`">{{ t(`mediaConversion.${option.value}`) }}</label>
          <span
            v-if="option.hint"
            :id="`media-hint-${option.value}`"
            class="hint"
          >{{ option.hint }}</span>
        </span>
      </div>
    </div>
    <details
      v-if="issues.length"
      class="issues"
    >
      <summary>{{ t('batchMedia.issues', { count: issues.length }) }}</summary>
      <ul>
        <li
          v-for="(issue, index) in issues"
          :key="index"
        >
          {{ issue }}
        </li>
      </ul>
    </details>
    <template #footer>
      <el-button
        :disabled="phase === 'converting'"
        @click="emit('close')"
      >
        {{ t(phase === 'done' ? 'dialog.close' : 'common.cancel') }}
      </el-button>
      <el-button
        v-if="phase !== 'done'"
        type="primary"
        :disabled="phase !== 'ready' || !selectedCount || (isUpload && !uploader)"
        @click="convert"
      >
        {{ confirmLabel }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BatchMediaTarget } from '@/contextMenu/batchMedia'
import { availableUploader, needsExternalImage, type ExternalTarget } from '@/services/imageDestinations'
import { convertMediaDocument, scanMediaDocument, type MediaDocument, type MediaEditor } from '@/services/batchMedia'
import { useEditorStore } from '@/store/editor'
import { usePreferencesStore } from '@/store/preferences'
import type { UploadImagePreferences } from '@/util/fileSystem'

const props = defineProps<{ target: BatchMediaTarget; edit: MediaEditor }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const phase = ref<'scanning' | 'ready' | 'converting' | 'done'>('scanning')
const selection = reactive({ image: true, video: true })
const counts = reactive({ image: 0, video: 0 })
const destination = ref<'base64' | 'upload'>('base64')
const isUpload = computed(() => destination.value === 'upload')
const uploader = shallowRef<UploadImagePreferences | null>()
const uploaderCheck = ref(0)
const prefs = usePreferencesStore()
const documents: MediaDocument[] = []
const issues = ref<string[]>([])
const processed = ref(0)
const converted = ref(0)
const total = ref(0)
let closed = false
const uploadableCount = (doc: MediaDocument) =>
  doc.media.filter(item => item.kind === 'image' && needsExternalImage(item.src)).length
const uploadImageTotal = computed(() => documents.reduce((sum, doc) => sum + uploadableCount(doc), 0))
const displayedImageCount = computed(() => isUpload.value ? uploadImageTotal.value : counts.image)
const selectedCount = computed(() => isUpload.value
  ? uploadImageTotal.value
  : (selection.image ? counts.image : 0) + (selection.video ? counts.video : 0))
const destinations = computed(() => [
  { value: 'base64' as const, hint: '', disabled: false },
  {
    value: 'upload' as const,
    hint: uploader.value
      ? t('mediaConversion.uploadHint', { name: t(`preferences.image.uploader.services.${uploader.value.currentUploader}`) })
      : t(uploader.value === undefined ? 'mediaConversion.checkUploader' : 'mediaConversion.configureUploader'),
    disabled: !uploader.value
  }
])
const confirmLabel = computed(() =>
  isUpload.value ? t('mediaConversion.uploadConfirm', { count: selectedCount.value }) : t('batchMedia.convert', { count: selectedCount.value }))
const status = computed(() => {
  if (phase.value === 'done') {
    return isUpload.value
      ? t('mediaConversion.uploadDone', { count: converted.value })
      : t('batchMedia.done', { count: converted.value })
  }
  if (phase.value === 'ready') return t('batchMedia.pending', {
    count: documents.filter(doc => (isUpload.value
      ? uploadableCount(doc) > 0
      : doc.media.some(item => selection[item.kind]))).length
  })
  return t(phase.value === 'scanning' ? 'batchMedia.scanning' : 'batchMedia.converting', {
    current: processed.value, total: total.value
  })
})
function report(pathname: string, error: unknown) {
  issues.value.push(pathname + ' — ' + (error instanceof Error ? error.message : String(error)))
}

function recheckUploader() {
  if (!uploader.value) uploaderCheck.value++
}

// Config-change detection: any uploader-relevant preference edit (including the
// PicList key revision counter, since the server key itself never reaches the
// renderer) restarts availability detection and drops a stale snapshot.
watch(() => [
  prefs.currentUploader,
  prefs.cliScript,
  prefs.piclistUrl,
  prefs.piclistPicbed,
  prefs.piclistConfigName,
  prefs.piclistHasServerKey,
  prefs.piclistKeyRevision,
  uploaderCheck.value
] as const, async([currentUploader, cliScript, piclistUrl, piclistPicbed, piclistConfigName, piclistHasServerKey, piclistKeyRevision], _, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  if (phase.value === 'converting' || phase.value === 'done') return
  uploader.value = undefined
  if (destination.value === 'upload') destination.value = 'base64'
  const detected = await availableUploader({
    currentUploader,
    cliScript,
    piclistUrl,
    piclistPicbed,
    piclistConfigName,
    piclistHasServerKey,
    piclistKeyRevision
  }).catch(() => null)
  if (!stale) uploader.value = detected
}, { immediate: true })

window.addEventListener('focus', recheckUploader)
onMounted(async() => {
  const store = useEditorStore()
  store.flushActiveEditor()
  let files = [[props.target.pathname]]
  const pendingTab = store.tabs.some(tab => tab.isPendingCreation && tab.pathname === props.target.pathname)
  if (!pendingTab) {
    try {
      const result = await window.electron.ipcRenderer.invoke(
        'mt::media::list-documents', props.target.pathname, props.target.isDirectory, [...usePreferencesStore().treePathExcludePatterns],
        store.tabs.map(tab => tab.pathname).filter(Boolean)
      )
      files = result.files
      issues.value = result.issues
    } catch (error) {
      report(props.target.pathname, error)
      files = []
    }
  }
  total.value = files.length
  for (const paths of files) {
    if (closed) return
    try {
      const doc = await scanMediaDocument(paths)
      if (doc.media.length) documents.push(doc)
      for (const item of doc.media) counts[item.kind]++
    } catch (error) {
      report(paths[0], error)
    }
    processed.value++
  }
  phase.value = 'ready'
})
onBeforeUnmount(() => {
  closed = true
  window.removeEventListener('focus', recheckUploader)
})

async function convert() {
  if (phase.value !== 'ready' || !selectedCount.value) return
  const uploadTarget: ExternalTarget | undefined = isUpload.value && uploader.value
    ? { mode: 'upload', uploader: uploader.value }
    : undefined
  phase.value = 'converting'
  processed.value = 0
  const pending = documents.filter(doc => (uploadTarget
    ? uploadableCount(doc) > 0
    : doc.media.some(item => selection[item.kind])))
  total.value = pending.length
  for (const doc of pending) {
    if (closed) return
    try {
      const count = await convertMediaDocument(doc, selection, props.edit, detail => report(doc.pathname, detail), uploadTarget)
      converted.value += count
    } catch (error) {
      report(doc.pathname, error)
    }
    processed.value++
  }
  phase.value = 'done'
}
</script>

<style scoped>
.target, .issues li {
  overflow-wrap: anywhere;
}
.target {
  color: var(--el-text-color-secondary);
}
.destinations {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.destination {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.destination .hint {
  display: block;
  font-size: 12px;
  line-height: 1.4;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}
.destination.unavailable label {
  color: var(--el-text-color-secondary);
}
.issues {
  margin-top: 12px;
}
.issues ul {
  max-height: 24vh;
  overflow: auto;
  padding-inline-start: 20px;
}
</style>
