import { describe, expect, it } from 'vitest'
import { highlightTree } from '@lezer/highlight'
import { editorHighlight, editorLanguage } from '@/codeMirror/languages'

function renderHighlighting(source: string): HTMLElement {
  const output = document.createElement('div')
  const tree = editorLanguage('markdown-math').language.parser.parse(source)
  highlightTree(tree, editorHighlight, (from, to, classes) => {
    const token = document.createElement('span')
    token.className = classes
    token.textContent = source.slice(from, to)
    output.append(token)
  })
  return output
}

describe('diagram highlighting in Markdown source mode', () => {
  it('treats TeX delimiters in Mermaid labels as diagram text', () => {
    const output = renderHighlighting([
      '```mermaid',
      'flowchart LR',
      '%% Example',
      'A[Cost $x$] -->|Approved| B[Done]',
      '```',
      '',
      'Outside $x$'
    ].join('\n'))

    expect(output.querySelector('.cm-keyword')?.textContent).toBe('flowchart')
    expect(output.querySelector('.cm-diagram-arrow')?.textContent).toBe('-->')
    expect(output.querySelector('.cm-string')?.textContent).toBe('[Cost $x$]')
    expect(output.querySelectorAll('.cm-formatting-math')).toHaveLength(2)
  })

  it('highlights Flowchart.js declarations, labels, arrows and branch arguments', () => {
    const output = renderHighlighting([
      '~~~flowchart',
      'check=>condition: Ready?|approved',
      'check(yes, right)->done',
      '~~~'
    ].join('\n'))

    const styledText = (selector: string) =>
      Array.from(output.querySelectorAll(selector), token => token.textContent).join('')

    expect(styledText('.cm-keyword')).toBe('condition')
    expect(styledText('.cm-string')).toBe('Ready?')
    expect(styledText('.cm-diagram-arrow')).toBe('=>->')
    expect(styledText('.cm-atom')).toBe('approvedyesright')
  })
})
