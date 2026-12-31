// @vitest-environment happy-dom

import type Content from '../../block/base/content';
import type { Muya } from '../../muya';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya as MuyaClass } from '../../muya';
import { SelectionDirection } from '../../selection/types';

// muyajs `pasteCtrl` MERGE semantics ported into @muyajs/core: pasting a
// paragraph into a non-empty text block merges its first paragraph inline
// (head + pasted + tail) instead of inserting it as a separate block below;
// the trailing text of the anchor is sewn onto the last pasted block; a
// multi-line paragraph pasted into a heading keeps only its first line in the
// heading; a same-type list pasted into a list item merges into that list.

vi.mock('../../utils/prism/index', () => ({
    default: {},
    walkTokens: () => null,
    loadedLanguages: new Set(),
    transformAliasToOrigin: (s: string) => s,
    languageTitle: (s: string) => s,
    loadLanguage: async () => [],
    search: () => [],
}));

// normalizePastedHTML uses DOMPurify which needs a richer DOM than happy-dom
// gives; we only paste plain-text markdown here, so pass the html through.
vi.mock('../../utils/paste', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../utils/paste')>();
    return { ...actual, normalizePastedHTML: async (html: string) => html };
});

const bootedHosts: HTMLElement[] = [];
let hadVersion = false;
let originalVersion: string | undefined;

beforeEach(() => {
    hadVersion = 'MUYA_VERSION' in window;
    originalVersion = window.MUYA_VERSION;
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (bootedHosts.length)
        bootedHosts.pop()!.remove();
    if (hadVersion)
        window.MUYA_VERSION = originalVersion as string;
    else
        delete (window as Partial<Window>).MUYA_VERSION;
});

function bootMuya(markdown: string): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new MuyaClass(host, { markdown } as ConstructorParameters<typeof MuyaClass>[1]);
    muya.init();
    bootedHosts.push(muya.domNode);
    return muya;
}

function contentBlocks(muya: Muya): Content[] {
    const out: Content[] = [];
    let c: Content | null = muya.editor.scrollPage!.firstContentInDescendant();
    while (c) {
        out.push(c);
        c = c.nextContentInContext() ?? null;
    }
    return out;
}

function stubSelection(muya: Muya, block: Content, start: number, end: number) {
    const path = block.path;
    muya.editor.selection.getTextSelection = () => ({
        anchor: { offset: start, block, path },
        focus: { offset: end, block, path },
        isCollapsed: start === end,
        isSelectionInSameBlock: true,
        direction: SelectionDirection.FORWARD,

    });
}

function pasteEvent(text: string) {
    return {
        preventDefault() {},
        stopPropagation() {},
        clipboardData: {
            getData: (t: string) => (t === 'text/plain' ? text : ''),
            files: [],
            items: [],
        },
    } as unknown as ClipboardEvent;
}

async function paste(muya: Muya, block: Content, start: number, end: number, text: string): Promise<string> {
    stubSelection(muya, block, start, end);
    await muya.editor.clipboard.pasteHandler(pasteEvent(text), text, '');
    await new Promise(r => setTimeout(r, 40));
    return muya.getMarkdown();
}

describe('paste — paragraph merges inline into a non-empty text block (A3)', () => {
    it('pasting a paragraph at the cursor merges it into the paragraph', async () => {
        const muya = bootMuya('foobar\n');
        const block = contentBlocks(muya)[0];
        expect(await paste(muya, block, 3, 3, 'hello')).toBe('foohellobar\n');
    });

    it('pasting over a selection replaces it inline (A4)', async () => {
        const muya = bootMuya('foobar\n');
        const block = contentBlocks(muya)[0];
        expect(await paste(muya, block, 3, 5, 'X')).toBe('fooXr\n');
    });

    it('pasting multiple paragraphs merges the first and sews the tail onto the last', async () => {
        const muya = bootMuya('foobar\n');
        const block = contentBlocks(muya)[0];
        expect(await paste(muya, block, 3, 3, 'one\n\ntwo')).toBe('fooone\n\ntwobar\n');
    });
});

describe('paste — standalone blocks keep the original paragraph tail separate', () => {
    it.each([
        ['```\n<span>text</span>\n```', ''],
        ['<span>text</span>', '<pre><code>&lt;span&gt;text&lt;/span&gt;</code></pre>'],
    ])('preserves prose after replacing a selection with %s', async (text, html) => {
        const muya = bootMuya('beforeSELECTafter\nnext line\n');
        stubSelection(muya, contentBlocks(muya)[0], 6, 12);
        await muya.editor.clipboard.pasteHandler(pasteEvent(text), text, html);
        expect(muya.getMarkdown()).toBe('before\n\n```\n<span>text</span>\n```\n\nafter\nnext line\n');
    });

    it.each([
        '---',
        '$$\nx\n$$',
        '```mermaid\ngraph TD\n```',
        '> ```\n> code\n> ```',
    ])('keeps prose outside %s', async (text) => {
        const muya = bootMuya('beforeafter\n');
        const md = await paste(muya, contentBlocks(muya)[0], 6, 6, text);
        expect(md).toBe(`before\n\n${text}\n\nafter\n`);
    });

    it('preserves the first paragraph after pasted frontmatter', async () => {
        const muya = bootMuya('after\n');
        const md = await paste(muya, contentBlocks(muya)[0], 0, 0, '---\na: b\n---\n');
        expect(md).toBe('---\na: b\n---\n\nafter\n');
    });

    it('does not add an empty paragraph when the caret is at the end', async () => {
        const muya = bootMuya('before\n');
        await paste(muya, contentBlocks(muya)[0], 6, 6, '```\ncode\n```');
        expect(muya.editor.scrollPage!.length()).toBe(2);
    });
});

describe('paste — same-line display math (#4904)', () => {
    it('renders pasted double-dollar math without rewriting its markdown', async () => {
        const source = '$$ E=MC^2 $$';
        const muya = bootMuya('');
        const block = contentBlocks(muya)[0];

        expect(await paste(muya, block, 0, 0, source)).toBe(`${source}\n`);
        expect(muya.domNode.querySelector('.katex-display')).not.toBeNull();
    });
});

describe('paste — multi-line paragraph into a heading keeps only the first line (A6)', () => {
    it.each([
        ['one\n\ntwo', '## titleone ###\n\ntwo rest\n'],
        ['# one\n\ntwo', '## titleone ###\n\ntwo rest\n'],
        ['- one\n\ntwo', '## title ###\n\n- one\n\ntwo rest\n'],
        ['# one', '## titleone rest ###\n'],
    ])('keeps the closing marker on the heading when pasting %j', async (pasted, expected) => {
        const muya = bootMuya('## title rest ###\n');
        expect(await paste(muya, contentBlocks(muya)[0], 8, 8, pasted)).toBe(expected);
    });

    it('only the first soft-line lands in the heading, the rest become a paragraph', async () => {
        const muya = bootMuya('# Title\n');
        const block = contentBlocks(muya)[0]; // atx-heading content, text '# Title'
        expect(await paste(muya, block, block.text.length, block.text.length, 'a\nb\nc')).toBe(
            '# Titlea\n\nb\nc\n',
        );
    });

    it('pasting multiple paragraphs mid-heading sews the heading tail after the paste', async () => {
        const muya = bootMuya('# hello world\n');
        const block = contentBlocks(muya)[0]; // '# hello world'
        // cursor between 'hello ' and 'world' (offset 8); 'world' must trail the
        // whole paste, not stay in the heading.
        expect(await paste(muya, block, 8, 8, 'A\n\nB')).toBe('# hello A\n\nBworld\n');
    });

    it('pasting a single paragraph mid-heading keeps it on the heading line', async () => {
        const muya = bootMuya('# hello world\n');
        const block = contentBlocks(muya)[0];
        expect(await paste(muya, block, 8, 8, 'A')).toBe('# hello Aworld\n');
    });

    it('a multi-line paragraph pasted into a SETEXT heading stays one block (only atx splits)', async () => {
        const muya = bootMuya('Title\n===\n');
        const block = contentBlocks(muya)[0]; // setext-heading content 'Title'
        const md = await paste(muya, block, block.text.length, block.text.length, 'aaa\nbbb');
        // muyajs keeps the whole paragraph inside the setext heading — one block.
        expect(muya.editor.scrollPage!.length()).toBe(1);
        expect(md).toContain('Titleaaa');
        expect(md).toContain('bbb');
    });
});

describe('paste — NEWLINE into an emptied non-paragraph wrapper (muyajs removeBlock parity)', () => {
    it('keeps the entire heading text after a separator pasted at offset zero', async () => {
        const muya = bootMuya('# heading\n');
        const block = contentBlocks(muya)[0];
        expect(await paste(muya, block, 0, 0, '---')).toBe('---\n\n# heading\n');
        expect(muya.editor.scrollPage!.length()).toBe(2);
    });

    it('removes an entirely replaced heading without leaving an empty block', async () => {
        const muya = bootMuya('# heading\n');
        const block = contentBlocks(muya)[0];
        expect(await paste(muya, block, 0, block.text.length, '---')).toBe('---\n');
        expect(muya.editor.scrollPage!.length()).toBe(1);
    });
});

// marktext #3848: pasting a URL (which the clipboard delivers as a smart-link
// `[Title](url)`) inside an existing link's parentheses `[text](|)` produced a
// nested `[text]([Title](url))`. When the caret is in a link destination, a
// pasted whole markdown link should contribute only its URL.
describe('paste — markdown link into a link destination uses only the URL (#3848)', () => {
    it('pasting `[title](url)` inside `[text](|)` yields `[text](url)`, not a nested link', async () => {
        const muya = bootMuya('[my text]()\n');
        const block = contentBlocks(muya)[0];
        // caret between the parentheses of `[my text]()` (offset 10)
        const md = await paste(muya, block, 10, 10, '[Some Page Title](https://example.com/page)');
        expect(md).toBe('[my text](https://example.com/page)\n');
    });
});

describe('paste — inline HTML tags stay inline and block HTML preserves trailing prose', () => {
    it('merges a multi-line <span> snippet into a non-empty paragraph instead of creating an html-block', async () => {
        const muya = bootMuya('前面 選中的文字 後面\n');
        const block = contentBlocks(muya)[0];
        const snippet = '<span style="color: #006400; font-size: 80%;">\n選中的文字\n</span>';
        const md = await paste(muya, block, 3, 8, snippet);

        expect(md).toBe(`前面 ${snippet} 後面\n`);
        expect(muya.editor.scrollPage!.length()).toBe(1);
        expect(muya.domNode.querySelector('figure.mu-html-block')).toBeNull();
    });

    it('merges a single-line opening <span> tag at the start of a non-empty paragraph', async () => {
        const muya = bootMuya('選中的文字\n');
        const block = contentBlocks(muya)[0];
        const openTag = '<span style="color: #006400; font-size: 80%;">';
        const md = await paste(muya, block, 0, 0, openTag);

        expect(md).toBe(`${openTag}選中的文字\n`);
        expect(muya.editor.scrollPage!.length()).toBe(1);
        expect(muya.domNode.querySelector('figure.mu-html-block')).toBeNull();
    });

    it('keeps trailing paragraph prose in a following paragraph when pasting block HTML mid-paragraph', async () => {
        const muya = bootMuya('before after\n');
        const block = contentBlocks(muya)[0];
        const blockHtml = '<div>\nhi\n</div>';
        const md = await paste(muya, block, 7, 7, blockHtml);

        expect(md).toBe('before \n\n<div>\nhi\n</div>\n\nafter\n');
        expect(muya.editor.scrollPage!.length()).toBe(3);
    });
});
