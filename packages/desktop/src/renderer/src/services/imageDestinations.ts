import { t } from '@/i18n'
import { usePreferencesStore } from '@/store/preferences'
import { effectivePiclistUrl, isValidPiclistUrl, normalizeUploadedImageUrl } from '@shared/piclist'
import { clipboardImagePath } from '@/util/clipboard'
import { dataURLToFile } from '@/util/dataURLToFile'
import { isFileExecutable, uploadImage, type UploadImagePreferences } from '@/util/fileSystem'
import { documentMediaSource } from './pastedImages'

export type ExternalTarget = { mode: 'upload'; uploader: UploadImagePreferences }

export interface UploaderAvailabilityOptions {
  currentUploader: string
  cliScript: string
  piclistUrl?: string
  piclistPicbed?: string
  piclistConfigName?: string
  piclistHasServerKey?: boolean
  piclistKeyRevision?: number
}

export async function availableUploader(options: UploaderAvailabilityOptions): Promise<UploadImagePreferences | null> {
  const { currentUploader, cliScript } = options
  if (currentUploader === 'picgo') {
    const installed = await window.commandExists.exists('picgo')
    if (installed) return { currentUploader }
  } else if (currentUploader === 'piclist') {
    const piclistUrl = effectivePiclistUrl(options.piclistUrl)
    if (!isValidPiclistUrl(piclistUrl)) return null
    const status = await window.uploader.checkPiclist(piclistUrl)
    if (status.available) {
      return {
        currentUploader,
        piclistUrl,
        piclistPicbed: options.piclistPicbed ?? '',
        piclistConfigName: options.piclistConfigName ?? '',
        piclistHasServerKey: options.piclistHasServerKey ?? false,
        piclistKeyRevision: options.piclistKeyRevision ?? 0
      }
    }
  } else if (currentUploader === 'cliScript' && cliScript.trim()) {
    const executable = await isFileExecutable(cliScript)
    if (executable) return { currentUploader, cliScript }
  }
  return null
}

export function needsExternalImage(src: string) {
  if (/^data:image\/[\w.+-]+(?:;[\w-]+=[\w.+-]+)*;base64,/i.test(src)) return true
  if (/^(?:file:\/\/\/|[a-z]:[\\/])/i.test(src)) return true
  if (/^(?:https?:)?\/\//i.test(src)) return false
  if (!src || src.startsWith('#') || /^[a-z][\w+.-]*:/i.test(src)) return false
  return true
}

function hostedImageUrl(value: unknown) {
  const normalized = normalizeUploadedImageUrl(value)
  if (normalized) return normalized
  throw new Error(t('mediaConversion.invalidUrl'))
}

function uploadSource(src: string, pathname: string): File | string {
  if (/^data:/i.test(src)) {
    const file = dataURLToFile(src)
    if (!file) throw new Error(t('embeddedImage.invalid'))
    return file
  }
  const resolved = documentMediaSource(src)
  if (/^file:\/\//i.test(resolved)) return clipboardImagePath(resolved)
  if (window.path.isAbsolute(resolved)) return resolved
  return window.path.resolve(window.path.dirname(pathname), resolved)
}

export async function externalImage(src: string, pathname: string, target: ExternalTarget) {
  const { currentUploader, cliScript, piclistUrl, piclistPicbed, piclistConfigName, piclistHasServerKey, piclistKeyRevision } = usePreferencesStore()
  const { uploader } = target
  // Config-change detection: refuse to upload when the preferences moved away
  // from the uploader snapshot captured when the dialog opened. The server key
  // itself never travels here — compare the has-key flag and revision counter.
  const piclistChanged =
    currentUploader === 'piclist' && (
      effectivePiclistUrl(piclistUrl) !== effectivePiclistUrl(uploader.piclistUrl) ||
      piclistPicbed !== (uploader.piclistPicbed ?? '') ||
      piclistConfigName !== (uploader.piclistConfigName ?? '') ||
      piclistHasServerKey !== (uploader.piclistHasServerKey ?? false) ||
      piclistKeyRevision !== (uploader.piclistKeyRevision ?? 0)
    )
  if (
    currentUploader !== uploader.currentUploader ||
    (currentUploader === 'cliScript' && cliScript !== uploader.cliScript) ||
    piclistChanged
  )
    throw new Error(t('mediaConversion.configureUploader'))
  const file = uploadSource(src, pathname)
  const result = await uploadImage(pathname, file, uploader)
  return hostedImageUrl(result)
}