import type { Muya } from '../../muya';
import { imageLayoutAt } from '../../inline/imageLayoutTarget';
import { SelectionType } from '../../selection/types';
import BaseFloat from '../baseFloat';
import { iconPaths } from './config';
import './index.css';

type Picture = NonNullable<ReturnType<typeof imageLayoutAt>>;

function pictureUnderPointer(target: Element) {
    const wrapper = target.closest<HTMLElement>('.mu-inline-image, .mu-embedded-picture');
    if (wrapper)
        return wrapper;
    if (target.matches('.mu-image-marked-text + img'))
        return target;
    return null;
}

export class ImageToolBar extends BaseFloat {
    static pluginName = 'imageToolbar';
    private _picture?: Picture;
    private _leaveTimer?: ReturnType<typeof setTimeout>;

    constructor(muya: Muya, options = {}) {
        super(muya, 'mu-image-toolbar', { placement: 'top', offsetOptions: { mainAxis: 6 }, showArrow: false, ...options });
        this.floatBox!.classList.add('mu-image-toolbar-container');
        this.floatBox!.inert = true;
        this.container!.setAttribute('role', 'toolbar');
        this.listen();
    }

    override listen() {
        super.listen();
        const { eventCenter, domNode } = this.muya;
        const box = this.floatBox!;
        eventCenter.on('selection-change', ({ selection }) => {
            const selected = selection?.kind === SelectionType.IMAGE ? selection.context?.domNode : null;
            if (selected && !this.muya.isReadOnly)
                this._open(selected);
            else if (!this._picture?.element.isConnected || this.muya.isReadOnly)
                this.hide();
        });
        eventCenter.attachDOMEvent(document, 'mouseover', (event) => {
            if (!(event instanceof MouseEvent) || event.buttons || !(event.target instanceof Element))
                return;
            clearTimeout(this._leaveTimer);
            if (box.contains(event.target))
                return;
            const target = domNode.contains(event.target) ? pictureUnderPointer(event.target) : null;
            if (target)
                this._open(target);
            else if (this.status && !this._picture?.element.matches('.mu-inline-image-selected') && !box.matches(':focus-within'))
                this._leaveTimer = setTimeout(() => this.hide(), 220);
        });
        eventCenter.attachDOMEvent(document, 'mousedown', (event) => {
            if (event.target instanceof Element && event.target.closest('.mu-transformer'))
                this.hide();
        });
        eventCenter.attachDOMEvent(domNode, 'dragstart', () => this.hide());
        eventCenter.attachDOMEvent(domNode, 'contextmenu', () => this.hide());
        eventCenter.attachDOMEvent(domNode, 'focusin', (event) => {
            if (event.target instanceof HTMLElement && event.target.matches('.mu-embedded-picture'))
                this._open(event.target);
        });
        eventCenter.attachDOMEvent(domNode, 'keydown', (event) => {
            if (!(event instanceof KeyboardEvent) || event.key !== 'F10' || !event.altKey)
                return;
            const anchor = document.getSelection()?.anchorNode;
            const origin = anchor instanceof Element ? anchor : anchor?.parentElement;
            const current = domNode.querySelector<HTMLElement>('.mu-inline-image-selected, .mu-embedded-picture:focus')
                ?? origin?.closest('.mu-content')?.querySelector<HTMLElement>('.mu-inline-image, .mu-embedded-picture, .mu-image-marked-text + img');
            if (current)
                this._open(current);
            if (this.status) {
                event.preventDefault();
                box.querySelector('button')?.focus();
            }
        });
        eventCenter.attachDOMEvent(box, 'keydown', (event) => {
            // 编辑器仍持有图片选区时，Enter 与 Space 应交给工具栏内获得焦点的控件。
            event.stopPropagation();
            if (event instanceof KeyboardEvent && event.key === 'Escape') {
                this.hide();
                domNode.focus({ preventScroll: true });
            }
        });
    }

    private _open(target: Element) {
        if (this.status && (this._picture?.element === target || this._picture?.reference === target))
            return;
        const picture = imageLayoutAt(this.muya, target);
        if (!picture) {
            this.hide();
            return;
        }
        const { menu, reference, edit, remove } = picture;
        const bar = this.container!;
        this._picture = picture;
        bar.replaceChildren();
        bar.setAttribute('aria-label', menu.label);
        this.floatBox!.inert = false;
        if (edit)
            this._addButton('edit', this.muya.i18n.t('Edit Image'), edit);
        for (const item of menu.choices) {
            const button = this._addButton(item.value, item.label, item.apply);
            button.disabled = !item.enabled;
            button.setAttribute('aria-pressed', String(item.checked));
            if (!item.enabled && item.value.startsWith('wrap-'))
                button.title = this.muya.i18n.t('Place the image at the start of a paragraph to wrap text');
        }
        const image = picture.element;
        const width = image.closest('.mu-content')?.clientWidth ?? 0;
        if (picture.layout.startsWith('wrap-') && (getComputedStyle(image).float === 'none' || width - image.offsetWidth < 208)) {
            const hint = document.createElement('span');
            hint.className = 'layout-hint';
            hint.textContent = this.muya.i18n.t('Not enough room to wrap text');
            bar.append(hint);
        }
        this._addButton('delete', this.muya.i18n.t('Remove Image'), remove);
        this.show(reference);
    }

    private _addButton(type: string, title: string, action: () => void) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `item ${type}`;
        button.title = title;
        button.setAttribute('aria-label', title);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', iconPaths[type]);
        svg.append(path);
        button.append(svg);
        button.onmousedown = event => event.preventDefault();
        button.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.muya.ui.hideAllFloatTools();
            action();
        };
        this.container!.append(button);
        return button;
    }

    override hide() {
        clearTimeout(this._leaveTimer);
        this._picture = undefined;
        this.floatBox!.inert = true;
        super.hide();
    }

    override destroy() {
        clearTimeout(this._leaveTimer);
        super.destroy();
    }
}
