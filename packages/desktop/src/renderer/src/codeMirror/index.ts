import { Editor, Doc, type EditorOptions } from './editor'
import './index.css'

export { cmpPos, Doc, Editor, TextMarker } from './editor'
export type { EditorChange, EditorChangeCancellable, EditorOptions, Position } from './editor'

function fromTextArea(textarea: HTMLTextAreaElement, options: EditorOptions = {}) {
  const parent = document.createElement('div')
  parent.className = 'code-editor-host'
  textarea.after(parent)
  textarea.hidden = true
  const editor = new Editor(parent, { value: textarea.value, ...options })
  return Object.assign(editor, {
    toTextArea() {
      textarea.value = editor.getValue()
      editor.destroy()
      parent.remove()
      textarea.hidden = false
    }
  })
}

export type EditorFromTextArea = ReturnType<typeof fromTextArea>

const createEditor = (element: HTMLElement, options?: EditorOptions) => new Editor(element, options)
const codeMirror = Object.assign(createEditor, { Doc, fromTextArea })

export function prewarmSourceEditor(fontFamily: string, fontSize: number): void {
  // Measuring with fallback glyphs forces a second layout when the bundled fonts arrive.
  for (const weight of ['normal', 'bold']) {
    void document.fonts.load(`${weight} ${fontSize}px ${fontFamily}`).catch(() => {})
  }
  // Exercise the Markdown parser and view plugins without touching the active document or selection.
  const editor = new Editor(document.createElement('div'), {
    mode: 'markdown-math',
    value: '# Heading\n\n**Text**',
    lineWrapping: true,
    lineNumbers: true,
    styleActiveLine: true
  })
  editor.destroy()
}

export const setCursorAtFirstLine = (editor: Editor): void => {
  editor.focus()
  editor.setCursor(0, 0)
}

export const setTextDirection = (editor: Editor, direction: string): void => editor.setOption('direction', direction)

export default codeMirror
