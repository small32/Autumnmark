// @vitest-environment happy-dom
import type AtxHeading from '../../../commonMark/atxHeading';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootMuya, useMuyaHarness } from '../../../../__tests__/muyaHarness';
import Format from '../../../base/format';
import { isHiddenByFold } from '../../../folding';

useMuyaHarness();

function setup(text: string, start = text.length, end = start) {
    const muya = bootMuya(`${text.trimEnd()} title\n\nbody\n`);
    const page = muya.editor.scrollPage!;
    const heading = page.find(0) as AtxHeading;
    const content = heading.firstContentInDescendant()!;
    content.text = text;
    content.update();
    content.setCursor(start, end, true);
    return { page, heading, content };
}

function backspace(options: KeyboardEventInit = {}) {
    return new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true, ...options });
}

describe('atxHeadingContent.backspaceHandler', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each(['# ', '## ', '### ', '#### ', '##### ', '###### ', '  ## ', '###   '])(
        'replaces the empty heading "%s" with an empty paragraph',
        (text) => {
            const { page, content } = setup(text);
            const event = backspace();
            const stop = vi.spyOn(event, 'stopPropagation');
            content.backspaceHandler(event);

            expect(event.defaultPrevented).toBe(true);
            expect(stop).toHaveBeenCalledOnce();
            expect(page.find(0)?.blockName).toBe('paragraph');
            const paragraph = page.firstContentInDescendant()!;
            expect(paragraph.text).toBe('');
            expect(paragraph.getCursor()).toMatchObject({ start: { offset: 0 }, end: { offset: 0 } });
        },
    );

    it('reveals the body when removing a folded heading', () => {
        const { page, heading, content } = setup('### ');
        const body = heading.next!;
        heading.toggleFold(true);
        expect(isHiddenByFold(body)).toBe(true);
        content.backspaceHandler(backspace());
        expect(page.find(1)).toBe(body);
        expect(isHiddenByFold(body)).toBe(false);
    });

    it('keeps the heading body when deleting at offset zero', () => {
        const { page, content } = setup('### title', 0);
        content.backspaceHandler(backspace());
        expect(page.find(0)?.blockName).toBe('paragraph');
        expect(page.firstContentInDescendant()?.text).toBe('title');
    });

    it.each([
        ['### title', 4, 4, {}],
        ['### a', 5, 5, {}],
        ['### ', 2, 2, {}],
        ['### ', 0, 4, {}],
        ['### ', 4, 4, { ctrlKey: true }],
        ['### ', 4, 4, { altKey: true }],
        ['### ', 4, 4, { metaKey: true }],
    ] as const)('delegates "%s" at %i–%i with %j', (text, start, end, options) => {
        const { content } = setup(text, start, end);
        const fallback = vi.spyOn(Format.prototype, 'backspaceHandler').mockImplementation(() => {});
        const event = backspace(options);
        content.backspaceHandler(event);
        expect(fallback).toHaveBeenCalledWith(event);
        expect(content.text).toBe(text);
        expect(event.defaultPrevented).toBe(false);
    });
});
