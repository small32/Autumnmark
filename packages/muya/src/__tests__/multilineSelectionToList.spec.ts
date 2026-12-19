// @vitest-environment happy-dom

import type Parent from '../block/base/parent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../muya';
import { createTextSelectionState } from '../selection/state';

const hosts: HTMLElement[] = [];

beforeEach(() => {
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (hosts.length)
        hosts.pop()!.remove();
});

function boot(md: string): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new Muya(host, { markdown: md } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    hosts.push(muya.domNode);
    return muya;
}

function selectWithinFirstBlock(muya: Muya, startOffset: number, endOffset: number) {
    const content = muya.editor.scrollPage!.firstContentInDescendant()!;
    muya.editor.activeContentBlock = content;
    muya.editor.selection.setSelection(
        createTextSelectionState(
            { offset: startOffset, block: content, path: content.path },
            { offset: endOffset, block: content, path: content.path },
        ),
    );
}

describe('multiline soft-break selection to list', () => {
    it('splits a full multiline paragraph selection into one ordered list item per soft line', async () => {
        const muya = boot('alpha\nbeta\ngamma\n');
        selectWithinFirstBlock(muya, 0, 'alpha\nbeta\ngamma'.length);

        muya.updateParagraph('ol-order');

        await vi.waitFor(() => {
            expect(muya.getMarkdown()).toBe('1. alpha\n\n2. beta\n\n3. gamma\n');
        });
        expect(muya.editor.selection.anchorBlock!.text).toBe('alpha');
        expect(muya.editor.selection.focusBlock!.text).toBe('gamma');
    });

    it('keeps unselected prefix and suffix lines as separate paragraphs around the new bullet list', async () => {
        const text = 'intro\nalpha\nbeta\noutro';
        const muya = boot(`${text}\n`);
        const start = text.indexOf('alpha');
        const end = text.indexOf('beta') + 'beta'.length;
        selectWithinFirstBlock(muya, start, end);

        muya.updateParagraph('ul-bullet');

        await vi.waitFor(() => {
            expect(muya.getMarkdown()).toBe('intro\n\n- alpha\n\n- beta\n\noutro\n');
        });
    });

    it('splits a multiline selection into a task list with one item per line', async () => {
        const muya = boot('todo1\ntodo2\n');
        selectWithinFirstBlock(muya, 0, 'todo1\ntodo2'.length);

        muya.updateParagraph('ul-task');

        await vi.waitFor(() => {
            expect(muya.getMarkdown()).toBe('- [ ] todo1\n\n- [ ] todo2\n');
        });
    });

    it('keeps a collapsed caret in a multiline paragraph as a single list item', async () => {
        const muya = boot('alpha\nbeta\n');
        const content = muya.editor.scrollPage!.firstContentInDescendant()!;
        muya.editor.activeContentBlock = content;
        content.setCursor(0, 0, true);

        muya.updateParagraph('ol-order');

        await vi.waitFor(() => {
            expect(muya.getMarkdown()).toBe('1. alpha\n   beta\n');
        });
    });

    it('does not split when a selection ends right after a single trailing newline', async () => {
        const muya = boot('alpha\nbeta\n');
        selectWithinFirstBlock(muya, 0, 'alpha\n'.length);

        muya.updateParagraph('ul-bullet');

        await vi.waitFor(() => {
            expect(muya.getMarkdown()).toBe('- alpha\n  beta\n');
        });
    });

    it('splits soft-wrapped paragraphs inside a cross-block selection into sibling list items', async () => {
        const muya = boot('alpha\nbeta\n\ngamma\n');
        const sp = muya.editor.scrollPage!;
        const first = sp.firstContentInDescendant()!;
        const second = (sp.firstChild!.next as Parent).firstContentInDescendant()!;
        muya.editor.activeContentBlock = second;
        muya.editor.selection.setSelection(
            createTextSelectionState(
                { offset: 0, block: first, path: first.path },
                { offset: second.text.length, block: second, path: second.path },
            ),
        );

        muya.updateParagraph('ol-order');

        await vi.waitFor(() => {
            expect(muya.getMarkdown()).toBe('1. alpha\n\n2. beta\n\n3. gamma\n');
        });
    });
});
