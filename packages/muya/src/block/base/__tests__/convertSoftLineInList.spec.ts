// @vitest-environment happy-dom

import type Format from '../format';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../../../muya';

vi.mock('../../../utils/prism/index', () => ({
    default: {},
    walkTokens: () => null,
    loadedLanguages: new Set(),
    transformAliasToOrigin: (s: string) => s,
    loadLanguage: () => Promise.resolve([]),
    search: () => [],
}));

const bootedHosts: HTMLElement[] = [];

beforeEach(() => {
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (bootedHosts.length)
        bootedHosts.pop()!.remove();
    delete (window as Partial<Window>).MUYA_VERSION;
});

function bootMuya(markdown: string): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new Muya(host, { markdown } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    bootedHosts.push(muya.domNode);
    return muya;
}

function contentByText(muya: Muya, text: string): Format {
    let target: Format | null = null;
    const visit = (block: {
        text?: string;
        constructor: { blockName?: string };
        children?: { forEach: (cb: (b: unknown) => void) => void };
    }) => {
        if (block.constructor.blockName?.endsWith('.content') && block.text === text)
            target = block as unknown as Format;
        block.children?.forEach(b => visit(b as typeof block));
    };
    visit(muya.editor.scrollPage as unknown as Parameters<typeof visit>[0]);
    if (!target)
        throw new Error(`content block with text "${text}" not found`);
    return target;
}

function editAndConvert(muya: Muya, content: Format, newText: string, cursorOffset = newText.length) {
    muya.transact(() => {
        muya.editor.activeContentBlock = content;
        content.text = newText;
        content.update();
        content.setCursor(cursorOffset, cursorOffset, true);
        content.checkInlineUpdate();
    });
}

describe('_convertToList on soft-wrapped lines inside a list item', () => {
    it('splits an unindented ordered marker on a soft line into a sibling item instead of nesting', () => {
        const muya = bootMuya('line1\nline2\nline3\n');

        const first = contentByText(muya, 'line1\nline2\nline3');
        editAndConvert(muya, first, '1. line1\nline2\nline3', 3);
        expect(muya.getMarkdown()).toBe('1. line1\n   line2\n   line3\n');

        const inItem1 = contentByText(muya, 'line1\nline2\nline3');
        editAndConvert(muya, inItem1, 'line1\n2. line2\nline3', 9);
        expect(muya.getMarkdown()).toBe('1. line1\n\n2. line2\n   line3\n');

        const inItem2 = contentByText(muya, 'line2\nline3');
        editAndConvert(muya, inItem2, 'line2\n3. line3', 9);
        expect(muya.getMarkdown()).toBe('1. line1\n\n2. line2\n\n3. line3\n');

        const state = muya.getState();
        expect(state).toHaveLength(1);
        expect(state[0].name).toBe('order-list');
    });

    it('splits an unindented different list marker into a sibling list and preserves trailing items', () => {
        const muya = bootMuya('1. one\n   two\n2. three\n');
        const first = contentByText(muya, 'one\ntwo');

        editAndConvert(muya, first, 'one\n- two', 6);

        expect(muya.getMarkdown()).toBe('1. one\n- two\n2. three\n');
        const state = muya.getState();
        expect(state.map(b => b.name)).toEqual(['order-list', 'bullet-list', 'order-list']);
    });

    it('splits an unindented bullet marker inside a bullet item into a sibling item', () => {
        const muya = bootMuya('- first\n  second\n');
        const content = contentByText(muya, 'first\nsecond');

        editAndConvert(muya, content, 'first\n- second', 8);

        expect(muya.getMarkdown()).toBe('- first\n- second\n');
    });

    it('stays at the current nesting depth for a soft line inside a nested list item', () => {
        const muya = bootMuya('1. outer\n   - inner1\n     inner2\n');
        const content = contentByText(muya, 'inner1\ninner2');

        editAndConvert(muya, content, 'inner1\n- inner2', 9);

        expect(muya.getMarkdown()).toBe('1. outer\n   - inner1\n   - inner2\n');
    });

    it('still nests a sublist when the user explicitly indents the soft line with spaces', () => {
        const muya = bootMuya('1. one\n   two\n');
        const content = contentByText(muya, 'one\ntwo');

        editAndConvert(muya, content, 'one\n  - two', 8);

        expect(muya.getMarkdown()).toBe('1. one\n   - two\n');
    });

    it('converts an unindented task prefix on a soft line into a sibling task list', () => {
        const muya = bootMuya('1. one\n   two\n');
        const content = contentByText(muya, 'one\ntwo');

        editAndConvert(muya, content, 'one\n- [ ] two', 10);

        expect(muya.getMarkdown()).toBe('1. one\n- [ ] two\n');
    });

    it('undoes and redoes the sibling split cleanly', () => {
        const muya = bootMuya('1. one\n   two\n');
        const content = contentByText(muya, 'one\ntwo');

        editAndConvert(muya, content, 'one\n2. two', 7);
        expect(muya.getMarkdown()).toBe('1. one\n2. two\n');

        muya.undo();
        expect(muya.getMarkdown()).toBe('1. one\n   two\n');

        muya.redo();
        expect(muya.getMarkdown()).toBe('1. one\n2. two\n');
    });
});
