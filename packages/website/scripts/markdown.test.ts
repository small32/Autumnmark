import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { readDoc, renderMarkdown } from '../src/lib/markdown'
import { search, type IndexedPage } from '../src/lib/docs-search'

test('renders the page title without its permalink and retains links in the lead', async () => {
  const file = 'end-user/INSTALLATION.md'
  const { title, html } = await renderMarkdown(await readDoc(file), file)
  assert.equal(title, 'Installation')
  assert.match(html, /<p class="art-lead">[^\n]*<a href="https:\/\/github\.com\/small32\/Autumnmark\/releases\/latest" class="link">GitHub releases<\/a>/)
  assert.match(html, /autumnmark-win-x64-/)
  assert.match(html, /autumnmark-mac-arm64-/)
  assert.doesNotMatch(html, /marktext\/marktext|autumnmark-win-arm64-|autumnmark-mac-x64-/)
})

test('keeps GFM footnote references and backlinks connected after sanitizing IDs', async () => {
  const { html } = await renderMarkdown('Text[^first] and more[^first].\n\n[^first]: A note.', 'README.md')
  for (const [, fragment] of html.matchAll(/href="#([^"]+)"[^>]*data-footnote-(?:ref|backref)/g)) {
    assert.ok(html.includes(`id="${fragment}"`), fragment)
  }
  assert.equal((html.match(/href="#[^"]+"[^>]*data-footnote-(?:ref|backref)/g) ?? []).length, 4)
})

test('preserves site-root links and rewrites relative document and asset paths with their suffixes', async () => {
  const input = '[Root](/docs/assets/focus.gif) [Remote](//example.com/image.png) [Asset](../assets/focus.gif?version=2#frame) [Doc](FAQ.md?ref=install#what-are-the-supported-platforms)'
  const { html } = await renderMarkdown(input, 'end-user/INSTALLATION.md')
  for (const href of [
    '/docs/assets/focus.gif',
    '//example.com/image.png',
    '/docs/assets/focus.gif?version=2#frame',
    '/docs/faq?ref=install#what-are-the-supported-platforms'
  ]) {
    assert.ok(html.includes(`href="${href}"`), href)
  }
})

test('finds body matches near the end of long documents in the shipped search index', async () => {
  const index = await readFile(new URL('../public/docs-index.json', import.meta.url), 'utf8')
  const hits = search('French translation', JSON.parse(index) as IndexedPage[])
  assert.ok(hits.some(hit => hit.page.slug === 'changelog' && hit.snippetHtml?.includes('<mark>French</mark> translation')))
})

test('finds command-line flags and Markdown attributes written as inline code', async () => {
  const raw = await readFile(new URL('../public/docs-index.json', import.meta.url), 'utf8')
  const index = JSON.parse(raw) as IndexedPage[]
  assert.ok(search('--user-data-dir', index).some(hit => hit.page.slug === 'portable'))
  assert.ok(search('max-lines', index).some(hit => hit.page.slug === 'markdown-syntax'))
})

test('renders emoji prose without rewriting code or unknown shortcodes', async () => {
  const { html } = await renderMarkdown(':heart_eyes: :smile: :joy: :not_an_emoji:\n\n`:smile:`\n\n```text\n:joy:\n```', 'end-user/MARKDOWN_SYNTAX.md')
  assert.match(html, /😍 😄 😂 :not_an_emoji:/)
  assert.match(html, /<code[^>]*class="inline">(?:(?!<\/code>)[\s\S])*:smile:/)
  assert.match(html, /data-copy=":joy:/)
})

test('preserves keyboard markup while sanitizing unsafe HTML', async () => {
  const { html } = await renderMarkdown('Press <kbd onclick="alert(1)">Ctrl</kbd>+<kbd>C</kbd><script>alert(1)</script>', 'end-user/MARKDOWN_SYNTAX.md')
  assert.match(html, /<kbd>Ctrl<\/kbd>\+<kbd>C<\/kbd>/)
  assert.doesNotMatch(html, /onclick|<script/)
})

test('preserves the highlight example while removing unsafe attributes', async () => {
  const { html } = await renderMarkdown('<mark onclick="alert(1)">Highlight this text.</mark>', 'end-user/MARKDOWN_SYNTAX.md')
  assert.match(html, /<mark>Highlight this text\.<\/mark>/)
  assert.doesNotMatch(html, /onclick/)
})

test('prepares all documented diagrams and keeps copyable source', async () => {
  const { html } = await renderMarkdown(await readDoc('end-user/MARKDOWN_SYNTAX.md'), 'end-user/MARKDOWN_SYNTAX.md')
  assert.equal((html.match(/class="diagram-preview"/g) ?? []).length, 9)
  assert.equal((html.match(/<summary>Diagram source<\/summary>/g) ?? []).length, 9)
  for (const language of ['mermaid', 'vega-lite', 'flowchart', 'sequence', 'plantuml']) {
    assert.ok(html.includes(`data-diagram-language="${language}"`))
  }
  for (const syntax of ['graph TD;', 'sequenceDiagram', 'gantt', 'classDiagram']) {
    assert.ok(html.includes(`data-diagram-source="${syntax}`))
    assert.ok(html.includes(`data-copy="${syntax}`))
  }
})
