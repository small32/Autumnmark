import {
  Setting, Brush, MagicStick, Edit, FolderOpened, Document, Picture, VideoCamera, Operation, Refresh
} from '@element-plus/icons-vue'

export const preferenceCategories = [
  { id: 'general', icon: Setting },
  { id: 'appearance', icon: Brush },
  { id: 'theme', icon: MagicStick },
  { id: 'editor', icon: Edit },
  { id: 'files', icon: FolderOpened },
  { id: 'markdown', icon: Document },
  { id: 'images', icon: Picture },
  { id: 'video', icon: VideoCamera },
  { id: 'keybindings', icon: Operation },
  { id: 'updates', icon: Refresh }
] as const
export type PreferenceCategoryId = (typeof preferenceCategories)[number]['id']

export const generalGroups: Partial<Record<PreferenceCategoryId, readonly string[]>> = {
  general: ['language', 'updates', 'versions', 'opening', 'windowOpening', 'navigation'],
  appearance: ['windowAppearance'],
  files: ['save', 'recovery'],
  images: ['pandoc']
}
export const editorGroups: Partial<Record<PreferenceCategoryId, readonly string[]>> = {
  appearance: ['typography'],
  editor: ['layout', 'writing', 'code'],
  files: ['files']
}
