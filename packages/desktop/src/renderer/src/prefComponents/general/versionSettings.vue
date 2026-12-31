<template>
  <compound>
    <template #head>
      <h6 class="title">
        {{ t('versions.versions') }}
      </h6>
    </template>
    <template #children>
      <bool
        id="setting-documentHistoryEnabled"
        :description="t('versions.enabled')"
        :notes="t('versions.note')"
        :bool="store.documentHistoryEnabled"
        :on-change="value => update({ documentHistoryEnabled: value })"
      />
      <cur-select
        id="setting-documentHistoryMaxSizeMb"
        :description="t('versions.limit')"
        :value="store.documentHistoryMaxSizeMb"
        :options="historySizes.map(value => ({ value, label: value + ' MiB' }))"
        :on-change="value => update({ documentHistoryMaxSizeMb: Number(value) })"
      />
      <setting-row
        id="setting-document-history-storage"
        :description="t('versions.usage', { size: used })"
        compact
      >
        <el-button
          :disabled="busy"
          @click="manage('open')"
        >
          {{ t('versions.open') }}
        </el-button>
        <el-button
          :disabled="busy"
          @click="confirming = true"
        >
          {{ t('versions.clear') }}
        </el-button>
      </setting-row>
      <p
        v-if="failed"
        role="alert"
      >
        {{ t('versions.storage') }}
      </p>
    </template>
  </compound>
  <el-dialog
    v-model="confirming"
    :title="t('versions.clear')"
    width="min(420px, calc(100vw - 32px))"
    align-center
    append-to-body
  >
    <p>{{ t('versions.clearNote') }}</p>
    <template #footer>
      <el-button @click="confirming = false">
        {{ t('dialog.cancel') }}
      </el-button>
      <el-button
        type="danger"
        @click="manage('clear')"
      >
        {{ t('versions.clear') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { historySizes } from '@shared/documentVersions'
import type { UserPreferencesPatch } from '@shared/types/preferences'
import { usePreferencesStore } from '@/store/preferences'
import Compound from '../common/compound/index.vue'
import Bool from '../common/bool/index.vue'
import CurSelect from '../common/select/index.vue'
import SettingRow from '../common/settingRow.vue'

const { t } = useI18n()
const store = usePreferencesStore()
const ipc = window.electron.ipcRenderer
const used = ref('—')
const busy = ref(false)
const confirming = ref(false)
const failed = ref(false)

async function update(patch: UserPreferencesPatch) {
  try {
    const result = await ipc.invoke('mt::preferences::update', patch)
    if (result.status !== 'persisted') throw new Error(result.reason)
    store.SET_USER_PREFERENCE({ ...result.preferences })
    await manage('usage')
  } catch { failed.value = true }
}

async function manage(operation: 'usage' | 'clear' | 'open') {
  confirming.value = false
  busy.value = true
  failed.value = false
  try {
    const bytes = await ipc.invoke('mt::versions::manage', operation)
    used.value = bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB'
  } catch { failed.value = true }
  finally { busy.value = false }
}
onMounted(() => { void manage('usage') })
</script>
