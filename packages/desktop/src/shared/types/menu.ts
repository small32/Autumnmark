// Menu template shapes used across main↔renderer. Mirrors the Electron
// MenuItemConstructorOptions surface narrowly enough for our use without
// pulling Electron types into renderer-only consumers.

export interface MenuTemplateItem {
  id?: string
  label?: string
  type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  accelerator?: string
  enabled?: boolean
  visible?: boolean
  checked?: boolean
  role?: string
  click?: string
  submenu?: MenuTemplateItem[]
  // Open shape — main-side menu builder occasionally tucks extra metadata in.
  [key: string]: unknown
}

export type MenuTemplate = MenuTemplateItem[]

export interface MenuPopupPosition {
  x: number
  y: number
}

export interface ContextMenuPopupOptions extends MenuPopupPosition {
  editor?: {
    selectionText: string
    spellcheckerEnabled: boolean
    copyParagraphNewlines?: 'double' | 'single'
  }
}

export interface ApplicationMenuCategory {
  index: number
  label: string
  enabled: boolean
}

export interface ApplicationMenuEntry {
  command: number
  label: string
  type: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  enabled: boolean
  checked: boolean
  accelerator?: string
  children?: ApplicationMenuEntry[]
}

export interface ApplicationMenuSnapshot {
  serial: number
  categories: Array<{ index: number; items: ApplicationMenuEntry[] }>
}
