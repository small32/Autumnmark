import { expect, it, vi } from 'vitest'
import { externalImage, needsExternalImage } from '@/services/imageDestinations'
import { uploadImage } from '@/util/fileSystem'

const state = vi.hoisted(() => ({
  currentUploader: 'piclist', piclistUrl: 'http://127.0.0.1:36677/upload',
  piclistConfigName: 'Docs', piclistPicbed: 's3', piclistHasServerKey: true, piclistKeyRevision: 2
}))
vi.mock('@/store/preferences', () => ({ usePreferencesStore: () => state }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/util/fileSystem', () => ({ uploadImage: vi.fn() }))
vi.mock('@/util/clipboard', () => ({ clipboardImagePath: vi.fn() }))
vi.mock('@/services/pastedImages', () => ({ documentMediaSource: vi.fn() }))

it.each([
  { currentUploader: 'picgo' }, { piclistUrl: 'http://localhost:8080' }, { piclistPicbed: 'other' },
  { piclistConfigName: 'Other' }, { piclistKeyRevision: 1 }, { piclistHasServerKey: false }
])('rejects a stale upload destination %o before reading the file', async(previous) => {
  const uploader = { ...state, ...previous }
  await expect(externalImage('photo.png', '/docs/note.md', { mode: 'upload', uploader }))
    .rejects.toThrow('mediaConversion.configureUploader')
  expect(uploadImage).not.toHaveBeenCalled()
})

it('distinguishes local image paths from hosted images and other schemes', () => {
  for (const src of ['file:///docs/image.png', 'C:/docs/image.png', 'C:\\docs\\image.png', './image.png']) {
    expect(needsExternalImage(src)).toBe(true)
  }
  for (const src of ['https://cdn.invalid/x.png', '//cdn.invalid/x.png', 'file://server/share/x.png', 'data:text/plain;base64,QQ==']) {
    expect(needsExternalImage(src)).toBe(false)
  }
})
