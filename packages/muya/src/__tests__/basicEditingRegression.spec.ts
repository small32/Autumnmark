// @vitest-environment happy-dom

import type Content from '../block/base/content';
import { afterEach, expect, it, vi } from 'vitest';
import { Muya } from '../muya';
import { createTextSelectionState } from '../selection/state';

let muya: Muya;

function boot(markdown: string) {
    window.MUYA_VERSION = 'test';
    const host = document.createElement('div');
    document.body.appendChild(host);
    muya = new Muya(host, { markdown } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    return muya.editor.scrollPage!.firstContentInDescendant()!;
}

afterEach(() => {
    vi.restoreAllMocks();
    muya.destroy();
    muya.domNode.remove();
    document.getSelection()?.removeAllRanges();
});

function select(block: Content, start: number, end: number, target = block) {
    const anchor = { block, offset: start, path: block.path };
    const focus = { block: target, offset: end, path: target.path };
    muya.editor.activeContentBlock = target;
    muya.editor.selection.setSelection(createTextSelectionState(anchor, focus));
}

function enter(shiftKey = false) {
    return new KeyboardEvent('keydown', { key: 'Enter', shiftKey, cancelable: true });
}

it('protects a nonempty leading table on Backspace', () => {
    const cell = boot('| a | b |\n|---|---|\n');
    select(cell, 0, 0);
    cell.backspaceHandler(new KeyboardEvent('keydown', { key: 'Backspace' }));
    muya.flush();
    expect(muya.getState()[0].name).toBe('table');
});

it('limits backward formatting to the selected list items', () => {
    const first = boot('- one\n- two\n- three\n\nend');
    const second = first.nextContentInContext()!;
    select(second, 3, 0, first);
    muya.format('strong');
    muya.flush();
    expect([first.text, second.text, second.nextContentInContext()!.text]).toEqual(['**one**', '**two**', 'three']);
    expect(muya.getMarkdown()).not.toContain('**end**');
});

it('restores the caret by position among identical lifted paragraphs', () => {
    const first = boot('same\n\n- same\n- same');
    const last = first.nextContentInContext()!.nextContentInContext()!;
    select(last, 2, 2);
    muya.updateParagraph('ul-bullet');
    muya.flush();
    expect(muya.editor.activeContentBlock).toBe(muya.editor.scrollPage!.lastContentInDescendant());
    expect(muya.editor.selection.anchor?.offset).toBe(2);
});

it('collapses the range after a soft break', () => {
    const leaf = boot('abcd');
    select(leaf, 1, 3);
    const caret = vi.spyOn(leaf, 'setCursor');
    leaf.enterHandler(enter(true));
    expect(leaf.text).toBe('a\nd');
    expect(caret).toHaveBeenCalledWith(2, 2, true);
});

it('inserts a soft break after cutting a cross-paragraph selection', () => {
    const leaf = boot('abc\n\ndef');
    select(leaf, 1, 2, leaf.nextContentInContext()!);
    vi.spyOn(muya, 'hasFocus').mockReturnValue(true);
    document.dispatchEvent(enter(true));
    muya.flush();
    expect(leaf.text).toBe('a\nf');
});

it.each([[1, 3, 'a\nd'], [0, 0, '\n  abcd']] as const)('splits code at %i..%i', (start, end, expected) => {
    boot(start ? '```js\nabcd\n```' : '```js\n  abcd\n```');
    const code = muya.editor.scrollPage!.lastContentInDescendant()!;
    select(code, start, end);
    code.enterHandler(enter());
    expect(code.text).toBe(expected);
});

it.each(['[x](url)', '![x](url)'])('keeps selected text after clearing %s', (token) => {
    const leaf = boot(`${token} after`);
    select(leaf, 0, leaf.text.length);
    const caret = vi.spyOn(leaf, 'setCursor');
    muya.format('clear');
    expect(leaf.text).toBe('x after');
    expect(caret.mock.calls.at(-1)?.slice(0, 2)).toEqual([0, 7]);
});

it.each(['<div class="test">', '|A|B|\\'])('preserves typed syntax on Enter after %s', (text) => {
    const leaf = boot('placeholder');
    leaf.text = text;
    select(leaf, text.length, text.length);
    leaf.enterHandler(enter());
    muya.flush();
    const state = muya.getState()[0];
    if (text.startsWith('<')) {
        expect(state).toMatchObject({ name: 'html-block', text: `${text}\n\n</div>` });
        expect(muya.editor.selection.anchor?.offset).toBe(text.length + 1);
    }
    else {
        expect(state.name).toBe('table');
        expect(JSON.stringify(state)).not.toContain('undefined');
        expect(muya.getMarkdown()).toContain('\\');
    }
});
