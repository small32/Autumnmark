import type { Middleware, MiddlewareData, Placement, ReferenceElement } from '@floating-ui/dom';
import type { Muya } from '../../index';
import type { IBaseOptions } from '../types';
import type { Ui } from '../ui';
import type { IEditorViewportConstraintData } from '../utils/editorViewport';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { EVENT_KEYS } from '../../config';

import { isHTMLElement, isKeyboardEvent, noop } from '../../utils';
import { findScrollContainer } from '../../utils/dom';
import { EDITOR_VIEWPORT_MIDDLEWARE_NAME } from '../utils/editorViewport';

import './index.css';

function defaultOptions() {
    return {
        placement: 'bottom-start' as Placement,
        offsetOptions: {
            mainAxis: 10,
            crossAxis: 0,
            alignmentAxis: 0,
        },
        showArrow: false,
    };
}

const BUTTON_GROUP = ['mu-table-drag-bar', 'mu-front-button'];

// The UI registry is optional: hosts may provide a partial stand-in.
function isUiRegistry(value: unknown): value is Ui {
    if (!value || typeof value !== 'object')
        return false;

    const registry = value as { registerFloat?: unknown; unregisterFloat?: unknown };

    return typeof registry.registerFloat === 'function'
        && typeof registry.unregisterFloat === 'function';
}

abstract class BaseFloat {
    protected options: IBaseOptions;
    public status: boolean = false;
    public capturesContentKeydown = false;
    public floatBox: HTMLElement | null = null;
    public container: HTMLElement | null = null;
    private _lastScrollTop: number | null = null;
    protected cb: (...args: unknown[]) => void = noop;

    private _cleanup: (() => void) | null = null;
    private _resizeObserver: ResizeObserver | null = null;

    constructor(
        public muya: Muya,
        public name: string,
        options = {},
    ) {
        this.options = Object.assign({}, defaultOptions(), options);
        this.init();
        // Register with the UI registry so `hideAllFloatTools` can also reach
        // floats that are still queued to open (they are not in `shownFloat`
        // yet, so a pending open would survive a blur or a teardown).
        const ui = this._ui();
        if (ui && typeof ui.registerFloat === 'function')
            ui.registerFloat(this);
    }

    private _ui(): Ui | undefined {
        const candidate: unknown = (this.muya as { ui?: unknown }).ui;

        return isUiRegistry(candidate) ? candidate : undefined;
    }

    init() {
        const floatBox = document.createElement('div');
        const container = document.createElement('div');
        // Use to remember which float container is shown.
        container.classList.add(this.name);
        container.classList.add('mu-float-container');
        floatBox.classList.add('mu-float-wrapper');

        floatBox.appendChild(container);
        document.body.appendChild(floatBox);

        this.floatBox = floatBox;
        this.container = container;

        // Since the size of the container is not fixed and changes according to the change of content,
        // the floatBox needs to set the size according to the container size
        const resizeObserver = (this._resizeObserver = new ResizeObserver(() => {
            // Use requestAnimationFrame to avoid "ResizeObserver loop completed" warning
            requestAnimationFrame(() => {
                const { offsetWidth, offsetHeight } = container;

                Object.assign(floatBox.style, {
                    width: `${offsetWidth}px`,
                    height: `${offsetHeight}px`,
                });
            });
        }));

        resizeObserver.observe(container);
    }

    listen() {
        const { eventCenter, domNode } = this.muya;
        const { floatBox } = this;

        const keydownHandler = (event: Event) => {
            if (isKeyboardEvent(event) && event.key === EVENT_KEYS.Escape)
                this.hide();
        };

        /**
         * After the editor scrolls vertically beyond a certain range,
         * it means that the user's focus is no longer on the float box,
         * so the float box needs to be hidden.
         */
        const scrollHandler = (event: Event) => {
            if (!isHTMLElement(event.target))
                return;
            if (typeof this._lastScrollTop !== 'number') {
                this._lastScrollTop = event.target.scrollTop;

                return;
            }

            // only when scroll distance great than 50px, then hide the float box.
            if (
                this.status
                && Math.abs(event.target.scrollTop - this._lastScrollTop) > 50
            ) {
                this.hide();
            }
        };

        eventCenter.attachDOMEvent(document, 'click', this.hide.bind(this));
        eventCenter.attachDOMEvent(floatBox!, 'click', (event) => {
            event.stopPropagation();
            event.preventDefault();
        });
        eventCenter.attachDOMEvent(domNode, 'keydown', keydownHandler);
        eventCenter.attachDOMEvent(findScrollContainer(domNode), 'scroll', scrollHandler);
    }

    hide() {
        if (!this.status)
            return;

        const { eventCenter } = this.muya;
        const { floatBox } = this;
        this.status = false;

        if (this._cleanup) {
            this._cleanup();
            this._cleanup = null;
        }

        if (floatBox) {
            Object.assign(floatBox.style, {
                opacity: 0,
                top: '-9999px',
                left: '-9999px',
            });
        }

        this.cb = noop;
        this._lastScrollTop = null;

        if (BUTTON_GROUP.includes(this.name))
            eventCenter.emit('muya-float-button', this, false);
        else eventCenter.emit('muya-float', this, false);
    }

    protected getPositionMiddleware(): Middleware[] {
        return [offset(this.options.offsetOptions), flip(), shift({ padding: 8 })];
    }

    protected startAutoUpdate(
        reference: ReferenceElement,
        floatBox: HTMLElement,
        update: () => void,
    ): () => void {
        return autoUpdate(reference, floatBox, update);
    }

    protected isPositionValid(middlewareData: MiddlewareData): boolean {
        const constraint = middlewareData[EDITOR_VIEWPORT_MIDDLEWARE_NAME] as IEditorViewportConstraintData | undefined;
        return !middlewareData.hide?.referenceHidden && !constraint?.clipped;
    }

    // `cb` is a generic "selection made" callback. Concrete floats invoke it
    // with their own argument tuple (e.g. emojiSelector → `(item)`,
    // tableChessboard → `(row, column)`). `never[]` in the contravariant
    // arg position accepts any concrete callback shape.
    show(reference: ReferenceElement, cb: (...args: never[]) => void = noop) {
        // Queued selection notifications must not reopen tools over a text drop target.
        if (this.muya.isReadOnly || this.muya.editor?.textDrag?.isDragging)
            return;
        const { floatBox } = this;
        const { eventCenter } = this.muya;
        const { placement } = this.options;
        if (!floatBox) {
            throw new Error('The float box is not existed.');
        }
        if (this._cleanup) {
            this._cleanup();
            this._cleanup = null;
        }

        // `cb` is declared with `never[]` args at the parameter so any
        // concrete callback shape is accepted; the field stores it as
        // `unknown[]` so internal call sites can forward arbitrary args.
        this.cb = cb as (...args: unknown[]) => void;

        let pass = 0;
        const cleanup = this.startAutoUpdate(reference, floatBox, () => {
            const currentPass = ++pass;
            computePosition(reference, floatBox, {
                placement,
                middleware: this.getPositionMiddleware(),
            }).then(({ x, y, middlewareData }) => {
                // 异步定位可能乱序返回，旧结果不能覆盖新位置或重新显示已关闭的浮层。
                if (this._cleanup !== cleanup || currentPass !== pass)
                    return;
                if (!this.isPositionValid(middlewareData)) {
                    this.hide();
                    return;
                }
                Object.assign(floatBox.style, {
                    left: `${x}px`,
                    top: `${y}px`,
                    opacity: 1,
                });
            });
        });
        this._cleanup = cleanup;

        this.status = true;

        if (BUTTON_GROUP.includes(this.name))
            eventCenter.emit('muya-float-button', this, true);
        else eventCenter.emit('muya-float', this, true);
    }

    destroy() {
        const ui = this._ui();
        if (ui && typeof ui.unregisterFloat === 'function')
            ui.unregisterFloat(this);

        if (this.container && this._resizeObserver)
            this._resizeObserver.unobserve(this.container);

        if (this._cleanup) {
            this._cleanup();
            this._cleanup = null;
        }

        this.floatBox?.remove();
    }
}

export default BaseFloat;
