import type { Middleware } from '@floating-ui/dom';
import type { VNode } from 'snabbdom';
import type HTMLBlock from '../../block/commonMark/html';
import type DiagramBlock from '../../block/extra/diagram';
import type MathBlock from '../../block/extra/math';
import type { Muya } from '../../index';
import type { IPreviewToolIcon } from './config';
import { offset } from '@floating-ui/dom';
import { ScrollPage } from '../../block/scrollPage';
import { BLOCK_DOM_PROPERTY } from '../../config';
import { h, patch } from '../../utils/snabbdom';
import BaseFloat from '../baseFloat';
import { constrainToEditorViewport, isPointerInEditorViewport, onMouseMoveFrame } from '../utils/editorViewport';
import { PREVIEW_BLOCK_NAMES, previewToolBarItems } from './config';

import './index.css';

const INSET = 5;

const defaultOptions = {
    placement: 'right-start' as const,
    offsetOptions: {
        mainAxis: 0,
        crossAxis: INSET,
        alignmentAxis: 0,
    },
    showArrow: false,
};

type TPreviewBlock = HTMLBlock | MathBlock | DiagramBlock;

export interface IPreviewDiagramPayload {
    type: string;
    code: string;
    preview: HTMLElement;
    label: string | null;
}

export class PreviewToolBar extends BaseFloat {
    static pluginName = 'previewTools';
    private _oldVNode: VNode | null = null;
    private _block: TPreviewBlock | null = null;
    private _reference: Element | null = null;
    private _hasRenderedMedia = false;
    private _language: string | undefined;
    private _iconContainer: HTMLDivElement = document.createElement('div');
    private _cancelHover: (() => void) | null = null;

    constructor(muya: Muya, options = {}) {
        const name = 'mu-preview-tools';
        const opts = Object.assign({}, defaultOptions, options);
        super(muya, name, opts);
        this.options = opts;
        this.container?.appendChild(this._iconContainer);
        this.floatBox?.classList.add('mu-preview-tools-container');
        this.listen();
    }

    protected override getPositionMiddleware(): Middleware[] {
        return [
            offset(this.options.offsetOptions),
            constrainToEditorViewport(),
        ];
    }

    override listen() {
        const { eventCenter } = this.muya;
        super.listen();

        const handler = onMouseMoveFrame((event) => {
            if (!isPointerInEditorViewport(event, this.muya.domNode, this.floatBox)
                || this.muya.isReadOnly || this.muya.editor?.textDrag?.isDragging) {
                this.hide();
                return;
            }

            const { x, y } = event;
            const elements = document.elementsFromPoint(x, y);
            const [topmost] = elements;
            if (this.status && topmost && this.floatBox?.contains(topmost))
                return;

            const container = elements.find(
                ele =>
                    ele[BLOCK_DOM_PROPERTY]
                    && this.muya.domNode.contains(ele)
                    && PREVIEW_BLOCK_NAMES.has((ele[BLOCK_DOM_PROPERTY] as TPreviewBlock).blockName),
            );
            const block = container?.[BLOCK_DOM_PROPERTY] as TPreviewBlock | undefined;
            if (!container || !block || block.active || (block.blockName === 'html-block' && this.muya.options.disableHtml)) {
                this.hide();
                return;
            }

            const reference = container.querySelector(':scope > .mu-diagram-preview-panel') ?? container;
            this._showBlockTools(block, reference);
        });
        this._cancelHover = handler.cancel;

        eventCenter.attachDOMEvent(document, 'mousemove', handler);
    }

    // The float outlives the hover, and the block it was built for can be
    // deleted while this reference is the only thing still holding its DOM.
    override hide() {
        this._cancelHover?.();
        super.hide();
        this._block = null;
        this._reference = null;
    }

    override destroy() {
        this._cancelHover?.();
        this._cancelHover = null;
        super.destroy();
    }

    private _showBlockTools(block: TPreviewBlock, reference: Element) {
        const hasRenderedMedia = block.blockName === 'diagram'
            && !!this._previewNode(block)?.querySelector('svg, img');
        const language = this.muya.i18n.lang;
        // A diagram can finish rendering while the pointer is still inside the same block.
        if (this.status && this._block === block && this._reference === reference
            && this._hasRenderedMedia === hasRenderedMedia && this._language === language) {
            return;
        }

        this._block = block;
        this._reference = reference;
        this._hasRenderedMedia = hasRenderedMedia;
        this._language = language;
        this.render();
        this._tuckInsideBlock();
        this.show(reference);
    }

    // `right-start` puts the float's left edge on the block's right edge; a
    // negative mainAxis pulls it back inside the block's top-right corner.
    // Measured after `render()` and before `show()`, so the first
    // `computePosition` already sees the size this toolbar will have.
    private _tuckInsideBlock() {
        const width = this.container?.offsetWidth ?? 0;
        const height = this.container?.offsetHeight ?? 0;
        if (this.floatBox) {
            if (width > 0)
                this.floatBox.style.width = `${width}px`;
            if (height > 0)
                this.floatBox.style.height = `${height}px`;
        }
        this.options.offsetOptions = {
            mainAxis: -(width + INSET),
            crossAxis: INSET,
            alignmentAxis: 0,
        };
    }

    private _previewNode(block = this._block): HTMLElement | null {
        return (block?.attachments?.head?.domNode as HTMLElement | undefined) ?? null;
    }

    private _items(): IPreviewToolIcon[] {
        const { _block: block } = this;
        if (!block)
            return [];

        return previewToolBarItems(block.blockName, this._hasRenderedMedia);
    }

    render() {
        const { _iconContainer: iconContainer, _oldVNode: oldVNode } = this;
        const { i18n } = this.muya;
        const children = this._items().map((i) => {
            const iconWrapperSelector = 'div.icon-wrapper';
            const icon = h(
                'i.icon',
                h(
                    'i.icon-inner',
                    {
                        style: {
                            'background': `url(${i.icon}) no-repeat`,
                            'background-size': '100%',
                        },
                    },
                    '',
                ),
            );
            const iconWrapper = h(iconWrapperSelector, icon);

            const itemSelector = `li.item.${i.type}`;

            return h(
                itemSelector,
                {
                    attrs: {
                        title: i18n.t(i.tooltip),
                    },
                    on: {
                        click: (event) => {
                            this.selectItem(event, i);
                        },
                    },
                },
                [iconWrapper],
            );
        });

        const vnode = h('ul', children);

        if (oldVNode)
            patch(oldVNode, vnode);
        else
            patch(iconContainer, vnode);

        this._oldVNode = vnode;
    }

    selectItem(event: Event, i: IPreviewToolIcon) {
        event.preventDefault();
        const { _block: block } = this;
        let cursorBlock = null;
        switch (i.type) {
            case 'view': {
                const preview = this._previewNode();
                const diagram = block as DiagramBlock;
                if (preview) {
                    this.muya.eventCenter.emit('preview-diagram', {
                        type: diagram.meta.type,
                        code: diagram.firstContentInDescendant()?.text ?? '',
                        preview,
                        label: preview.getAttribute('aria-label'),
                    } satisfies IPreviewDiagramPayload);
                }
                break;
            }

            case 'edit': {
                cursorBlock = block!.firstContentInDescendant();
                break;
            }

            case 'delete': {
                const state = {
                    name: 'paragraph',
                    text: '',
                };

                const newBlock = ScrollPage.loadBlock('paragraph').create(
                    this.muya,
                    state,
                );
                block!.replaceWith(newBlock);
                cursorBlock = newBlock.firstContentInDescendant();
                break;
            }
        }

        if (cursorBlock)
            cursorBlock.setCursor(0, 0);

        this.hide();
    }
}
