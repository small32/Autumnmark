const BUFFER_VIEWPORTS = 2;
const MIN_BUFFER_PX = 1200;
const BLOCKS_PER_FRAME = 4;

export class ViewportLayoutBuffer {
    private _active = false;
    private _connectFrame: number | null = null;
    private _frame: number | null = null;
    private _visibility: IntersectionObserver | null = null;
    private _sizes: ResizeObserver | null = null;
    private _children: MutationObserver | null = null;
    private readonly _queued = new Map<HTMLElement, number>();
    private readonly _buffered = new Set<HTMLElement>();

    constructor(private readonly _page: HTMLElement, private readonly _viewport: HTMLElement) {}

    start(): void {
        if (this._active || typeof IntersectionObserver !== 'function')
            return;
        this._active = true;
        // Let the initial viewport paint before promoting nearby, still clipped blocks.
        this._connectFrame = requestAnimationFrame(() => {
            this._connectFrame = requestAnimationFrame(() => {
                this._connectFrame = null;
                this._connect();
            });
        });
    }

    stop(): void {
        if (!this._active)
            return;
        this._active = false;
        if (this._connectFrame !== null)
            cancelAnimationFrame(this._connectFrame);
        if (this._frame !== null)
            cancelAnimationFrame(this._frame);
        this._connectFrame = this._frame = null;
        this._visibility?.disconnect();
        this._sizes?.disconnect();
        this._children?.disconnect();
        this._visibility = this._sizes = this._children = null;
        for (const block of this._buffered)
            block.classList.remove('mu-layout-buffered');
        this._queued.clear();
        this._buffered.clear();
    }

    private _connect(): void {
        if (!this._page.isConnected)
            return;
        const margin = Math.max(MIN_BUFFER_PX, this._viewport.clientHeight * BUFFER_VIEWPORTS);
        this._visibility = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const block = entry.target;
                if (!(block instanceof HTMLElement) || block.parentElement !== this._page)
                    continue;
                if (entry.isIntersecting && !this._buffered.has(block)) {
                    const { boundingClientRect, rootBounds } = entry;
                    const distance = rootBounds
                        ? Math.max(0, rootBounds.top + margin - boundingClientRect.bottom, boundingClientRect.top - (rootBounds.bottom - margin))
                        : 0;
                    this._queued.set(block, distance);
                }
                else if (!entry.isIntersecting) {
                    this._release(block);
                }
            }
            this._schedule();
        }, { root: this._viewport, rootMargin: `${margin}px 0px` });

        if (typeof ResizeObserver === 'function') {
            this._sizes = new ResizeObserver((entries) => {
                for (const entry of entries) {
                    const target = entry.target;
                    const height = entry.contentBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
                    if (target instanceof HTMLElement && this._buffered.has(target) && height > 0)
                        target.style.setProperty('--mu-retained-block-size', `${height}px`);
                }
            });
        }
        for (const block of this._page.children)
            this._visibility.observe(block);
        this._children = new MutationObserver((records) => {
            for (const record of records) {
                for (const removed of record.removedNodes) {
                    if (removed instanceof HTMLElement && removed.parentElement !== this._page) {
                        this._visibility?.unobserve(removed);
                        this._release(removed);
                    }
                }
                for (const added of record.addedNodes) {
                    if (added instanceof HTMLElement && added.parentElement === this._page)
                        this._visibility?.observe(added);
                }
            }
        });
        this._children.observe(this._page, { childList: true });
    }

    private _release(block: HTMLElement): void {
        this._queued.delete(block);
        if (this._buffered.has(block)) {
            this._buffered.delete(block);
            this._sizes?.unobserve(block);
            block.classList.remove('mu-layout-buffered');
        }
    }

    private _schedule(): void {
        if (!this._active || this._frame !== null || !this._queued.size)
            return;
        this._frame = requestAnimationFrame(() => {
            this._frame = null;
            const nearest = [...this._queued].sort((a, b) => a[1] - b[1]).slice(0, BLOCKS_PER_FRAME);
            for (const [block] of nearest) {
                this._queued.delete(block);
                if (block.parentElement !== this._page)
                    continue;
                this._buffered.add(block);
                block.classList.add('mu-layout-buffered');
                this._sizes?.observe(block);
            }
            this._schedule();
        });
    }
}
