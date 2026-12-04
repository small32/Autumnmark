import { ElMessageBox } from 'element-plus'
import { t } from '../i18n'
import { LARGE_FILE_CLIPBOARD_LIMIT_MIB } from '@shared/largeFile'

let warningOpen = false

export function showDocumentWarning(title: string, message: string): void {
  if (warningOpen) return
  warningOpen = true
  void ElMessageBox.alert(message, title, {
    type: 'warning',
    confirmButtonText: t('common.ok')
  }).catch(() => {}).finally(() => { warningOpen = false })
}

export function showPasteLimit(): void {
  showDocumentWarning(t('menu.edit.paste'), t('largeFile.pasteLimit', { limit: LARGE_FILE_CLIPBOARD_LIMIT_MIB + ' MiB' }))
}

export async function readPasteText(): Promise<string | null> {
  const text = await window.electron.clipboard.readPasteText()
  if (text === null) showPasteLimit()
  return text
}
