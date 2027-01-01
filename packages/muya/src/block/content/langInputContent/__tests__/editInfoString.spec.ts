// @vitest-environment happy-dom
import type { Muya } from '../../../../muya';
import { describe, expect, it, vi } from 'vitest';
import { bootMuya, useMuyaHarness } from '../../../../__tests__/muyaHarness';
import LangInputContent from '../index';

useMuyaHarness();

function firstLangInput(muya: Muya) {
    const input = muya.editor.scrollPage!.firstContentInDescendant();
    if (!(input instanceof LangInputContent))
        throw new Error('Expected a code block language field');
    input.setCursor(0, 0);
    return input;
}

describe('language input edits the whole info string (#4770 follow-up)', () => {
    it('keeps a typed multi-word info string instead of truncating it', () => {
        const muya = bootMuya('```js\nx\n```\n');
        const li = firstLangInput(muya);
        const info = 'js title="app.js"';
        li.domNode!.textContent = info;
        document.getSelection()!.collapse(li.domNode!.firstChild!, info.length);

        li.inputHandler();
        muya.editor.transactions.flush();
        expect(muya.getMarkdown().split('\n')[0]).toBe('```js title="app.js"');
    });

    it('leaves the IME text node in place until the language is committed', () => {
        const muya = bootMuya('    code\n');
        const input = firstLangInput(muya);
        input.composeHandler(new Event('compositionstart'));
        const node = document.createTextNode('ni');
        input.domNode!.append(node);
        document.getSelection()!.collapse(node, 2);
        input.inputHandler(new InputEvent('input', { inputType: 'insertCompositionText', data: 'ni' }));
        expect(input.domNode!.firstChild).toBe(node);
        expect(input.text).toBe('');
        expect(input.parent!.meta.type).toBe('indented');

        node.data = '你';
        document.getSelection()!.collapse(node, 1);
        input.composeHandler(new Event('compositionend'));
        muya.flush();
        expect(muya.getMarkdown()).toBe('```你\ncode\n```\n');
        expect(input.getCursor()?.start.offset).toBe(1);
    });

    it('restores the empty hint on cancellation without converting the indented block', () => {
        const muya = bootMuya('    code\n');
        const input = firstLangInput(muya);
        const emit = vi.spyOn(muya.eventCenter, 'emit');
        input.composeHandler(new Event('compositionstart'));
        input.domNode!.append(document.createElement('br'));
        input.composeHandler(new Event('compositionend'));
        muya.flush();
        expect(input.domNode!.childNodes).toHaveLength(0);
        expect(muya.getMarkdown()).toBe('    code\n');
        expect(emit).not.toHaveBeenCalledWith('content-change', expect.anything());
    });

    it('commits after focus moved without taking the caret back', () => {
        const muya = bootMuya('```js\ncode\n```\n');
        const input = firstLangInput(muya);
        const code = muya.editor.scrollPage!.lastContentInDescendant()!;
        input.composeHandler(new Event('compositionstart'));
        input.domNode!.textContent = '中文';
        code.setCursor(2, 2);
        expect(input.getCursor()).toBeNull();
        input.composeHandler(new Event('compositionend'));
        muya.flush();
        expect(muya.getMarkdown()).toBe('```中文\ncode\n```\n');
        expect(code.getCursor()?.start.offset).toBe(2);
    });
});
