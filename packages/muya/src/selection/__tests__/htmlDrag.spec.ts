// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { clampHtmlDrag } from '../dom';

function wrap(content: string) {
    const marker = 'mu-hide mu-output-remove';
    return `<span class="${marker}">&lt;span&gt;</span><span class="mu-raw-html" data-start="1">${content}</span><span class="${marker}">&lt;/span&gt;</span>`;
}

function paragraph(content = 'abc') {
    const node = document.createElement('span');
    node.innerHTML = `x${wrap(content)}y`;
    return node;
}

function drag(node: HTMLElement, anchor: number, focus: number) {
    const range = document.createRange();
    range.selectNodeContents(node);
    return clampHtmlDrag(node, anchor, focus, range);
}

describe('hidden HTML drag boundaries', () => {
    it('skips a preceding sibling when dragging the second span', () => {
        const node = document.createElement('span');
        node.innerHTML = wrap('A') + wrap('B');
        expect(drag(node, 14, 28)).toEqual({ anchor: 20, focus: 21 });
    });

    it('uses live offsets after typing before the span', () => {
        const node = paragraph();
        node.firstChild!.textContent = 'edited';
        expect(drag(node, 6, 22)).toEqual({ anchor: 12, focus: 15 });
        expect(drag(node, 18, 13)).toEqual({ anchor: 15, focus: 13 });
    });

    it('trims nested markers in both directions', () => {
        const node = paragraph(wrap('abc'));
        expect(drag(node, 1, 30)).toEqual({ anchor: 13, focus: 16 });
        expect(drag(node, 30, 1)).toEqual({ anchor: 16, focus: 13 });
    });

    it.each([[0, 17], [1, 18], [17, 17], [10, 17], [1, 7]])('preserves %i to %i', (anchor, focus) => {
        expect(drag(paragraph(), anchor, focus)).toEqual({ anchor, focus });
    });

    it('allows selection of visible source', () => {
        const node = paragraph();
        for (const marker of node.querySelectorAll('.mu-hide'))
            marker.classList.replace('mu-hide', 'mu-html-tag');
        expect(drag(node, 1, 17)).toEqual({ anchor: 1, focus: 17 });
    });
});
