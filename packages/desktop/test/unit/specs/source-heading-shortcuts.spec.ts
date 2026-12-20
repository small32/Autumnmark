import { describe, expect, it, vi } from 'vitest'
import keybindingsDarwin from 'main_renderer/keyboard/keybindingsDarwin'
import keybindingsWindows from 'main_renderer/keyboard/keybindingsWindows'
import {
  applySourceHeadingAction,
  computeSourceHeadingEdit,
  isSourceHeadingAction,
  type SourceHeadingAction,
  type SourceHeadingBounds,
  type SourceHeadingSelection
} from '@/util/sourceHeading'
import type * as CodeMirror from '@/codeMirror'

function applyToText(
  markdown: string,
  selections: readonly SourceHeadingSelection[],
  action: SourceHeadingAction,
  bounds?: SourceHeadingBounds
): { text: string; selections: SourceHeadingSelection[] } | null {
  const plan = computeSourceHeadingEdit(markdown, selections, action, bounds)
  if (!plan) return null

  const lines = markdown.split('\n')
  const indexOf = (pos: CodeMirror.Position): number =>
    lines.slice(0, pos.line).reduce((acc, line) => acc + line.length + 1, pos.ch)

  let text = markdown
  for (const change of plan.changes) {
    const start = indexOf(change.from)
    const end = indexOf(change.to)
    text = text.slice(0, start) + change.text + text.slice(end)
  }
  return { text, selections: plan.selections }
}

const caret = (line: number, ch: number): SourceHeadingSelection[] => [
  { anchor: { line, ch }, head: { line, ch } }
]

describe('default heading and tab number keybindings', () => {
  it('binds Ctrl+1..6 to headings, Ctrl+0 to paragraph, and unbinds numbered tab switches on Windows', () => {
    for (let level = 1; level <= 6; level++) {
      expect(keybindingsWindows.get(`paragraph.heading-${level}`)).toBe(`Ctrl+${level}`)
    }
    expect(keybindingsWindows.get('paragraph.paragraph')).toBe('Ctrl+0')

    const tabIds = [
      'tabs.switchToFirst',
      'tabs.switchToSecond',
      'tabs.switchToThird',
      'tabs.switchToFourth',
      'tabs.switchToFifth',
      'tabs.switchToSixth',
      'tabs.switchToSeventh',
      'tabs.switchToEighth',
      'tabs.switchToNinth',
      'tabs.switchToTenth'
    ]
    for (const id of tabIds) {
      expect(keybindingsWindows.get(id)).toBe('')
    }
  })

  it('keeps Command+1..6/0 for headings and Ctrl+1..0 for tab switching on macOS', () => {
    for (let level = 1; level <= 6; level++) {
      expect(keybindingsDarwin.get(`paragraph.heading-${level}`)).toBe(`Command+${level}`)
    }
    expect(keybindingsDarwin.get('paragraph.paragraph')).toBe('Command+0')
    expect(keybindingsDarwin.get('tabs.switchToFirst')).toBe('Ctrl+1')
    expect(keybindingsDarwin.get('tabs.switchToTenth')).toBe('Ctrl+0')
  })
})

describe('source code mode heading shortcuts', () => {
  it('recognizes only heading and paragraph actions', () => {
    expect(isSourceHeadingAction('heading 1')).toBe(true)
    expect(isSourceHeadingAction('heading 6')).toBe(true)
    expect(isSourceHeadingAction('paragraph')).toBe(true)
    expect(isSourceHeadingAction('upgrade heading')).toBe(true)
    expect(isSourceHeadingAction('degrade heading')).toBe(true)
    expect(isSourceHeadingAction('heading 7')).toBe(false)
    expect(isSourceHeadingAction('table')).toBe(false)
    expect(isSourceHeadingAction(null)).toBe(false)
  })

  it('creates a heading on an empty line or a blank line between paragraphs', () => {
    const empty = applyToText('', caret(0, 0), 'heading 1')
    expect(empty).toEqual({
      text: '# ',
      selections: caret(0, 2)
    })

    const between = applyToText('First\n\nSecond', caret(1, 0), 'heading 3')
    expect(between).toEqual({
      text: 'First\n### \nSecond',
      selections: caret(1, 4)
    })

    const whitespaceOnly = applyToText('   ', caret(0, 3), 'heading 2')
    expect(whitespaceOnly).toEqual({
      text: '## ',
      selections: caret(0, 3)
    })
  })

  it('converts paragraphs, changes heading levels, and toggles off on repeat press while preserving cursor', () => {
    const toH2 = applyToText('hello world', caret(0, 6), 'heading 2')
    expect(toH2).toEqual({
      text: '## hello world',
      selections: caret(0, 9)
    })

    const toH4 = applyToText('## hello world', caret(0, 9), 'heading 4')
    expect(toH4).toEqual({
      text: '#### hello world',
      selections: caret(0, 11)
    })

    const toggledOff = applyToText('## hello world', caret(0, 9), 'heading 2')
    expect(toggledOff).toEqual({
      text: 'hello world',
      selections: caret(0, 6)
    })

    const emptyToggledOff = applyToText('## ', caret(0, 3), 'heading 2')
    expect(emptyToggledOff).toEqual({
      text: '',
      selections: caret(0, 0)
    })

    const rangeKept = applyToText(
      'hello world',
      [{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 5 } }],
      'heading 1'
    )
    expect(rangeKept).toEqual({
      text: '# hello world',
      selections: [{ anchor: { line: 0, ch: 2 }, head: { line: 0, ch: 7 } }]
    })
  })

  it('converts headings back to paragraph and supports upgrade/degrade semantics matching Muya', () => {
    expect(applyToText('### Title', caret(0, 5), 'paragraph')).toEqual({
      text: 'Title',
      selections: caret(0, 1)
    })
    expect(applyToText('Plain text', caret(0, 2), 'paragraph')).toBeNull()

    expect(applyToText('Plain', caret(0, 5), 'upgrade heading')).toEqual({
      text: '###### Plain',
      selections: caret(0, 12)
    })
    expect(applyToText('## Two', caret(0, 4), 'upgrade heading')).toEqual({
      text: '# Two',
      selections: caret(0, 3)
    })
    expect(applyToText('# One', caret(0, 3), 'upgrade heading')).toBeNull()

    expect(applyToText('# One', caret(0, 3), 'degrade heading')).toEqual({
      text: '## One',
      selections: caret(0, 4)
    })
    expect(applyToText('###### Six', caret(0, 8), 'degrade heading')).toEqual({
      text: 'Six',
      selections: caret(0, 1)
    })
    expect(applyToText('Plain', caret(0, 2), 'degrade heading')).toBeNull()
  })

  it('treats hashtags and 7+ hashes as plain text rather than headings', () => {
    expect(applyToText('#hashtag', caret(0, 2), 'heading 2')).toEqual({
      text: '## #hashtag',
      selections: caret(0, 5)
    })
    expect(applyToText('####### seven', caret(0, 8), 'heading 1')).toEqual({
      text: '# ####### seven',
      selections: caret(0, 10)
    })
  })

  it('preserves blockquote prefixes when toggling headings', () => {
    expect(applyToText('> quote', caret(0, 4), 'heading 2')).toEqual({
      text: '> ## quote',
      selections: caret(0, 7)
    })
    expect(applyToText('> ## quote', caret(0, 7), 'heading 2')).toEqual({
      text: '> quote',
      selections: caret(0, 4)
    })
    expect(applyToText('>', caret(0, 1), 'heading 1')).toEqual({
      text: '> # ',
      selections: caret(0, 4)
    })
  })

  it('converts and removes underlines for setext headings', () => {
    expect(applyToText('Title\n===\nBody', caret(0, 2), 'heading 2')).toEqual({
      text: '## Title\nBody',
      selections: caret(0, 5)
    })
    expect(applyToText('Title\n===\nBody', caret(0, 2), 'heading 1')).toEqual({
      text: 'Title\nBody',
      selections: caret(0, 2)
    })
    expect(applyToText('Title\n---\nBody', caret(1, 1), 'upgrade heading')).toEqual({
      text: '# Title\nBody',
      selections: caret(0, 7)
    })
  })

  it('skips lines inside fenced code blocks and front matter', () => {
    const fenced = '```js\nconst a = 1\n```\nAfter'
    expect(computeSourceHeadingEdit(fenced, caret(1, 0), 'heading 1')).toBeNull()
    expect(computeSourceHeadingEdit(fenced, caret(0, 0), 'heading 1')).toBeNull()
    expect(applyToText(fenced, caret(3, 0), 'heading 2')).toEqual({
      text: '```js\nconst a = 1\n```\n## After',
      selections: caret(3, 3)
    })

    const frontMatter = '---\ntitle: Test\n---\nBody'
    expect(computeSourceHeadingEdit(frontMatter, caret(1, 0), 'heading 1')).toBeNull()
    expect(applyToText(frontMatter, caret(3, 0), 'heading 1')).toEqual({
      text: '---\ntitle: Test\n---\n# Body',
      selections: caret(3, 2)
    })

    // Partial large-file viewport: prefix carries open fence; startsDocument=false disables front matter.
    expect(
      computeSourceHeadingEdit('code line\n```\nHeading', caret(0, 0), 'heading 1', {
        startsDocument: false,
        prefix: '```ts\n'
      })
    ).toBeNull()
    expect(
      applyToText('code line\n```\nHeading', caret(2, 0), 'heading 1', {
        startsDocument: false,
        prefix: '```ts\n'
      })
    ).toEqual({
      text: 'code line\n```\n# Heading',
      selections: caret(2, 2)
    })
  })

  it('handles multi-line selections while skipping blank separator lines and trailing col-0 lines', () => {
    const doc = 'One\n\nTwo\nThree'
    const result = applyToText(
      doc,
      [{ anchor: { line: 0, ch: 0 }, head: { line: 3, ch: 0 } }],
      'heading 2'
    )
    expect(result).toEqual({
      text: '## One\n\n## Two\nThree',
      selections: [{ anchor: { line: 0, ch: 3 }, head: { line: 3, ch: 0 } }]
    })
  })

  it('applies batched edits through CodeMirror operation and restores focus', () => {
    const replaceRange = vi.fn()
    const setSelections = vi.fn()
    const focus = vi.fn()
    const operation = vi.fn((fn: () => void) => fn())
    const cm = {
      getValue: () => 'hello',
      listSelections: () => caret(0, 5),
      operation,
      replaceRange,
      setSelections,
      focus
    } as unknown as CodeMirror.Editor

    applySourceHeadingAction(cm, 'heading 3')

    expect(operation).toHaveBeenCalledTimes(1)
    expect(replaceRange).toHaveBeenCalledWith('### ', { line: 0, ch: 0 }, { line: 0, ch: 0 }, 'paragraph')
    expect(setSelections).toHaveBeenCalledWith(caret(0, 9))
    expect(focus).toHaveBeenCalledTimes(1)
  })
})