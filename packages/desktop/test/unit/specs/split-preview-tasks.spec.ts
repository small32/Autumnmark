import { expect, it, vi } from 'vitest'
import { getMarkdownToStateOptions, parseMarkdownWithSourceOffsets } from '@muyajs/core/state/markdownToState'
import CodeMirror from '@/codeMirror'
import { splitTaskChanges, type SplitTaskRequest } from '@/components/editorWithTabs/splitTasks'
import schema from '@shared/preferences/schema.json'

function request(markdown: string, path: number[], prefix = ''): SplitTaskRequest {
  const options = getMarkdownToStateOptions({})
  const { state, offsets } = parseMarkdownWithSourceOffsets(prefix + markdown, options)
  return {
    documentId: 'note', paneId: 'pane-1', markdown, prefix, offsets, options,
    target: { path, checked: false }, root: state[path[0]], startsDocument: !prefix, endsDocument: true
  }
}

it('enables preview task toggles by default', () => {
  expect(schema.splitPreviewTaskToggle.default).toBe(true)
})

it('matches the rendered snapshot using the source newline policy and rejects stale edits', () => {
  const source = '# Title\n\n- [ ] same\n- [ ] same'
  const snapshot = request(source.replaceAll('\n', '\r\n') + '\r\n', [1, 1])
  const from = source.lastIndexOf('[ ]') + 1
  expect(splitTaskChanges(snapshot, source, 1, false)).toEqual([{ from, to: from + 1, insert: 'x' }])
  expect(splitTaskChanges(snapshot, 'x' + source, 1, false)).toBeUndefined()
  expect(splitTaskChanges(snapshot, source.replace('same', 'name'), 1, true)).toBeUndefined()
  expect(splitTaskChanges({ ...snapshot, revision: 1 }, source, 1, false)).toBeUndefined()
})

it('maps a mixed list run to its own source span and rejects inconsistent offsets', () => {
  const source = '1. ordinary\n2. [ ] same\n3. [X] same\n4. ordinary\n'
  const snapshot = request(source, [1, 0])
  const from = source.indexOf('[ ]') + 1
  expect(splitTaskChanges(snapshot, source, 2, false)).toEqual([{ from, to: from + 1, insert: 'x' }])
  expect(splitTaskChanges({ ...snapshot, offsets: [0, null] }, source, 2, false)).toBeUndefined()
})

it('never edits a synthetic parent or cascades through clipped task lists', () => {
  const source = '  - [ ] child'
  const snapshot = request(source, [0, 0, 1, 0], '- [ ] parent\n')
  expect(splitTaskChanges(snapshot, source, 2, false)).toEqual([{ from: 5, to: 6, insert: 'x' }])
  expect(splitTaskChanges(snapshot, source, 2, true)).toBe('partial')
  expect(splitTaskChanges(request(source, [0, 0], snapshot.prefix), source, 2, false)).toBeUndefined()
  const tail = request('- [ ] start\n  - [ ] nested', [0, 0])
  tail.endsDocument = false
  expect(splitTaskChanges(tail, tail.markdown, 2, true)).toBe('partial')
})

it('isolates a parent and its children from adjacent typing in CodeMirror history', () => {
  const source = '- [ ] parent\n  - [ ] one\n  - [ ] two'
  const cm = CodeMirror(document.body, { value: source })
  try {
    cm.replaceRange('!', cm.posFromIndex(source.length))
    const current = cm.getValue()
    const changes = splitTaskChanges(request(current, [0, 0]), current, 2, true)
    if (!changes || changes === 'partial') throw new Error('Expected a complete task list')
    const listener = vi.fn()
    cm.on('changes', listener)
    cm.replaceRanges(changes, 'preview-task')
    expect(listener).toHaveBeenCalledTimes(1)
    const checked = current.replaceAll('[ ]', '[x]')
    expect(cm.getValue()).toBe(checked)
    cm.replaceRange('?', cm.posFromIndex(checked.length))
    cm.undo()
    expect(cm.getValue()).toBe(checked)
    cm.undo()
    expect(cm.getValue()).toBe(current)
    cm.execCommand('redo')
    expect(cm.getValue()).toBe(checked)
  } finally {
    cm.destroy()
    document.body.replaceChildren()
  }
})
