<template>
  <div class="versions">
    <div
      v-if="issue || !preferences.documentHistoryEnabled || error"
      class="notice"
      role="status"
    >
      <div v-if="!preferences.documentHistoryEnabled">
        {{ t('versions.disabled') }}
      </div>
      <div v-if="issue">
        {{ t('versions.' + issue) }}
      </div>
      <div v-if="error">
        {{ error }}
      </div>
    </div>
    <p
      v-if="!entries.length"
      class="notice"
    >
      {{ t(loading ? 'themeHistory.loading' : 'versions.empty') }}
    </p>
    <div
      v-else
      class="layout"
    >
      <nav :aria-label="t('versions.versions')">
        <button
          v-for="(entry, index) in entries"
          :key="index"
          type="button"
          :aria-pressed="entry === selected"
          @click="choose(entry)"
        >
          <strong>{{ t('versions.' + entry.kind) }}</strong>
          <time :datetime="new Date(entry.time).toISOString()">{{ new Date(entry.time).toLocaleString(locale) }}</time>
        </button>
      </nav>
      <section v-if="text !== undefined">
        <header>
          <button
            type="button"
            :aria-pressed="!compare"
            @click="compare = false"
          >
            {{ t('studio.preview') }}
          </button>
          <button
            type="button"
            :aria-pressed="compare"
            :disabled="unsupported"
            @click="startComparison"
          >
            {{ t('versions.compare') }}
          </button>
        </header>
        <small v-if="compare">{{ t(diff === undefined ? 'versions.fallback' : 'versions.legend') }}</small>
        <pre>{{ diff ?? text }}</pre>
        <footer v-if="confirming">
          <span>{{ t('versions.confirm') }} {{ preferences.autoSave ? t('versions.autoNote') : '' }}</span>
          <button
            type="button"
            :disabled="busy"
            @click="confirming = false"
          >
            {{ t('dialog.cancel') }}
          </button>
          <button
            type="button"
            class="primary"
            :disabled="busy || !canRestore"
            @click="restore"
          >
            {{ t('themeHistory.confirmRestore') }}
          </button>
        </footer>
        <footer v-else>
          <button
            type="button"
            @click="copy"
          >
            {{ t(copied ? 'versions.copied' : 'versions.copy') }}
          </button>
          <button
            type="button"
            @click="openCopy"
          >
            {{ t('versions.openCopy') }}
          </button>
          <button
            type="button"
            class="primary"
            :disabled="!canRestore"
            @click="confirming = true"
          >
            {{ t('versions.restore') }}
          </button>
        </footer>
      </section>
      <p
        v-else-if="!error"
        class="notice"
      >
        {{ t('themeHistory.loading') }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { versionIssue, type DocumentVersion, type VersionIssue } from '@shared/documentVersions'
import type { EditMarkdown } from '@shared/markdownEdits'
import { getSessionActions, useEditorStore } from '@/store/editor'
import { usePreferencesStore } from '@/store/preferences'
import { lineComparison, restoreVersion } from './versionActions'

const props = defineProps<{ read: (id: string) => string | undefined; edit: EditMarkdown }>()
const emit = defineEmits<{ close: [] }>()
const { t, locale } = useI18n()
const editor = useEditorStore()
const preferences = usePreferencesStore()
const ipc = window.electron.ipcRenderer
const file = computed(() => editor.currentFile)
const target = computed(() => {
  const tab = file.value
  if (tab?.pathname && !tab.isPendingCreation && !tab.isReleaseNotice) return { id: tab.id, pathname: tab.pathname }
  return undefined
})
const entries = shallowRef<DocumentVersion[]>([])
const selected = shallowRef<DocumentVersion>()
const text = ref<string>()
const error = ref('')
const savedIssue = ref<VersionIssue>()
const loading = ref(false)
const compare = ref(false)
const comparisonText = ref<string>()
function startComparison() {
  editor.flushActiveEditor()
  const resource = target.value
  if (!resource || unsupported.value) return
  comparisonText.value = props.read(resource.id) ?? file.value?.markdown
  compare.value = true
}
const copied = ref(false)
const busy = ref(false)
const confirming = ref(false)
const unsupported = computed(() => file.value?.largeFileEdits !== undefined && file.value.bufferedViewportPartial !== false)
const currentIssue = computed(() => {
  if (!target.value || !file.value) return 'untitled'
  if (unsupported.value) return 'unsupported'
  return versionIssue(file.value.markdown.replace(/\r\n?/g, '\n'))
})
const issue = computed(() => currentIssue.value ?? savedIssue.value)
const diff = computed(() => {
  if (compare.value && text.value !== undefined && file.value && !unsupported.value)
    return lineComparison(comparisonText.value ?? file.value.markdown, text.value)
  return undefined
})
const canRestore = computed(() => {
  const tab = file.value
  return preferences.documentHistoryEnabled && !currentIssue.value && tab && !tab.readOnly &&
    !tab.modeChanging && !tab.diskConflict && !tab.diskMissing && text.value !== undefined
})

let request = 0
let revision = 0
watch([file, target, () => file.value?.markdown, () => file.value?.bufferedContentRevision,
  () => file.value?.largeFileVersion, () => file.value?.largeFileEdits, canRestore, () => preferences.isSourceMode, () => preferences.autoSave], () => {
  revision++
  confirming.value = false
}, { flush: 'sync' })
watch([target, () => file.value?.markdown], () => { comparisonText.value = undefined }, { flush: 'sync' })
onBeforeUnmount(() => {
  request++
  revision++
})

async function load() {
  editor.flushActiveEditor()
  const id = ++request
  const resource = target.value
  entries.value = []
  selected.value = undefined
  savedIssue.value = undefined
  text.value = undefined
  loading.value = !!resource
  if (!resource) return
  try {
    const result = await ipc.invoke('mt::versions::list', resource)
    if (id !== request) return
    loading.value = false
    savedIssue.value = result.issue
    entries.value = result.entries
    if (result.entries.length) await choose(result.entries[0])
  } catch {
    if (id !== request) return
    loading.value = false
    savedIssue.value = 'storage'
  }
}

async function choose(entry: DocumentVersion) {
  const resource = target.value
  if (!resource) return
  const id = ++request
  selected.value = entry
  text.value = undefined
  copied.value = false
  error.value = ''
  confirming.value = false
  try {
    const snapshot = await ipc.invoke('mt::versions::read', resource, entry.hash)
    if (id === request) text.value = snapshot
  } catch {
    if (id === request) error.value = t('versions.storage')
  }
}

async function restore() {
  const resource = target.value
  const snapshot = text.value
  if (!resource || snapshot === undefined || !canRestore.value || busy.value) return
  busy.value = true
  const id = request
  try {
    editor.flushActiveEditor()
    const before = props.read(resource.id)
    if (before === undefined || !canRestore.value || versionIssue(before.replace(/\r\n?/g, '\n')))
      throw new Error('Incomplete document')
    const beforeRevision = revision
    const current = () => id === request && revision === beforeRevision && !!canRestore.value &&
      editor.currentFile?.id === resource.id && editor.currentFile.pathname === resource.pathname
    await restoreVersion(resource, before, snapshot, current,
      (target, markdown) => ipc.invoke('mt::versions::protect', target, markdown.replace(/\r\n?/g, '\n')), props.edit)
    editor.flushActiveEditor()
    emit('close')
  } catch {
    if (id !== request) return
    confirming.value = false
    await load()
    error.value = t('versions.restoreFailed')
  } finally { busy.value = false }
}

async function copy() {
  if (text.value === undefined) return
  try {
    await window.electron.clipboard.writeText(text.value)
    copied.value = true
  } catch { error.value = t('versions.copyFailed') }
}

async function openCopy() {
  const session = getSessionActions()
  if (!session || text.value === undefined) return
  try {
    await session.create(text.value, true)
    emit('close')
  } catch { error.value = t('versions.copyFailed') }
}

watch(target, () => {
  error.value = ''
  void load()
}, { immediate: true, flush: 'sync' })
</script>

<style scoped>
.versions, section { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.layout { display: grid; grid-template-columns: minmax(175px, 29%) minmax(0, 1fr); min-height: 0; height: min(445px, calc(100dvh - 150px)); }
nav { overflow: auto; padding: 8px; background: var(--studio-toolbar); border-inline-end: 1px solid var(--studio-divider); }
button { padding: 6px 10px; border: 1px solid var(--studio-outline); border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
nav button { display: grid; gap: 3px; width: 100%; padding: 8px; text-align: start; border-color: transparent; }
button:enabled:hover { background: var(--studio-hover); }
button[aria-pressed=true] { background: var(--studio-tint); border-color: var(--themeColor); }
button:disabled { opacity: .5; cursor: default; }
button.primary:enabled { background: var(--buttonPrimaryBgColor); color: var(--buttonPrimaryFontColor); }
time, small, .notice { font-size: 12px; color: var(--studio-muted); }
.notice, small { margin: 0; padding: 8px 14px; }
header, footer { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; padding: 10px 14px; }
footer { justify-content: flex-end; border-top: 1px solid var(--studio-divider); }
footer span { flex: 1 1 220px; }
pre { flex: 1; min-height: 0; margin: 0; padding: 8px 14px; overflow: auto; white-space: pre; user-select: text; font: 13px/1.6 monospace; color: inherit; }
</style>
