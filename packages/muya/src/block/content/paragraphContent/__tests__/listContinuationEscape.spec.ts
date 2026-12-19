// @vitest-environment happy-dom

import type { TState } from '../../../../state/types';
import type Content from '../../../base/content';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../../../../muya';

const bootedHosts: HTMLElement[] = [];
let originalVersion: string | undefined;
let hadVersion = false;

beforeEach(() => {
    hadVersion = 'MUYA_VERSION' in window;
    originalVersion = window.MUYA_VERSION;
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (bootedHosts.length)
        bootedHosts.pop()!.remove();
    document.getSelection()?.removeAllRanges();
    if (hadVersion)
        window.MUYA_VERSION = originalVersion as string;
    else
        delete (window as Partial<Window>).MUYA_VERSION;
});

function bootMuya(content: string | TState[]): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = typeof content === 'string'
        ? new Muya(host, { markdown: content } as ConstructorParameters<typeof Muya>[1])
        : new Muya(host, {} as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    if (typeof content !== 'string')
        muya.setContent(content);
    bootedHosts.push(muya.domNode);
    return muya;
}

function contentByText(muya: Muya, text: string): Content {
    let target: Content | null = null;
    const visit = (block: {
        text?: string;
        constructor: { blockName?: string };
        children?: { forEach: (cb: (b: unknown) => void) => void };
    }) => {
        if (block.constructor.blockName?.endsWith('.content') && block.text === text)
            target = block as unknown as Content;
        block.children?.forEach(b => visit(b as typeof block));
    };
    visit(muya.editor.scrollPage as unknown as Parameters<typeof visit>[0]);
    if (!target)
        throw new Error(`content block with text "${text}" not found`);
    return target;
}

function enterAt(muya: Muya, content: Content, offset: number) {
    muya.editor.activeContentBlock = content;
    content.setCursor(offset, offset, true);
    const event = {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        shiftKey: false,
        key: 'Enter',
    } as unknown as KeyboardEvent;
    content.enterHandler(event);
}

function shiftTabAt(muya: Muya, content: Content, offset: number) {
    muya.editor.activeContentBlock = content;
    content.setCursor(offset, offset, true);
    const event = {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        shiftKey: true,
        key: 'Tab',
    } as unknown as KeyboardEvent;
    content.tabHandler(event);
}

async function settle(muya: Muya): Promise<void> {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    muya.editor.transactions.flush();
}

describe('list continuation escape — Enter and Shift+Tab', () => {
    it('lifts an empty middle paragraph and its trailing sibling out of a top-level list on Enter', async () => {
        const state: TState[] = [
            {
                name: 'order-list',
                meta: { loose: true, delimiter: '.', start: 1 },
                children: [
                    {
                        name: 'list-item',
                        children: [
                            { name: 'paragraph', text: 'first' },
                            { name: 'paragraph', text: '' },
                            { name: 'paragraph', text: 'second' },
                        ],
                    },
                    {
                        name: 'list-item',
                        children: [{ name: 'paragraph', text: 'third' }],
                    },
                ],
            },
        ] as unknown as TState[];
        const muya = bootMuya(state);
        const emptyMid = contentByText(muya, '');

        enterAt(muya, emptyMid, 0);
        await settle(muya);

        const top = muya.getState();
        expect(top.map(b => b.name)).toEqual(['order-list', 'paragraph', 'paragraph', 'order-list']);
        expect((top[1] as { text: string }).text).toBe('');
        expect((top[2] as { text: string }).text).toBe('second');
        expect((top[3] as { meta: { start: number } }).meta.start).toBe(2);
    });

    it('preserves the 4-step Enter chain at the end of a nested list so sibling continuations still work', async () => {
        const muya = bootMuya('1. outer\n   - inner\n');
        const inner = contentByText(muya, 'inner');

        // 1st Enter: new empty nested list item.
        enterAt(muya, inner, inner.text.length);
        await settle(muya);
        const emptyInner = muya.editor.activeContentBlock!;
        expect(emptyInner.parent!.parent!.blockName).toBe('list-item');
        expect(emptyInner.parent!.parent!.parent!.blockName).toBe('bullet-list');

        // 2nd Enter: lands on a continuation paragraph inside `1. outer`, sibling to the nested list.
        enterAt(muya, emptyInner, 0);
        await settle(muya);
        const continuation = muya.editor.activeContentBlock!;
        expect(continuation.parent!.blockName).toBe('paragraph');
        expect(continuation.parent!.parent!.blockName).toBe('list-item');
        expect(continuation.parent!.parent!.parent!.blockName).toBe('order-list');

        // 3rd Enter: promotes empty trailing continuation into outer list item `2.`.
        enterAt(muya, continuation, 0);
        await settle(muya);
        const outerSecond = muya.editor.activeContentBlock!;
        expect(outerSecond.parent!.isOnlyChild()).toBe(true);
        expect(outerSecond.parent!.parent!.parent!.blockName).toBe('order-list');

        // 4th Enter: exits the outer list to a top-level paragraph.
        enterAt(muya, outerSecond, 0);
        await settle(muya);
        const top = muya.getState();
        expect(top.map(b => b.name)).toEqual(['order-list', 'paragraph']);
    });

    it('strips the soft newline when pressing Enter at the start of a soft-wrapped line in a list item', async () => {
        const muya = bootMuya('1. first\n   second\n');
        const content = contentByText(muya, 'first\nsecond');

        enterAt(muya, content, 6);
        await settle(muya);

        expect(muya.getMarkdown()).toBe('1. first\n2. second\n');
    });

    it('strips the soft newline when pressing Enter at the end of the first line before a soft break', async () => {
        const muya = bootMuya('1. first\n   second\n');
        const content = contentByText(muya, 'first\nsecond');

        enterAt(muya, content, 5);
        await settle(muya);

        expect(muya.getMarkdown()).toBe('1. first\n2. second\n');
    });

    it('lifts a top-level list continuation paragraph out of the list on Shift+Tab', async () => {
        const muya = bootMuya('1. first\n\n   second\n\n2. third\n');
        const second = contentByText(muya, 'second');

        shiftTabAt(muya, second, 2);
        await settle(muya);

        const top = muya.getState();
        expect(top.map(b => b.name)).toEqual(['order-list', 'paragraph', 'order-list']);
        expect((top[1] as { text: string }).text).toBe('second');
        expect((top[2] as { meta: { start: number } }).meta.start).toBe(2);

        const lifted = contentByText(muya, 'second');
        expect(lifted.getCursor()!.start.offset).toBe(2);
    });

    it('keeps Shift+Tab as a no-op on the first paragraph of a top-level list item', async () => {
        const muya = bootMuya('1. first\n2. second\n');
        const first = contentByText(muya, 'first');

        shiftTabAt(muya, first, 0);
        await settle(muya);

        expect(muya.getMarkdown()).toBe('1. first\n2. second\n');
    });
});
