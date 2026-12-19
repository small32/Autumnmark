import { defineStore } from 'pinia'
import bus from '../bus'
import { useEditorStore } from './editor'
import { useLayoutStore } from './layout'
import { usePreferencesStore } from './preferences'

const nonTextInputTypes = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'
])

function isEditableTextControl(element: Element | null): boolean {
  if (!element || element.closest('.CodeMirror, .cm-editor')) return false
  if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)) return false
  return !element.matches(':disabled') && !element.readOnly && !nonTextInputTypes.has(element.type)
}

export const useListenForMainStore = defineStore('listenForMain', () => {
  let stopEditListener: (() => void) | undefined
  function EDITOR_EDIT_ACTION(type: string): void {
    const file = useEditorStore().currentFile
    if (type === 'undo' || type === 'redo') {
      // An empty input history must never fall through to the underlying document.
      if (isEditableTextControl(document.activeElement)) {
        document.execCommand(type)
        return
      }
      const imageDialog = document.querySelector('.embedded-image-workspace')
      if (imageDialog) {
        imageDialog.dispatchEvent(new CustomEvent('image-history', { detail: type }))
        return
      }
    }
    if (
      file?.readOnly &&
      !['copy', 'copyAlternateNewlines', 'copyAsRich', 'copyAsHtml', 'selectAll', 'findInFolder'].includes(type)
    )
      return
    const layoutStore = useLayoutStore()
    if (type === 'findInFolder') {
      layoutStore.SET_LAYOUT({
        rightColumn: 'search',
        showSideBar: true
      })
    }
    bus.emit(type, type)
  }

  function LISTEN_FOR_EDIT(): () => void {
    // App remounts during HMR must not multiply commands from one IPC event.
    stopEditListener?.()
    const stopIpc = window.electron.ipcRenderer.on('mt::editor-edit-action', (_e, type) => {
      EDITOR_EDIT_ACTION(type as string)
    })
    const onEditAction = (type: unknown) => EDITOR_EDIT_ACTION(type as string)
    bus.on('mt::editor-edit-action', onEditAction)
    const stop = () => {
      stopIpc()
      bus.off('mt::editor-edit-action', onEditAction)
      if (stopEditListener === stop) stopEditListener = undefined
    }
    stopEditListener = stop
    return stop
  }

  function LISTEN_FOR_SHOW_DIALOG(): void {
    window.electron.ipcRenderer.on('mt::about-dialog', () => {
      bus.emit('aboutDialog')
    })
    window.electron.ipcRenderer.on('mt::show-export-dialog', (_e, type) => {
      bus.emit('showExportDialog', type)
    })
  }

  function LISTEN_FOR_VIEW(): () => void {
    const preferences = usePreferencesStore()
    const toggle = (name: unknown): void => {
      if (name !== 'sourceCode' && name !== 'typewriter' && name !== 'focus') return
      if (name === 'sourceCode' && preferences.editorLayout === 'split') return
      const file = useEditorStore().currentFile
      if (!file?.readOnly && !file?.modeChanging) {
        preferences[name] = !preferences[name]
      }
      preferences.DISPATCH_EDITOR_VIEW_STATE({ [name]: preferences[name] })
    }
    const ipc = window.electron.ipcRenderer
    const stopPalette = ipc.on('mt::show-command-palette', () => bus.emit('show-command-palette'))
    const stopToggle = ipc.on('mt::toggle-view-mode-entry', (_event, name) => toggle(name))
    bus.on('view:toggle-view-entry', toggle)
    return () => {
      stopPalette()
      stopToggle()
      bus.off('view:toggle-view-entry', toggle)
    }
  }

  /** Main asked for the document to convert; reply from the editor store. */
  function LISTEN_FOR_PANDOC_EXPORT(): void {
    window.electron.ipcRenderer.on('mt::export-with-pandoc', (_e, target) => {
      void useEditorStore().EXPORT_PANDOC(target as string)
    })
  }

  function LISTEN_FOR_PARAGRAPH_INLINE_STYLE(): void {
    window.electron.ipcRenderer.on('mt::editor-paragraph-action', (_e, { type }) => {
      bus.emit('paragraph', type)
    })
    window.electron.ipcRenderer.on('mt::editor-format-action', (_e, { type }) => {
      bus.emit('format', type)
    })
  }

  return {
    EDITOR_EDIT_ACTION,
    LISTEN_FOR_EDIT,
    LISTEN_FOR_VIEW,
    LISTEN_FOR_SHOW_DIALOG,
    LISTEN_FOR_PANDOC_EXPORT,
    LISTEN_FOR_PARAGRAPH_INLINE_STYLE
  }
})
