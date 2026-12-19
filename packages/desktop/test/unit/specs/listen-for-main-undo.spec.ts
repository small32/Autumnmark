import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import bus from '@/bus'
import { useListenForMainStore } from '@/store/listenForMain'

const file = { readOnly: false }
vi.mock('@/store/editor', () => ({ useEditorStore: () => ({ currentFile: file }) }))
vi.mock('@/store/layout', () => ({ useLayoutStore: () => ({}) }))
vi.mock('@/store/preferences', () => ({ usePreferencesStore: () => ({}) }))

describe('history command ownership', () => {
  const native = vi.fn(() => false)
  const editor = vi.fn()
  const original = Object.getOwnPropertyDescriptor(document, 'execCommand')

  beforeEach(() => {
    setActivePinia(createPinia())
    file.readOnly = false
    bus.on('undo', editor)
    bus.on('redo', editor)
    Object.defineProperty(document, 'execCommand', { value: native, configurable: true })
  })

  afterEach(() => {
    bus.off('undo', editor)
    bus.off('redo', editor)
    if (original) Object.defineProperty(document, 'execCommand', original)
    else Reflect.deleteProperty(document, 'execCommand')
    document.body.replaceChildren()
    vi.clearAllMocks()
  })

  it.each(['input', 'textarea'])('keeps empty native history in the focused %s', tag => {
    const control = document.createElement(tag)
    document.body.append(control)
    control.focus()
    const store = useListenForMainStore()
    store.EDITOR_EDIT_ACTION('undo')
    file.readOnly = true
    store.EDITOR_EDIT_ACTION('redo')
    expect(native.mock.calls).toEqual([['undo'], ['redo']])
    expect(editor).not.toHaveBeenCalled()
  })

  it.each(['CodeMirror', 'cm-editor'])('preserves %s history routing', className => {
    const wrapper = document.createElement('div')
    wrapper.className = className
    const control = document.createElement('textarea')
    wrapper.append(control)
    document.body.append(wrapper)
    control.focus()
    useListenForMainStore().EDITOR_EDIT_ACTION('undo')
    expect(native).not.toHaveBeenCalled()
    expect(editor).toHaveBeenCalledWith('undo')
  })

  it('preserves image workspace history outside editable fields', () => {
    const dialog = document.createElement('div')
    dialog.className = 'embedded-image-workspace'
    const image = vi.fn()
    dialog.addEventListener('image-history', image)
    const control = document.createElement('input')
    control.type = 'checkbox'
    dialog.append(control)
    document.body.append(dialog)
    control.focus()
    useListenForMainStore().EDITOR_EDIT_ACTION('redo')
    expect(image).toHaveBeenCalledOnce()
    expect(native).not.toHaveBeenCalled()
    expect(editor).not.toHaveBeenCalled()
  })
})
