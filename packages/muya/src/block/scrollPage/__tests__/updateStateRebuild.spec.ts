// @vitest-environment happy-dom

import type { Muya } from '../../../muya';
import type Content from '../../base/content';
import type TreeNode from '../../base/treeNode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScrollPage } from '..';
import { Muya as Editor } from '../../../muya';

const editors: Muya[] = [];

function boot(markdown: string, readOnly = false): Muya {
    const host = document.createElement('div');
    document.body.append(host);
    const muya = new Editor(host, { markdown, readOnly });
    muya.init({ focus: false });
    editors.push(muya);
    return muya;
}

afterEach(() => {
    for (const muya of editors.splice(0)) {
        muya.destroy();
        muya.domNode.remove();
    }
    vi.restoreAllMocks();
});

function contentBlocks(muya: Muya): Content[] {
    const blocks: Content[] = [];
    muya.editor.scrollPage!.depthFirstTraverse((node: TreeNode) => {
        if (node.isContent())
            blocks.push(node as Content);
    });
    return blocks;
}

function firstBlockState(muya: Muya) {
    const block = muya.editor.scrollPage?.firstChild;
    if (!block?.isParent())
        throw new Error('Expected a root block');
    return block.getState();
}

describe('scrollPage.updateState rebuild', () => {
    it('retains matching nodes when an editable viewport moves over them', () => {
        const muya = boot('alpha\n\nbeta\n\ngamma\n');
        const root = muya.editor.scrollPage!.domNode!;
        const beta = root.children[1];
        const gamma = root.children[2];
        const next = muya.editor.jsonState.markdownToState('beta\n\ngamma\n\ndelta\n');

        muya.updateViewportContent(next, { previous: 1, next: 0 });

        expect(root.children[0]).toBe(beta);
        expect(root.children[1]).toBe(gamma);
        expect(muya.getMarkdown()).toBe('beta\n\ngamma\n\ndelta\n');
    });

    it('resolves a link whose definition is outside the mounted viewport', () => {
        const muya = boot('before\n');
        const state = muya.editor.jsonState.markdownToState('see [ref]\n\n[ref]: https://example.com\n');
        muya.updateViewportContent(state.slice(0, 1), undefined, { before: [], after: state.slice(1) });
        const link = muya.domNode.querySelector('a[href="https://example.com"]');
        expect(link).not.toBeNull();
        expect(muya.getMarkdown()).not.toContain('[ref]:');
    });

    it('retains the table header and shared body rows when scrolling in both directions', () => {
        const header = '| Name | Value |\n| --- | --- |\n';
        const rows = ['alpha', 'beta', 'gamma', 'delta'].map(name => `| ${name} | 1 |\n`);
        const muya = boot(header + rows.slice(0, 3).join(''));
        const previous = muya.getState();
        const next = muya.editor.jsonState.markdownToState(header + rows.slice(1).join(''));
        const table = muya.domNode.querySelector('table')!;
        const heading = table.rows[0];
        const beta = table.rows[2];

        muya.updateViewportContent(next, { unit: 'row', previous: 1, next: 0 });
        expect(table.rows[0]).toBe(heading);
        expect(table.rows[1]).toBe(beta);
        expect(firstBlockState(muya)).toEqual(next[0]);

        muya.updateViewportContent(previous, { unit: 'row', previous: 0, next: 1 });
        expect(table.rows[2]).toBe(beta);
        expect(firstBlockState(muya)).toEqual(previous[0]);
    });

    it('updates ordered list numbering without replacing the items that are still visible', () => {
        const muya = boot('1. alpha\n2. beta\n3. gamma\n');
        const next = muya.editor.jsonState.markdownToState('2. beta\n3. gamma\n4. delta\n');
        const beta = muya.domNode.querySelectorAll('li')[1];

        muya.updateViewportContent(next, { unit: 'item', previous: 1, next: 0 });
        expect(muya.domNode.querySelector('li')).toBe(beta);
        expect(muya.domNode.querySelector('ol')?.start).toBe(2);
        expect(firstBlockState(muya)).toEqual(next[0]);
    });

    it('only releases the old preview scope after a candidate tree is committed', () => {
        const muya = boot('alpha');
        const page = muya.editor.scrollPage!;
        const original = page.previewScope!;
        const paragraph = page.firstChild!.domNode!;
        const state = muya.getState();
        vi.spyOn(ScrollPage.loadBlock('paragraph'), 'create').mockImplementationOnce(() => {
            throw new Error('construction failed');
        });

        expect(() => page.updateState(state)).toThrow('construction failed');
        expect(page.previewScope).toBe(original);
        expect(original.canCommit(paragraph)).toBe(true);

        page.updateState(state);
        expect(page.previewScope).not.toBe(original);
        expect(original.canCommit(paragraph)).toBe(false);
        expect(page.previewScope?.canCommit(page.firstChild!.domNode!)).toBe(true);
    });

    it('creates the next tree before swapping, and drops stray container nodes', () => {
        const muya = boot('alpha\n\nbeta\n');
        const page = muya.editor.scrollPage!;
        const container = page.domNode!;
        const stray = document.createElement('span');
        stray.dataset.stray = 'yes';
        container.append(stray);
        const Paragraph = ScrollPage.loadBlock('paragraph');
        const create = Paragraph.create;
        const duringCreate: number[] = [];
        vi.spyOn(Paragraph, 'create').mockImplementation((...args) => {
            duringCreate.push(container.childElementCount);
            return create(...args as Parameters<typeof create>);
        });
        const replaceChildren = vi.spyOn(container, 'replaceChildren');

        page.updateState(muya.getState());

        expect(duringCreate.length).toBeGreaterThan(0);
        expect(duringCreate.every(count => count > 0)).toBe(true);
        expect(replaceChildren).toHaveBeenCalledTimes(1);
        expect(replaceChildren.mock.calls[0]).toHaveLength(2);
        expect(container.querySelector('[data-stray]')).toBeNull();
        expect([...container.children].map(node => node.className)).toEqual(['mu-paragraph', 'mu-paragraph']);
    });

    it('does not repaint the mounted reference tree while rebuilding, and still refreshes after a mounted edit', () => {
        const muya = boot('[ref]: https://example.com\n\nsee [ref]\n\nsee [ref] again\n');
        const page = muya.editor.scrollPage!;
        const oldBlocks = contentBlocks(muya);
        const updates = oldBlocks.map(block => vi.spyOn(block, 'update'));
        muya.domNode.style.overflow = 'auto';
        muya.domNode.style.height = '40px';
        muya.domNode.scrollTop = 120;

        page.updateState(muya.getState());

        expect(updates.every(spy => spy.mock.calls.length === 0)).toBe(true);
        expect(muya.domNode.scrollTop).toBe(120);
        const mounted = contentBlocks(muya);
        const definition = mounted.find(block => block.text.startsWith('[ref]:'));
        const usage = mounted.find(block => block.text === 'see [ref]');
        if (!definition || !usage)
            throw new Error('Expected a definition and a reference');
        const usageUpdate = vi.spyOn(usage, 'update');
        definition.text = '[ref]: https://example.com/edited';
        definition.update();
        expect(usageUpdate).toHaveBeenCalled();
        expect(muya.domNode.scrollTop).toBe(120);
    });

    it('clears detached fold parents and lets the host restore them', () => {
        const markdown = '# A\n\nalpha\n\n# B\n';
        const muya = boot(markdown);
        muya.domNode.querySelectorAll('.mu-fold-toggle')[0]
            .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        const folds = muya.getHeadingFoldState();
        expect(folds.length).toBeGreaterThan(0);
        expect(muya.domNode.querySelectorAll('.mu-folded-content').length).toBeGreaterThan(0);

        muya.editor.scrollPage!.updateState(muya.getState());

        expect(muya.getHeadingFoldState()).toEqual([]);
        expect(muya.domNode.querySelectorAll('.mu-folded-content')).toHaveLength(0);
        muya.setHeadingFoldState(folds);
        expect(muya.getHeadingFoldState()).toEqual(folds);
        expect(muya.domNode.querySelectorAll('.mu-folded-content').length).toBeGreaterThan(0);
    });

    it('clears the container when the next state is empty', () => {
        const muya = boot('alpha\n\nbeta\n');
        const container = muya.editor.scrollPage!.domNode!;
        muya.editor.scrollPage!.updateState([]);
        expect(container.childElementCount).toBe(0);
    });

    it('still rebuilds a read-only document from the host', () => {
        const muya = boot('old', true);
        expect(muya.replaceContent('new')).toBe(true);
        expect(muya.getMarkdown()).toContain('new');
        expect(muya.domNode.querySelector('[contenteditable="true"]')).toBeNull();
    });
});
