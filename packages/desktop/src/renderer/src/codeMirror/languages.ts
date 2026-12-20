import { css } from '@codemirror/lang-css'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { HighlightStyle, StreamLanguage, LanguageSupport } from '@codemirror/language'
import { c, cpp, csharp, java } from '@codemirror/legacy-modes/mode/clike'
import { go } from '@codemirror/legacy-modes/mode/go'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { rust } from '@codemirror/legacy-modes/mode/rust'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { standardSQL } from '@codemirror/legacy-modes/mode/sql'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { xml } from '@codemirror/legacy-modes/mode/xml'
import { yaml } from '@codemirror/legacy-modes/mode/yaml'
import { isCodeMode, type CodeLanguage } from '@shared/sourceView'
import { simpleMode } from '@codemirror/legacy-modes/mode/simple-mode'
import { Tag, tags } from '@lezer/highlight'
import type { MarkdownConfig } from '@lezer/markdown'

export interface MathMode {
  name: 'markdown-math'
  texMathDollars?: boolean
  texMathGfm?: boolean
  texMathSingleBackslash?: boolean
  texMathDoubleBackslash?: boolean
}

export type EditorMode = CodeLanguage | 'markdown' | 'markdown-math' | MathMode

const inlineMath = Tag.define()
const displayMath = Tag.define()
const inlineMathMark = Tag.define()
const displayMathMark = Tag.define()
const diagramArrow = Tag.define(tags.operator)

const mermaid = StreamLanguage.define({
  ...simpleMode({ start: [
    { regex: /%%.*/, token: 'comment' },
    { regex: /"[^"\r\n]*"|\[[^\]\r\n]*\]|\|[^|\r\n]+\|/, token: 'string' },
    { regex: /(?:--+|==+|-\.+-)[>ox]?|->>?/, token: 'diagramArrow' },
    { regex: /\b(?:flowchart|graph|subgraph|direction|end|classDef|class|style|linkStyle|click|sequenceDiagram|participant|stateDiagram(?:-v2)?|classDiagram|erDiagram|gantt|pie)\b/, token: 'keyword' }
  ] }),
  tokenTable: { diagramArrow }
})

const flowchart = StreamLanguage.define({
  ...simpleMode({ start: [
    {
      regex: /(=>[ \t]*)(start|end|operation|inputoutput|input|output|subroutine|condition|parallel)\b(:[ \t]*)?([^\r\n|]*)/,
      token: ['diagramArrow', 'keyword', 'punctuation', 'string']
    },
    { regex: /([,(][ \t]*)(yes|no|true|false|path[123]|left|right|top|bottom)(?=[ \t]*[,)]|$)/, token: ['bracket', 'atom'] },
    { regex: /(\|)([\w-]+)/, token: ['punctuation', 'atom'] },
    { regex: /=>|->/, token: 'diagramArrow' },
    { regex: /[():,|]/, token: 'bracket' }
  ] }),
  tokenTable: { diagramArrow }
})

const codeSupport = {
  python: python(),
  javascript: javascript(),
  jsx: javascript({ jsx: true }),
  typescript: javascript({ typescript: true }),
  tsx: javascript({ jsx: true, typescript: true }),
  json: json(),
  css: css(),
  yaml: new LanguageSupport(StreamLanguage.define(yaml)),
  toml: new LanguageSupport(StreamLanguage.define(toml)),
  xml: new LanguageSupport(StreamLanguage.define(xml)),
  ini: new LanguageSupport(StreamLanguage.define(properties)),
  shell: new LanguageSupport(StreamLanguage.define(shell)),
  powershell: new LanguageSupport(StreamLanguage.define(powerShell)),
  sql: new LanguageSupport(StreamLanguage.define(standardSQL)),
  c: new LanguageSupport(StreamLanguage.define(c)),
  cpp: new LanguageSupport(StreamLanguage.define(cpp)),
  java: new LanguageSupport(StreamLanguage.define(java)),
  csharp: new LanguageSupport(StreamLanguage.define(csharp)),
  go: new LanguageSupport(StreamLanguage.define(go)),
  rust: new LanguageSupport(StreamLanguage.define(rust))
} satisfies Record<CodeLanguage, LanguageSupport>

const fencedLanguages = new Map([
  ['js', codeSupport.javascript.language],
  ['ts', codeSupport.typescript.language],
  ['jsx', codeSupport.jsx.language],
  ['tsx', codeSupport.tsx.language],
  ['python', codeSupport.python.language],
  ['css', codeSupport.css.language],
  ['json', codeSupport.json.language],
  ['markdown', markdownLanguage],
  ['mermaid', mermaid],
  ['flowchart', flowchart]
])

const aliases = new Map<string, string>([
  ['javascript', 'js'], ['mjs', 'js'], ['cjs', 'js'],
  ['typescript', 'ts'], ['py', 'python'], ['md', 'markdown']
])

export function fencedLanguage(info: string) {
  const language = info.toLowerCase().split(/\s+/, 1)[0]
  return fencedLanguages.get(aliases.get(language) ?? language) ?? null
}

const inlineDollar = /^\$(?!\$)(?=\S)[^$\n]*?[^\s$\\]\$(?!\$|\d)/
const gfmInline = /^\$\x60(?:[^\x60\\\n]|\\.)+\x60\$/
const singleInline = /^\\\((?:[^\\\n]|\\[^)\n])+\\\)/
const doubleInline = /^\\\\\((?:(?!\\\\\))[^\n])+\\\\\)/

function markdownMath(mode: MathMode): MarkdownConfig {
  const { texMathDollars = true, texMathGfm, texMathSingleBackslash, texMathDoubleBackslash } = mode
  const inline = [
    ...(texMathGfm ? [{ regex: gfmInline, marker: 2 }] : []),
    ...(texMathDollars ? [{ regex: inlineDollar, marker: 1 }] : []),
    ...(texMathDoubleBackslash ? [{ regex: doubleInline, marker: 3 }] : []),
    ...(texMathSingleBackslash ? [{ regex: singleInline, marker: 2 }] : [])
  ]
  const display = [
    ...(texMathDollars ? [{ open: '$$', close: '$$' }] : []),
    ...(texMathDoubleBackslash ? [{ open: '\\\\[', close: '\\\\]' }] : []),
    ...(texMathSingleBackslash ? [{ open: '\\[', close: '\\]' }] : [])
  ]

  return {
    defineNodes: [
      { name: 'MathInline' }, { name: 'MathBlock', block: true },
      { name: 'MathInlineText', style: inlineMath }, { name: 'MathBlockText', style: displayMath },
      { name: 'MathInlineMark', style: inlineMathMark }, { name: 'MathBlockMark', style: displayMathMark }
    ],
    parseInline: [{
      name: 'MathInline',
      before: 'Escape',
      parse(context, next, pos) {
        if (next !== 36 && next !== 92) return -1
        const source = context.slice(pos, context.end)
        for (const { regex, marker } of inline) {
          const matched = regex.exec(source)
          if (!matched) continue
          const end = pos + matched[0].length
          return context.addElement(context.elt('MathInline', pos, end, [
            context.elt('MathInlineMark', pos, pos + marker),
            context.elt('MathInlineText', pos + marker, end - marker),
            context.elt('MathInlineMark', end - marker, end)
          ]))
        }
        return -1
      }
    }],
    parseBlock: [{
      name: 'MathBlock',
      before: 'FencedCode',
      parse(context, line) {
        const fence = display.find(item => line.text.startsWith(item.open, line.pos))
        if (!fence) return false
        const start = context.lineStart + line.pos
        const bodyStart = start + fence.open.length
        let end: number
        let searchFrom = line.pos + fence.open.length
        const opening = context.elt('MathBlockMark', start, bodyStart)
        do {
          const closeAt = line.text.indexOf(fence.close, searchFrom)
          if (closeAt >= 0) {
            const close = context.lineStart + closeAt
            const finish = close + fence.close.length
            context.addElement(context.elt('MathBlock', start, finish, [
              opening, context.elt('MathBlockText', bodyStart, close), context.elt('MathBlockMark', close, finish)
            ]))
            context.nextLine()
            return true
          }
          searchFrom = 0
          end = context.lineStart + line.text.length
        } while (context.nextLine())
        context.addElement(context.elt('MathBlock', start, end, [opening, context.elt('MathBlockText', bodyStart, end)]))
        return true
      }
    }]
  }
}

export function editorLanguage(mode: EditorMode) {
  if (isCodeMode(mode)) return codeSupport[mode]
  return markdown({
    base: markdownLanguage,
    addKeymap: false,
    codeLanguages: fencedLanguage,
    extensions: mode === 'markdown' ? [] : markdownMath(typeof mode === 'string' ? { name: mode } : mode)
  })
}

const token = (tag: Tag | Tag[], name: string) => ({ tag, class: name })

// The installed themes and user CSS address token classes by name.
export const editorHighlight = HighlightStyle.define([
  token(tags.comment, 'cm-comment'), token(tags.keyword, 'cm-keyword'),
  token([tags.atom, tags.bool, tags.null], 'cm-atom'), token(tags.number, 'cm-number'),
  token(tags.string, 'cm-string'), token([tags.regexp, tags.escape], 'cm-string-2'),
  token(tags.typeName, 'cm-type'), token(tags.name, 'cm-variable'), token(tags.definition(tags.name), 'cm-def'),
  token(tags.propertyName, 'cm-property'), token(tags.operator, 'cm-operator'),
  token(tags.bracket, 'cm-bracket'), token(tags.punctuation, 'cm-punctuation'), token(tags.tagName, 'cm-tag'),
  token(tags.attributeName, 'cm-attribute'), token(tags.heading, 'cm-header'),
  token(tags.heading1, 'cm-header cm-header-1'), token(tags.heading2, 'cm-header cm-header-2'),
  token(tags.heading3, 'cm-header cm-header-3'), token(tags.heading4, 'cm-header cm-header-4'),
  token(tags.heading5, 'cm-header cm-header-5'), token(tags.heading6, 'cm-header cm-header-6'),
  token(tags.emphasis, 'cm-em'), token(tags.strong, 'cm-strong'), token(tags.strikethrough, 'cm-strikethrough'),
  token(tags.quote, 'cm-quote'), token(tags.link, 'cm-link'), token(tags.url, 'cm-url'),
  token(tags.monospace, 'cm-comment'), token(tags.processingInstruction, 'cm-formatting'),
  token(diagramArrow, 'cm-operator cm-diagram-arrow'),
  token(inlineMath, 'cm-math cm-math-inline'), token(displayMath, 'cm-math cm-math-block'),
  token(inlineMathMark, 'cm-formatting cm-formatting-math cm-formatting-math-inline cm-math-inline'),
  token(displayMathMark, 'cm-formatting cm-formatting-math cm-formatting-math-block cm-math-block')
])
