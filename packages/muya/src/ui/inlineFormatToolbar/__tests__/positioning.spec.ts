// @vitest-environment happy-dom

import type Format from '../../../block/base/format';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Muya } from '../../../muya';
import { InlineFormatToolbar } from '../index';

const bootedHosts: HTMLElement[] = [];
const activeToolbars: InlineFormatToolbar[] = [];
const originalRangeRect = Range.prototype.getBoundingClientRect;

function rect(left: number, top: number, width: number, height: number): DOMRect {
    return {
        x: left,
        y: top,
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        toJSON() {
            return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height };
        },
    };
}

const ZERO_RECT = rect(0, 0, 0, 0);

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 30));

beforeEach(() => {
    window.MUYA_VERSION = 'test';
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1024 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 768 });
    if (typeof globalThis.ResizeObserver === 'undefined') {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as never;
    }
});

afterEach(() => {
    Range.prototype.getBoundingClientRect = originalRangeRect;
    while (activeToolbars.length) activeToolbars.pop()!.destroy();
    while (bootedHosts.length) bootedHosts.pop()!.remove();
});

function bootMuya(markdown: string, parent: HTMLElement = document.body): Muya {
    const host = document.createElement('div');
    parent.appendChild(host);
    const muya = new Muya(host, { markdown } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    bootedHosts.push(muya.domNode);
    return muya;
}

function selectTextNode(block: Format, target: string): void {
    const domNode = block.domNode!;
    const walker = document.createTreeWalker(domNode, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const text = walker.currentNode.textContent ?? '';
        const idx = text.indexOf(target);
        if (idx !== -1) {
            const range = document.createRange();
            range.setStart(walker.currentNode, idx);
            range.setEnd(walker.currentNode, idx + target.length);
            const sel = document.getSelection()!;
            sel.removeAllRanges();
            sel.addRange(range);
            return;
        }
    }
    throw new Error(`Text "${target}" not found in block`);
}

function selectInBlock(muya: Muya, block: Format, target: string): { start: number; end: number } {
    const start = block.text.indexOf(target);
    const end = start + target.length;
    block.setCursor(start, end, true);
    // happy-dom 缺少 Selection.extend，需另外建立非折叠的原生选区。
    selectTextNode(block, target);
    const selection = muya.getSelection();
    muya.eventCenter.emit('selection-change', { selection, docChanged: false });
    return { start, end };
}

describe('inlineFormatToolbar live anchor positioning', () => {
    it('tracks live selection after block.update() replaces child nodes without a new selection-change', async () => {
        const muya = bootMuya('a <span style="color:#3370ff">blue</span> tail\n');
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        let currentRect = rect(260, 250, 48, 22);
        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : currentRect;
        };

        const { start: tailStart, end: tailEnd } = selectInBlock(muya, block, 'tail');
        await settle();

        expect(toolbar.status).toBe(true);
        const initialLeft = Number.parseFloat(toolbar.floatBox!.style.left);
        expect(initialLeft).toBeGreaterThan(100);
        expect(Number.parseFloat(toolbar.floatBox!.style.top)).toBeGreaterThan(100);

        currentRect = rect(520, 250, 48, 22);
        block.update({
            anchor: { offset: tailStart },
            focus: { offset: tailEnd },
            block,
        });
        selectTextNode(block, 'tail');
        await settle();

        const nextLeft = Number.parseFloat(toolbar.floatBox!.style.left);
        expect(toolbar.status).toBe(true);
        expect(toolbar.floatBox!.style.opacity).toBe('1');
        expect(nextLeft).toBeGreaterThan(initialLeft + 200);
    });

    it('hides cleanly via middleware when neither live range nor snapshot has a usable rect', async () => {
        const muya = bootMuya('hello world\n');
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        Range.prototype.getBoundingClientRect = () => ZERO_RECT;

        selectInBlock(muya, block, 'hello');
        await settle();

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');
    });

    it('hides instead of keeping a stale snapshot when native selection is cleared or leaves the editor', async () => {
        const muya = bootMuya('hello world\n');
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : rect(300, 220, 60, 22);
        };

        selectInBlock(muya, block, 'hello');
        await settle();
        expect(toolbar.status).toBe(true);
        expect(toolbar.floatBox!.style.opacity).toBe('1');

        document.getSelection()?.removeAllRanges();
        block.domNode!.classList.toggle('mu-reposition-probe');
        await settle();

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');

        selectInBlock(muya, block, 'hello');
        await settle();
        expect(toolbar.status).toBe(true);

        const outside = document.createElement('div');
        outside.textContent = 'external text';
        document.body.appendChild(outside);
        const outsideRange = document.createRange();
        outsideRange.selectNodeContents(outside.firstChild!);
        const sel = document.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(outsideRange);

        block.domNode!.classList.toggle('mu-reposition-probe');
        await settle();

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');
        outside.remove();
    });

    it('does not let an in-flight mutation or position callback resurrect a hidden toolbar', async () => {
        const muya = bootMuya('hello world\n');
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : rect(300, 220, 60, 22);
        };

        selectInBlock(muya, block, 'hello');
        block.domNode!.classList.toggle('mu-reposition-probe');
        toolbar.hide();
        await settle();

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');
    });

    it('positions the colour panel below the toolbar when the editor scrollport clips the top', async () => {
        const scroller = document.createElement('div');
        scroller.style.overflowY = 'auto';
        document.body.appendChild(scroller);
        bootedHosts.push(scroller);

        const muya = bootMuya('hello world\n', scroller);
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : rect(240, 130, 60, 22);
        };
        scroller.getBoundingClientRect = () => rect(0, 100, 900, 420);
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 420 });
        Object.defineProperty(scroller, 'clientTop', { configurable: true, value: 0 });

        selectInBlock(muya, block, 'hello');
        await settle();

        const li = toolbar.container!.querySelector<HTMLElement>('li.item.color')!;
        const panel = li.querySelector<HTMLElement>('.mu-color-panel')!;
        Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 160 });

        toolbar.container!.getBoundingClientRect = () => rect(200, 120, 274, 28);
        li.querySelector<HTMLElement>('i.caret')!.dispatchEvent(new MouseEvent('mouseenter'));
        await settle();
        expect(li.classList.contains('mu-color-panel-below')).toBe(true);

        toolbar.container!.getBoundingClientRect = () => rect(200, 320, 274, 28);
        li.querySelector<HTMLElement>('i.caret')!.dispatchEvent(new MouseEvent('mouseenter'));
        await settle();
        expect(li.classList.contains('mu-color-panel-below')).toBe(false);
    });

    it('hides immediately when the active block loses its layout boxes (e.g. display:none)', async () => {
        const muya = bootMuya('hello world\n');
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        let currentRect = rect(300, 220, 60, 22);
        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : currentRect;
        };

        selectInBlock(muya, block, 'hello');
        await settle();
        expect(toolbar.status).toBe(true);
        expect(toolbar.floatBox!.style.opacity).toBe('1');

        currentRect = ZERO_RECT;
        block.domNode!.getClientRects = () => ([] as unknown as DOMRectList);
        block.domNode!.style.display = 'none';
        await settle();

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');
    });

    it('expires a transient snapshot fallback on the next frame when live rects remain empty', async () => {
        const muya = bootMuya('hello world\n');
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        let currentRect = rect(300, 220, 60, 22);
        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : currentRect;
        };
        block.domNode!.getClientRects = () => ([rect(100, 220, 400, 22)] as unknown as DOMRectList);

        selectInBlock(muya, block, 'hello');
        await settle();
        expect(toolbar.status).toBe(true);
        expect(toolbar.floatBox!.style.opacity).toBe('1');

        currentRect = ZERO_RECT;
        block.domNode!.classList.toggle('mu-reposition-probe');
        await new Promise<void>(resolve => setTimeout(resolve, 60));

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');
    });

    it('hides when the scrollport vertical height cannot fit the toolbar', async () => {
        const scroller = document.createElement('div');
        scroller.style.overflowY = 'auto';
        document.body.appendChild(scroller);
        bootedHosts.push(scroller);

        const muya = bootMuya('hello world\n', scroller);
        const toolbar = new InlineFormatToolbar(muya);
        activeToolbars.push(toolbar);
        const block = muya.editor.scrollPage!.firstContentInDescendant() as Format;

        Range.prototype.getBoundingClientRect = function () {
            return this.collapsed ? ZERO_RECT : rect(240, 102, 60, 22);
        };
        scroller.getBoundingClientRect = () => rect(0, 100, 900, 16);
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 16 });
        Object.defineProperty(scroller, 'clientTop', { configurable: true, value: 0 });
        toolbar.floatBox!.getBoundingClientRect = () => rect(0, 0, 274, 28);

        selectInBlock(muya, block, 'hello');
        await settle();

        expect(toolbar.status).toBe(false);
        expect(toolbar.floatBox!.style.opacity).toBe('0');
    });
});
