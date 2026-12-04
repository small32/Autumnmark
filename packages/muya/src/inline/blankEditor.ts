import type Content from '../block/base/content';
import type { Muya } from '../muya';
import { decodeHTML } from 'entities';
import { findContentDOM, getOffsetOfParagraph } from '../selection/dom';
import { BLANK_PLACEHOLDER, encodeBlankText } from '../utils/documentFields';
import { getBlock } from '../utils/dom';

const BLANK_SELECTOR = 'u.mu-inline-blank[data-blank-length]';

interface IActiveBlank {
    block: Content;
    input: HTMLInputElement;
    start: number;
    value: string;
    opening: string;
    closing: string;
}

export class InlineBlankEditor {
    private _active: IActiveBlank | null = null;

    constructor(private _muya: Muya) {
        const { domNode, eventCenter } = _muya;
        const activate = (event: Event) => {
            if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ')
                return;
            if (!(event.target instanceof Element) || (event instanceof MouseEvent && event.shiftKey))
                return;
            const target = event.target.closest<HTMLElement>(BLANK_SELECTOR);
            if (!target)
                return;
            event.preventDefault();
            event.stopPropagation();
            this._open(target);
        };
        eventCenter.attachDOMEvent(domNode, 'click', activate, true);
        eventCenter.attachDOMEvent(domNode, 'keydown', activate, true);
        eventCenter.attachDOMEvent(domNode.ownerDocument, 'scroll', () => this._position(), true);
        eventCenter.subscribe('read-only-changed', () => this.close());
        eventCenter.subscribe('json-change', () => this._position());
    }

    openAt(block: Content, offset: number): void {
        const target = block.domNode && this._targetAt(block.domNode, offset);
        if (target)
            this._open(target);
    }

    close(): void {
        const active = this._active;
        this._active = null;
        active?.input.remove();
    }

    private _targetAt(content: HTMLElement, start: number): HTMLElement | undefined {
        return Array.from(content.querySelectorAll<HTMLElement>(BLANK_SELECTOR))
            .find(target => getOffsetOfParagraph(target, content) === start);
    }

    private _open(target: HTMLElement): void {
        const content = findContentDOM(target);
        const block = getBlock(content);
        const opening = target.previousElementSibling?.textContent;
        const closing = target.nextElementSibling?.textContent;
        if (!this._muya.canMutate || !content || !block?.isContent() || !opening || !closing)
            return;

        this.close();
        const start = getOffsetOfParagraph(target, content);
        const value = block.text.slice(start, start + Number(target.dataset.blankLength));
        const input = content.ownerDocument.createElement('input');
        input.className = 'mu-blank-editor';
        input.type = 'text';
        input.setAttribute('aria-label', this._muya.i18n.t('Fill in the blank'));
        input.placeholder = BLANK_PLACEHOLDER;
        input.value = value === BLANK_PLACEHOLDER ? '' : decodeHTML(value);
        const active = { block, input, start, value, opening, closing };
        this._active = active;
        this._muya.domNode.append(input);

        input.addEventListener('input', (event) => {
            event.stopPropagation();
            if (!(event instanceof InputEvent) || !event.isComposing)
                this._write(active);
        });
        input.addEventListener('compositionstart', event => event.stopPropagation());
        input.addEventListener('compositionend', (event) => {
            event.stopPropagation();
            this._write(active);
        });
        input.addEventListener('blur', () => {
            if (this._active === active)
                this.close();
        });
        // Keep native field clipboard and text edits out of Muya's document clipboard handlers.
        for (const type of ['copy', 'cut', 'paste', 'beforeinput'])
            input.addEventListener(type, event => event.stopPropagation());
        input.addEventListener('keydown', (event) => {
            if (!(event.ctrlKey || event.metaKey) || /^[acvxyz]$/i.test(event.key))
                event.stopPropagation();
            if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape'))
                return;
            event.preventDefault();
            const end = active.start + active.value.length + active.closing.length;
            this.close();
            if (this._muya.isBlockInDocument(block))
                block.setCursor(end, end, true);
        });
        this._position();
        input.focus({ preventScroll: true });
        input.select();
    }

    private _write(active: IActiveBlank): void {
        const { block, start, value, opening, closing } = active;
        const end = start + value.length;
        if (this._active !== active || !this._muya.canMutate || !this._muya.isBlockInDocument(block)
            || block.text.slice(start - opening.length, end + closing.length) !== opening + value + closing) {
            if (this._active === active)
                this.close();
            return;
        }
        const replacement = encodeBlankText(active.input.value);
        if (replacement === value)
            return;
        block.replaceTextRange(start, end, replacement);
        active.value = replacement;
        block.update();
        this._position();
    }

    private _position(): void {
        const active = this._active;
        if (!active)
            return;
        const { block, input, start } = active;
        const target = block.domNode?.isConnected && this._targetAt(block.domNode, start);
        const { opening, closing, value } = active;
        if (!target || block.text.slice(start - opening.length, start + value.length + closing.length) !== opening + value + closing) {
            this.close();
            return;
        }
        const bounds = target.getBoundingClientRect();
        const viewport = target.ownerDocument.documentElement.clientWidth;
        input.style.top = `${bounds.top + (bounds.height - input.offsetHeight) / 2}px`;
        input.style.left = `${Math.max(0, Math.min(bounds.left, viewport - input.offsetWidth))}px`;
    }
}
