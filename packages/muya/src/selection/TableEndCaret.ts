import type Content from '../block/base/content';
import type Table from '../block/gfm/table';
import type { Muya } from '../muya';
import type { ITableEndSelection, ITableEndSelectionState } from './types';
import { ScrollPage } from '../block/scrollPage';
import { findScrollContainer } from '../utils/dom';
import { buildAffiliation } from './affiliation';
import { getCursorCoords } from './cursorCoords';

/** The native range sits after the grid. Its visible caret follows the last cell through resizing and scrolling. */
export default class TableEndCaret {
    private _table: Table | null = null;
    private _marker = document.createElement('span');

    constructor(private _muya: Muya) {
        this._marker.className = 'mu-table-end-caret mu-copy-remove mu-output-remove';
        this._marker.contentEditable = 'false';
        this._marker.setAttribute('aria-hidden', 'true');
        const { domNode, eventCenter } = _muya;
        const onInput = (event: Event) => {
            const table = this.activeTable;
            if (!table || event.target !== domNode || event.defaultPrevented)
                return;
            if (event instanceof KeyboardEvent)
                handleTableEndKeydown(table, event);
            else if (event instanceof InputEvent)
                this._beforeInput(table, event);
            else if (event.type === 'compositionstart')
                this.startTextInput(table);
        };
        for (const type of ['keydown', 'beforeinput', 'compositionstart'])
            eventCenter.attachDOMEvent(domNode, type, onInput, true);
    }

    resolve(state: ITableEndSelectionState): ITableEndSelection | null {
        const block = this._muya.editor.scrollPage?.queryBlock([...state.tablePath]);
        if (block?.blockName !== 'table')
            return null;
        const table = block as Table;
        const coords = table === this._table && this._marker.isConnected ? this._marker.getBoundingClientRect() : null;
        return {
            ...state,
            context: {
                table,
                cursorCoords: coords,
                selectionCoords: coords,
                affiliation: buildAffiliation(table.lastContentInDescendant()),
            },
        };
    }

    get activeTable(): Table | null {
        const table = this._table;
        if (!table || this._muya.isReadOnly)
            return null;
        const native = table.domNode?.ownerDocument.getSelection();
        if (native?.isCollapsed && native.anchorNode === table.domNode
            && native.anchorNode?.childNodes[native.anchorOffset - 1] === table.firstChild?.domNode) {
            return table;
        }
        return null;
    }

    place(table: Table, preserveFocus: boolean, preventScroll: boolean) {
        this._table = table;
        if (preserveFocus)
            return;
        table.lastContentInDescendant()?.parent?.domNode?.append(this._marker);
        const range = this._marker.ownerDocument.createRange();
        range.setStartAfter(table.firstChild!.domNode!);
        range.collapse(true);
        this._muya.domNode.focus({ preventScroll: true });
        const native = this._marker.ownerDocument.getSelection();
        native?.removeAllRanges();
        native?.addRange(range);
        if (!preventScroll)
            this._marker.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }

    clear() {
        if (this._table) {
            this._marker.remove();
            this._table = null;
        }
    }

    startTextInput(table: Table) {
        const next = table.next?.blockName === 'paragraph' ? table.next.firstContentInDescendant() : null;
        this._muya.editor.transact(() => focusAfterTable(table, next));
    }

    private _beforeInput(table: Table, event: InputEvent) {
        if (event.isComposing || this._muya.editor.isComposing)
            return;
        if (event.inputType.startsWith('delete')) {
            event.preventDefault();
            if (event.inputType === 'deleteContentBackward')
                this._muya.transact(() => removeTable(table));
        }
        else if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
            event.preventDefault();
            this._muya.transact(() => focusAfterTable(table));
        }
        else if (event.inputType.startsWith('insert')) {
            this.startTextInput(table);
        }
    }
}

function insertParagraphAfter(table: Table): Content {
    const paragraph = ScrollPage.loadBlock('paragraph').create(table.muya, { name: 'paragraph', text: '' });
    table.parent!.insertAfter(paragraph, table);
    return paragraph.firstContentInDescendant()!;
}

function focusAfterTable(table: Table, next?: Content | null) {
    if (next)
        next.setCursor(0, 0, true);
    else
        insertParagraphAfter(table).setCursor(0, 0, true);
}

function removeTable(table: Table) {
    const { domNode, editor, options } = table.muya;
    const { documentElement } = domNode.ownerDocument;
    const viewport = options.scrollViewport ?? findScrollContainer(domNode, documentElement);
    const scrollTop = viewport.scrollTop;
    const next = table.next?.firstContentInDescendant();
    const previous = table.prev?.lastContentInDescendant();
    let target = next ?? previous;
    if (!target)
        target = insertParagraphAfter(table);
    const offset = target === previous ? target.text.length : 0;
    table.remove();
    target.setCursor(offset, offset, true);

    // The host normally follows a new caret with extra margin or centers it in typewriter mode.
    // A deletion only needs to scroll far enough to reveal the caret if it left the viewport.
    editor.selection.preventScrollOnNextNotification();
    const caret = getCursorCoords();
    if (!caret)
        return;
    const viewportTop = viewport === documentElement ? 0 : viewport.getBoundingClientRect().top + viewport.clientTop;
    const caretTop = viewport.scrollTop + caret.top - viewportTop;
    const caretBottom = viewport.scrollTop + caret.bottom - viewportTop;
    viewport.scrollTop = Math.min(caretTop, Math.max(scrollTop, caretBottom - viewport.clientHeight));
}

function handleTableEndKeydown(table: Table, event: KeyboardEvent) {
    if (event.isComposing || table.muya.editor.isComposing)
        return;
    const rtl = table.domNode?.closest('[dir]')?.getAttribute('dir') === 'rtl';
    switch (event.key) {
        case 'Backspace':
            if (!event.repeat)
                table.muya.transact(() => removeTable(table));
            break;
        case 'Enter':
            table.muya.transact(() => focusAfterTable(table));
            break;
        case rtl ? 'ArrowRight' : 'ArrowLeft':
        case 'ArrowUp': {
            const lastCell = table.lastContentInDescendant()!;
            lastCell.setCursor(lastCell.text.length, lastCell.text.length, true);
            break;
        }
        case rtl ? 'ArrowLeft' : 'ArrowRight':
        case 'ArrowDown':
            table.muya.transact(() => focusAfterTable(table, table.next?.firstContentInDescendant()));
            break;
        case 'Delete':
            break;
        default:
            return;
    }
    event.preventDefault();
    event.stopPropagation();
}
