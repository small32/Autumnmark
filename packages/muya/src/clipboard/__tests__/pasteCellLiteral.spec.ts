// @vitest-environment happy-dom

import type Content from '../../block/base/content';
import type { Muya } from '../../muya';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya as MuyaClass } from '../../muya';
import { SelectionDirection } from '../../selection/types';

vi.mock('../../utils/prism/index', () => ({
    default: {},
    walkTokens: () => null,
    loadedLanguages: new Set(),
    transformAliasToOrigin: (s: string) => s,
    languageTitle: (s: string) => s,
    loadLanguage: () => Promise.resolve([]),
    search: () => [],
}));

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

function firstCellContent(muya: Muya): Content {
    // The first content leaf of a table-first document is the first header cell.
    return muya.editor.scrollPage!.firstContentInDescendant()!;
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

async function pasteInto(muya: Muya, block: Content, start: number, end: number, text: string) {
    stubSelection(muya, block, start, end);
    await muya.editor.clipboard.pasteHandler(pasteEvent(text), text, '');
    await new Promise(r => setTimeout(r, 40));
}

describe('paste — table cell takes text literally (muyajs parity)', () => {
    it.each([' ', '  hi  '])('preserves spaces when replacing a cell with %j', async (text) => {
        const muya = bootMuya('| a1 | b1 |\n| --- | --- |\n| a2 | b2 |\n');
        const cell = firstCellContent(muya); // header cell 'a1'
        await pasteInto(muya, cell, 0, cell.text.length, text);
        expect(cell.text).toBe(text);
    });

    it('replaces selected code with literal HTML inside the code block', async () => {
        const muya = bootMuya('```\nabc\n```\n');
        const code = muya.editor.scrollPage!.lastContentInDescendant()!;
        await pasteInto(muya, code, 1, 2, '<p>ok</p>');
        expect(code.text).toBe('a<p>ok</p>c');
        expect(muya.getState()).toHaveLength(1);
    });

    it('normalizes CRLF to LF so no stray carriage return survives', async () => {
        const muya = bootMuya('| a1 | b1 |\n| --- | --- |\n| a2 | b2 |\n');
        const cell = firstCellContent(muya);
        await pasteInto(muya, cell, 0, cell.text.length, 'x\r\ny');
        // newlines fold to <br/>; the carriage return must be gone, not kept.
        expect(cell.text).toBe('x<br/>y');
    });
});
