import type { Muya } from '../../muya';
import type { TState } from '../../state/types';
import type { Nullable } from '../../types';
import type Content from '../base/content';
import type TreeNode from '../base/treeNode';
import type { IConstructor, TBlockPath } from '../types';
import { BLOCK_DOM_PROPERTY, CLASS_NAMES } from '../../config';
import { PagePreviews } from '../../editor/pagePreviews';
import { ChangeSource } from '../../types';
import { deepClone, isHTMLElement, isMouseEvent } from '../../utils';
import logger from '../../utils/logger';
import { watchWrappedParagraphs } from '../../utils/pictureFlow';
import ListBlock from '../base/list';
import Parent from '../base/parent';
import { refreshFoldVisibility } from '../folding';
import { ViewportLayoutBuffer } from './viewportLayoutBuffer';

const debug = logger('scrollpage:');
const MIN_BLOCKS_FOR_DEFERRED_LAYOUT = 100;

function isList(block: TState): block is Extract<TState, { name: 'order-list' | 'bullet-list' | 'task-list' }> {
    return block.name === 'order-list' || block.name === 'bullet-list' || block.name === 'task-list';
}

export interface IRenderedScrollAnchor {
    blockIndex: number;
    offsetPx: number;
}

/** Matching siblings in consecutive slices. Body row indices exclude the repeated table header. */
export interface IViewportOverlap {
    previous: number;
    next: number;
    unit?: 'row' | 'item';
}

interface IViewportPatch {
    parent: Parent;
    retained: Parent;
    removed: TreeNode[];
    before: TState[];
    after: TState[];
    numbering?: { list: ListBlock; meta: { start: number; loose: boolean } };
}

interface IBlurFocus {
    blur: Nullable<Content>;
    focus: Nullable<Content>;
}

export class ScrollPage extends Parent {
    private _blurFocus: IBlurFocus = { blur: null, focus: null };
    private _clickEventId = '';
    private _retainedLayoutKey: string | null = null;
    private _wrapObserver?: MutationObserver;
    private _estimatedOffscreenLayout = false;
    private _viewportLayoutBuffer: ViewportLayoutBuffer | null = null;

    static override blockName = 'scrollpage';

    private static _registeredBlocks = new Map<string, IConstructor<Parent>>();

    static register(Block: IConstructor<TreeNode>) {
        const { blockName } = Block;
        this._registeredBlocks.set(blockName, Block as IConstructor<Parent>);
    }

    // Requires registerBlocks() during editor initialization; unknown names warn and cannot be created.
    static loadBlock(blockName: string): IConstructor<Parent> {
        const block = this._registeredBlocks.get(blockName);

        if (!block)
            debug.warn(`block:${blockName} is not existed.`);

        return block as IConstructor<Parent>;
    }

    static create(muya: Muya, state: TState[]) {
        const scrollPage = this.createDetached(muya, state);
        scrollPage.parent!.domNode!.appendChild(scrollPage.domNode!);
        return scrollPage;
    }

    /** Build a complete block tree and DOM subtree without attaching it to `muya.domNode`. */
    static createDetached(muya: Muya, state: readonly TState[]) {
        const scrollPage = new ScrollPage(muya);

        try {
            scrollPage.appendDetachedBlocks(state);
        }
        catch (error) {
            scrollPage.disposeDetachedResources();
            throw error;
        }

        return scrollPage;
    }

    appendDetachedBlocks(state: readonly TState[]): void {
        this.append(...this._buildBlocks(state, this.previewScope!));
    }

    prepareOffscreenLayout({ measureBlocks = true } = {}): void {
        const root = this.domNode;
        if (!this.muya.options.deferOffscreenBlockLayout || !root || (measureBlocks && !root.isConnected)
            || root.childElementCount < MIN_BLOCKS_FOR_DEFERRED_LAYOUT
            || this._retainedLayoutKey !== null || !globalThis.CSS?.supports('content-visibility', 'auto')) {
            return;
        }

        this._retainedLayoutKey = this._layoutKey();
        if (!measureBlocks)
            this._estimatedOffscreenLayout = true;
        if (measureBlocks)
            this._saveBlockHeights(root);
        this._wrapObserver?.disconnect();
        this._wrapObserver = watchWrappedParagraphs(root);
        root.classList.add('mu-defer-block-layout');
        if (this._estimatedOffscreenLayout)
            root.classList.add('mu-estimated-block-layout');
    }

    setViewportLayoutActive(active: boolean): void {
        if (!active || !this._estimatedOffscreenLayout || !this.domNode?.isConnected) {
            this._viewportLayoutBuffer?.stop();
            return;
        }
        this._viewportLayoutBuffer ??= new ViewportLayoutBuffer(this.domNode, this._scrollViewport);
        this._viewportLayoutBuffer.start();
    }

    private _saveBlockHeights(root: HTMLElement): void {
        // Seed the offscreen boxes from the live layout so positions above the
        // saved scroll offset survive detaching and reattaching the page.
        const sizes = new Map<HTMLElement, number>();
        for (const block of root.children) {
            if (!(block instanceof HTMLElement))
                continue;
            const style = getComputedStyle(block);
            const height = Number.parseFloat(style.blockSize);
            if (!Number.isFinite(height) || style.display === 'none')
                continue;
            const insets = style.boxSizing === 'border-box'
                ? [style.paddingBlockStart, style.paddingBlockEnd, style.borderBlockStartWidth, style.borderBlockEndWidth]
                        .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0)
                : 0;
            sizes.set(block, Math.max(0, height - insets));
        }
        for (const [block, height] of sizes)
            block.style.setProperty('--mu-retained-block-size', `${height}px`);
    }

    invalidateOffscreenLayoutIfNeeded(): void {
        if (this._retainedLayoutKey === null || this._retainedLayoutKey === this._layoutKey())
            return;
        this._clearOffscreenLayout();
    }

    completeEstimatedLayout(): void {
        if (!this._estimatedOffscreenLayout || !this.domNode?.isConnected)
            return;
        // Preserve the visible block when an explicit jump needs exact document geometry.
        const anchor = this.captureEstimatedScrollAnchor();
        this._clearOffscreenLayout();
        if (anchor) {
            const scrollTop = this.scrollTopForAnchor(anchor);
            if (scrollTop !== null)
                this._scrollViewport.scrollTop = scrollTop;
        }
    }

    private _clearOffscreenLayout(): void {
        this._retainedLayoutKey = null;
        this._estimatedOffscreenLayout = false;
        this._viewportLayoutBuffer?.stop();
        this._viewportLayoutBuffer = null;
        this._wrapObserver?.disconnect();
        this._wrapObserver = undefined;
        this.domNode?.classList.remove('mu-defer-block-layout', 'mu-estimated-block-layout');
    }

    captureEstimatedScrollAnchor(): IRenderedScrollAnchor | null {
        const viewport = this._scrollViewport;
        if (!this._estimatedOffscreenLayout || !this.domNode?.isConnected || viewport.scrollTop <= 0 || viewport.clientHeight === 0)
            return null;

        const top = viewport.getBoundingClientRect().top + viewport.clientTop;
        const bottom = top + viewport.clientHeight;
        let blockIndex = 0;
        for (const block of this.children.iterator()) {
            const bounds = block.domNode?.getBoundingClientRect();
            if (bounds && bounds.height > 0 && bounds.bottom > top && bounds.top < bottom)
                return { blockIndex, offsetPx: bounds.top - top };
            blockIndex++;
        }
        return null;
    }

    scrollTopForAnchor(anchor: IRenderedScrollAnchor): number | null {
        const block = this.find(anchor.blockIndex)?.domNode;
        if (!block?.isConnected)
            return null;
        const bounds = block.getBoundingClientRect();
        if (bounds.height === 0)
            return null;
        const viewport = this._scrollViewport;
        const top = viewport.getBoundingClientRect().top + viewport.clientTop;
        return Math.max(0, viewport.scrollTop + bounds.top - top - anchor.offsetPx);
    }

    private _layoutKey(): string {
        const { domNode, options } = this.muya;
        const style = getComputedStyle(domNode);
        return JSON.stringify([
            domNode.offsetWidth,
            style.getPropertyValue('--editor-area-width'),
            style.fontFamily,
            style.fontSize,
            style.lineHeight,
            options.wrapCodeBlocks,
            options.compactMode,
            options.compactCodeMaxLines,
            options.compactImageMaxHeight,
            options.compactVideoMaxHeight,
        ]);
    }

    disposeDetachedResources(): void {
        this._clearOffscreenLayout();
        this.previewScope?.dispose();
        this.muya.eventCenter.detachDOMEvent(this._clickEventId);
        this._clickEventId = '';
    }

    override get path() {
        return [];
    }

    constructor(muya: Muya) {
        super(muya);
        // muya is not extends Parent, but it is the parent of scrollPage.
        // ScrollPage is the tree root; widening the base `TreeNode.parent`
        // declaration would ripple to every node, so spell out the boundary.
        // eslint-disable-next-line no-restricted-syntax
        this.parent = muya as unknown as Parent;
        this.tagName = 'div';
        this.classList = ['mu-container'];

        this.createDomNode();
        this.previewScope = this._newPreviewScope();
        this._listenDomEvent();
    }

    private _newPreviewScope(): PagePreviews {
        return new PagePreviews(this.domNode!, this.muya.options.deferOffscreenPreviews ? this._scrollViewport : undefined);
    }

    private get _scrollViewport(): HTMLElement {
        return this.muya.options.scrollViewport ?? this.muya.domNode;
    }

    private _buildBlocks(state: readonly TState[], scope: PagePreviews): Parent[] {
        const { muya } = this;
        const previous = muya.editor.buildingPreviewScope;
        muya.editor.buildingPreviewScope = scope;
        try {
            // Live blocks mutate metadata before their transaction applies it to the JSON state.
            return state.map(block => ScrollPage.loadBlock(block.name).create(muya, deepClone(block)));
        }
        catch (error) {
            if (scope !== this.previewScope)
                scope.dispose();
            throw error;
        }
        finally {
            muya.editor.buildingPreviewScope = previous;
        }
    }

    override getState() {
        debug.warn('You can never call `getState` in scrollPage');

        return {} as TState;
    }

    private _listenDomEvent() {
        const { eventCenter } = this.muya;
        const { domNode } = this;

        this._clickEventId = eventCenter.attachDOMEvent(domNode!, 'click', this._clickHandler.bind(this));
    }

    updateState(state: TState[], previous?: readonly TState[], overlap?: IViewportOverlap) {
        if (previous) {
            try {
                const patch = overlap && this._viewportPatch(previous, state, overlap);
                if (patch) {
                    this._patchViewportBlocks(patch);
                    return;
                }
                const reused = this._patchPreviewBlocks(previous, state);
                if (reused)
                    return;
            }
            catch (error) {
                debug.warn(`Preview block reuse failed; rebuilding from state: ${String(error)}`);
            }
        }
        const { muya } = this;
        const candidate = this._newPreviewScope();
        const blocks = this._buildBlocks(state, candidate);
        // Swap the DOM before changing block ownership so a failed replacement leaves the old page valid.
        try {
            this.domNode!.replaceChildren(...blocks.map(block => block.domNode!));
        }
        catch (error) {
            candidate.dispose();
            throw error;
        }
        this.previewScope?.dispose();
        this.previewScope = candidate;
        muya.editor.contentTabs.dispose();
        muya.editor.foldBlocks.dispose();
        muya.ui.hideAllFloatTools();
        for (const child of [...this.children.iterator()]) {
            this.children.remove(child);
            child.parent = null;
            child.domNode?.classList.remove(CLASS_NAMES.MU_FOLDED_CONTENT);
        }
        for (const block of blocks)
            block.parent = this;
        this.children.append(...blocks);
        refreshFoldVisibility(this);
        muya.editor.refreshBlockViews(true);
        muya.editor.syncPreviewVisibility();
    }

    private _viewportPatch(
        previous: readonly TState[],
        next: readonly TState[],
        overlap: IViewportOverlap,
    ): IViewportPatch | undefined {
        if (!overlap.unit)
            return this._siblingPatch(this, previous, next, overlap);
        const current = previous[0];
        const replacement = next[0];
        const root = this.firstChild;
        if (previous.length !== 1 || next.length !== 1 || !root?.isParent()
            || current.name !== replacement.name || root.blockName !== current.name) {
            return;
        }
        if (overlap.unit === 'row') {
            const table = root.firstChild;
            if (current.name !== 'table' || replacement.name !== 'table' || !table?.isParent()
                || JSON.stringify(current.children[0]) !== JSON.stringify(replacement.children[0])) {
                return;
            }
            return this._siblingPatch(table, current.children.slice(1), replacement.children.slice(1), overlap, 1);
        }
        if (!(root instanceof ListBlock) || !isList(current) || !isList(replacement))
            return;
        const stableMeta = (meta: ListBlock['meta']) => JSON.stringify({ ...meta, start: undefined, sourceMarkers: undefined });
        if (stableMeta(current.meta) !== stableMeta(replacement.meta))
            return;
        const patch = this._siblingPatch(root, current.children, replacement.children, overlap);
        if (patch && 'start' in replacement.meta)
            patch.numbering = { list: root, meta: replacement.meta };
        return patch;
    }

    private _siblingPatch(
        parent: Parent,
        previous: readonly TState[],
        next: readonly TState[],
        overlap: IViewportOverlap,
        skip = 0,
    ): IViewportPatch | undefined {
        const equal = (oldIndex: number, newIndex: number) =>
            JSON.stringify(previous[oldIndex]) === JSON.stringify(next[newIndex]);
        let oldStart = overlap.previous;
        let newStart = overlap.next;
        if (!previous[oldStart] || !next[newStart] || !equal(oldStart, newStart))
            return;
        while (oldStart > 0 && newStart > 0 && equal(oldStart - 1, newStart - 1)) {
            oldStart--;
            newStart--;
        }
        let oldEnd = overlap.previous + 1;
        let newEnd = overlap.next + 1;
        while (oldEnd < previous.length && newEnd < next.length && equal(oldEnd, newEnd)) {
            oldEnd++;
            newEnd++;
        }
        const before = next.slice(0, newStart);
        const after = next.slice(newEnd);
        // Definition changes can invalidate the inline state of retained blocks.
        if (JSON.stringify([previous.slice(0, oldStart), previous.slice(oldEnd), before, after]).includes(']:'))
            return;
        const retained = parent.find(skip + oldStart);
        if (!retained?.isParent() || parent.length() !== previous.length + skip)
            return;
        const removed = [
            ...parent.children.iterator(parent.find(skip), oldStart),
            ...parent.children.iterator(parent.find(skip + oldEnd), previous.length - oldEnd),
        ];
        return { parent, retained, removed, before, after };
    }

    private _patchViewportBlocks({ parent, retained, removed, before, after, numbering }: IViewportPatch): void {
        const added = this._buildBlocks([...before, ...after], this.previewScope!);
        if (numbering) {
            numbering.list.meta = numbering.meta;
            numbering.list.domNode!.setAttribute('start', String(numbering.meta.start));
        }
        for (const block of removed)
            block.remove(ChangeSource.Api);
        for (const block of added.slice(0, before.length))
            parent.insertBefore(block, retained, ChangeSource.Api);
        for (const block of added.slice(before.length))
            parent.insertBefore(block, null, ChangeSource.Api);
        this.muya.editor.refreshBlockViews();
    }

    private _patchPreviewBlocks(previous: readonly TState[], next: readonly TState[]): boolean {
        const equal = (index: number, nextIndex: number) =>
            JSON.stringify(previous[index]) === JSON.stringify(next[nextIndex]);
        let first = 0;
        const shared = Math.min(previous.length, next.length);
        while (first < shared && equal(first, first))
            first++;
        let oldEnd = previous.length;
        let newEnd = next.length;
        while (oldEnd > first && newEnd > first && equal(oldEnd - 1, newEnd - 1)) {
            oldEnd--;
            newEnd--;
        }
        if (first === oldEnd && first === newEnd)
            return true;
        if (oldEnd + newEnd - 2 * first > 32)
            return false;

        const changed = next.slice(first, newEnd);
        // A changed reference definition can affect inline rendering outside the replaced blocks.
        if (JSON.stringify([previous.slice(first, oldEnd), changed]).includes(']:'))
            return false;

        const replacements = this._buildBlocks(changed, this.previewScope!);
        const following = this.find(oldEnd) as Parent | null;
        const removed = [...this.children.iterator(this.find(first), oldEnd - first)];
        for (const block of removed)
            block.remove(ChangeSource.Api);
        for (const block of replacements)
            this.insertBefore(block, following, ChangeSource.Api);
        this.muya.editor.refreshBlockViews();
        return true;
    }

    /** One undo step, preserving adjacent block instances; the caller restores the replacement's selection. */
    replaceBlock(block: Parent, states: TState[]): Parent[] {
        const { muya } = this;
        return muya.transact(() => {
            muya.ui.hideAllFloatTools();
            const replacements = states.map(state => ScrollPage.loadBlock(state.name).create(muya, state));
            for (const replacement of replacements)
                this.insertBefore(replacement, block);
            block.remove();
            return replacements;
        });
    }

    queryBlock(path: TBlockPath) {
        if (path.length === 0)
            return this;

        const p = path.shift() as number;
        const block = this.find(p) as Parent & { queryBlock: (p: TBlockPath) => Parent | Content | undefined };
        return block && path.length ? block.queryBlock(path) : block;
    }

    updateRefLinkAndImage(label: string) {
        // Labels match case-insensitively with whitespace runs collapsed
        // (CommonMark), and may contain regex metacharacters such as `c++`.
        const pattern = label
            .trim()
            .split(/\s+/)
            .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('\\s+');
        const REG = new RegExp(`\\[\\s*${pattern}\\s*\\](?!:)`, 'i');

        this.breadthFirstTraverse((node) => {
            if (node.isContent() && REG.test(node.text))
                node.update();
        });
    }

    handleBlurFromContent(block: Content) {
        this._blurFocus.blur = block;
        requestAnimationFrame(this._updateActiveStatus);
    }

    handleFocusFromContent(block: Content) {
        this._blurFocus.focus = block;
        requestAnimationFrame(this._updateActiveStatus);
    }

    private _updateActiveStatus = () => {
        if (this.muya.isReadOnly) {
            this._blurFocus = { blur: null, focus: null };
            return;
        }
        const { blur, focus } = this._blurFocus;

        if (blur == null && focus == null)
            return;

        let needBlurBlocks: Parent[] = [];
        let needFocusBlocks: Parent[] = [];
        let block;

        if (blur && focus) {
            needFocusBlocks = focus.getAncestors();
            block = blur.parent;
            while (block && block.isParent && block.isParent() && !needFocusBlocks.includes(block)) {
                needBlurBlocks.push(block);
                block = block.parent;
            }
        }
        else if (blur) {
            needBlurBlocks = blur.getAncestors();
        }
        else if (focus) {
            needFocusBlocks = focus.getAncestors();
        }

        if (needBlurBlocks.length) {
            needBlurBlocks.forEach((b) => {
                b.active = false;
            });
        }

        if (needFocusBlocks.length) {
            needFocusBlocks.forEach((b) => {
                b.active = true;
            });
        }

        this._blurFocus = {
            blur: null,
            focus: null,
        };
    };

    // Create a new paragraph if click the blank area in editor.
    private _clickHandler(event: Event) {
        if (this.muya.isReadOnly)
            return;
        if (!isMouseEvent(event) || !isHTMLElement(event.target))
            return;

        const target = event.target;

        if (target[BLOCK_DOM_PROPERTY] === this) {
            const lastChild = this.lastChild as Parent;
            const lastContentBlock = lastChild.lastContentInDescendant()!;
            const { clientY } = event;
            const lastChildDom = lastChild.domNode;
            const { bottom } = lastChildDom!.getBoundingClientRect();

            if (clientY > bottom) {
                if (
                    lastChild.blockName === 'paragraph'
                    && lastContentBlock.text === ''
                ) {
                    lastContentBlock.setCursor(0, 0);
                }
                else {
                    const state = {
                        name: 'paragraph',
                        text: '',
                    };
                    const newNode = ScrollPage.loadBlock(state.name).create(
                        this.muya,
                        state,
                    );
                    this.append(newNode, ChangeSource.User);
                    const cursorBlock = newNode.lastContentInDescendant();
                    cursorBlock.setCursor(0, 0, true);
                }
            }
        }
    }
}
