import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CodeMirror, { type Editor } from '@/codeMirror'
import { getSourceExtraKeys } from '@/codeMirror/keybindings'

const createRange = document.createRange.bind(document)
let editor: Editor | undefined

beforeEach(() => {
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
    getBoundingClientRect: () => new DOMRect(),
    getClientRects: () => [] as unknown as DOMRectList
  }))
})

afterEach(() => {
  editor?.destroy()
  editor = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const createEditor = (isWindows: boolean) => {
  editor = CodeMirror(document.body, {
    value: 'before',
    extraKeys: getSourceExtraKeys(isWindows)
  })
  editor.setValue('after')
  editor.undo()
  return editor
}

const press = (editor: Editor, key: string, shiftKey = false) => {
  editor.getInputField().dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key,
    keyCode: key.toUpperCase().charCodeAt(0),
    ctrlKey: true,
    shiftKey
  }))
}

describe('source mode redo shortcuts (#2183)', () => {
  it('leaves Windows redo to the application command instead of native key bindings', () => {
    const editor = createEditor(true)
    press(editor, 'Z', true)
    expect(editor.getValue()).toBe('before')
    expect(editor.historySize().redo).toBe(1)
    press(editor, 'y')
    expect(editor.getValue()).toBe('before')
    expect(editor.historySize().redo).toBe(1)
    editor.execCommand('redo')
    expect(editor.getValue()).toBe('after')
    expect(editor.historySize().redo).toBe(0)
  })

  it('preserves the Linux Ctrl+Shift+Z binding', () => {
    const editor = createEditor(false)
    press(editor, 'Z', true)
    expect(editor.getValue()).toBe('after')
  })
})
