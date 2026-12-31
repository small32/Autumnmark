<template>
  <details class="uploader-guide">
    <summary>{{ t('preferences.image.uploader.piclistGuide.title') }}</summary>
    <ol class="usage-content">
      <li>
        <strong>{{ t('preferences.image.uploader.piclistGuide.step1') }}</strong>
        <p>{{ t('preferences.image.uploader.piclistGuide.step1Description') }}</p>
        <button
          type="button"
          class="plain-button guide-link"
          @click="open('https://github.com/Kuingsmile/PicList')"
        >
          Kuingsmile/PicList <LinkIcon :size="14" />
        </button>
      </li>
      <li>
        <strong>{{ t('preferences.image.uploader.piclistGuide.step2') }}</strong>
        <p>{{ t('preferences.image.uploader.piclistGuide.step2Description') }}</p>
        <code>{{ DEFAULT_PICLIST_URL }}</code>
      </li>
      <li>
        <strong>{{ t('preferences.image.uploader.piclistGuide.step3') }}</strong>
        <p>{{ t('preferences.image.uploader.piclistGuide.step3Description') }}</p>
      </li>
    </ol>
    <button
      type="button"
      class="plain-button guide-link"
      @click="open('https://piclist.cn/')"
    >
      {{ t('preferences.image.uploader.usageGuide.documentation') }} <LinkIcon :size="14" />
    </button>
  </details>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { DEFAULT_PICLIST_URL } from '@shared/piclist'
import LinkIcon from '@/components/icons/LinkIcon.vue'

const { t } = useI18n()
const open = (url: string): void => { window.electron.shell.openExternal(url) }
</script>

<style scoped>
.uploader-guide {
  margin: 16px 0;
  color: var(--editorColor);
  font-size: 13px;
  line-height: 1.6;
}
.uploader-guide summary { cursor: pointer; }
.uploader-guide code {
  display: inline-block;
  padding: 3px 6px;
  background: var(--codeBgColor);
  border-radius: 3px;
  user-select: all;
  overflow-wrap: anywhere;
}
.usage-content { padding-left: 20px; }
.usage-content li { margin: 12px 0; }
.usage-content p { margin: 4px 0; }
.guide-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--themeColor);
  font: inherit;
}
</style>
