import type Content from '../block/base/content';
import type BulletList from '../block/commonMark/bulletList';
import type OrderList from '../block/commonMark/orderList';
import type TaskList from '../block/gfm/taskList';
import type { TBlockPath } from '../block/types';
import type { Muya } from '../muya';
import type { Nullable } from '../types';
import type Selection from './index';
import type { IAnchorFocusInfo, INodeOffset, IResolvedTextSelection, ISelectionEndpoints } from './types';
import { revealBlock } from '../block/folding';
import { isHTMLElement, isMouseEvent } from '../utils';
import logger from '../utils/logger';
import {
    caretAt,
    clampHtmlDrag,
    compareParagraphsOrder,
    findHtmlPreviewFigure,
    getLegalOffset,
    getNodeAndOffset,
    lineAtPoint,
    resolveEndpoint,
    resolveHtmlFigureBoundary,
} from './dom';
import { SelectionDirection } from './types';

const debug = logger('textselection:');

interface IHtmlPreviewDrag {
    figure: HTMLElement;
    start: NonNullable<ReturnType<typeof caretAt>>;
    crossed: boolean;
}

// Code, table and tight-list content is newline-separated; anything else needs
// a blank line, which is also what would re-parse a tight list as loose.
function getTextSeparator(previous: Content, next: Content): string {
    const ancestors = next.getAncestors();
    let container = previous.getAncestors().find(block => ancestors.includes(block));
    if (container?.blockName === 'list-item' || container?.blockName === 'task-list-item')
        container = container.parent ?? undefined;

    if (container?.blockName === 'code-block' || container?.blockName.startsWith('table'))
        return '\n';

    if (container && ['bullet-list', 'order-list', 'task-list'].includes(container.blockName)) {
        const list = container as BulletList | OrderList | TaskList;
        return list.meta.loose ? '\n\n' : '\n';
    }

    return '\n\n';
}

function computeDirection(
    anchorBlock: Content,
    focusBlock: Content,
    anchorOffset: number,
    focusOffset: number,
    isSelectionInSameBlock: boolean,
): SelectionDirection {
    if (isSelectionInSameBlock) {
        return anchorOffset < focusOffset
            ? SelectionDirection.FORWARD
            : SelectionDirection.BACKWARD;
    }

    return compareParagraphsOrder(anchorBlock.domNode!, focusBlock.domNode!)
        ? SelectionDirection.FORWARD
        : SelectionDirection.BACKWARD;
}

class TextSelection {
    public anchorPath: TBlockPath = [];
    public anchorBlock: Nullable<Content> = null;
    public focusPath: TBlockPath = [];
    public focusBlock: Nullable<Content> = null;
    public anchor: Nullable<INodeOffset> = null;
    public focus: Nullable<INodeOffset> = null;

    private _doc: Document = document;

    private _htmlPreviewDrag: IHtmlPreviewDrag | null = null;
    private _textDrag = false;

    private _selectInfo: {
        isSelect: boolean;
        selection: ISelectionEndpoints | null;
    } = {
        isSelect: false,
        selection: null,
    };

    constructor(private _muya: Muya, private _selection: Selection) {
        this._listenSelectActions();
    }

    private get _scrollPage() {
        return this._muya.editor.scrollPage;
    }

    get isSelectionInSameBlock() {
        const { anchorBlock, focusBlock, anchor, focus } = this;

        if (anchor == null || focus == null)
            return false;

        return anchorBlock === focusBlock;
    }

    collapse(): void {
        this.anchor = null;
        this.focus = null;
        this.anchorBlock = null;
        this.focusBlock = null;
        this.anchorPath = [];
        this.focusPath = [];
        this._updateSelection();
        this._emitSelectionChange();
    }

    selectAllContent() {
        const { _scrollPage: scrollPage } = this;
        const aBlock = scrollPage?.firstContentInDescendant();
        const fBlock = scrollPage?.lastContentInDescendant();

        if (aBlock == null || fBlock == null)
            return;

        if (this._muya.isReadOnly) {
            const first = aBlock.domNode;
            const last = fBlock.domNode;
            if (!first || !last)
                return;
            // Reading selections must preserve folding and avoid editor selection side effects.
            const range = this._doc.createRange();
            range.setStart(first, 0);
            range.setEnd(last, last.childNodes.length);
            this._selectRange(range);
            return;
        }

        this.setSelection(
            {
                offset: 0,
                block: aBlock,
                path: aBlock.path,
            },
            {
                offset: fBlock.text.length,
                block: fBlock,
                path: fBlock.path,
            },
        );
        const activeEle = this._doc.activeElement;
        if (isHTMLElement(activeEle) && activeEle.classList.contains('mu-content'))
            activeEle.blur();
    }

    getSelection(): IResolvedTextSelection | null {
        const selection = this._readSelection();
        if (selection && this._textDrag)
            this._clampDrag(selection);
        return selection;
    }

    private _clampDrag(selection: IResolvedTextSelection) {
        const { anchor, focus, isCollapsed, isSelectionInSameBlock } = selection;
        const paragraph = anchor.block.domNode;
        if (isCollapsed || !isSelectionInSameBlock || !(paragraph instanceof HTMLElement))
            return;

        const native = this._doc.getSelection();
        if (!native?.rangeCount)
            return;
        const offsets = clampHtmlDrag(paragraph, anchor.offset, focus.offset, native.getRangeAt(0));
        anchor.offset = offsets.anchor;
        focus.offset = offsets.focus;
    }

    private _readSelection(): IResolvedTextSelection | null {
        const selection = this._doc.getSelection();

        if (!selection)
            return null;

        const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;

        if (!anchorNode || !focusNode)
            return null;

        const nativeCollapsed = selection.isCollapsed;
        const anchor = resolveEndpoint(anchorNode, anchorOffset)
            ?? (nativeCollapsed ? null : resolveHtmlFigureBoundary(anchorNode, anchorOffset));
        if (!anchor)
            return null;

        const focus = nativeCollapsed
            ? { ...anchor, path: [...anchor.path] }
            : resolveEndpoint(focusNode, focusOffset) ?? resolveHtmlFigureBoundary(focusNode, focusOffset);
        if (!focus)
            return null;

        const anchorBlock = anchor.block;
        const focusBlock = focus.block;
        const isCollapsed = anchorBlock === focusBlock && anchor.offset === focus.offset;
        const isSelectionInSameBlock = anchorBlock === focusBlock;

        return {
            anchor,
            focus,
            isCollapsed,
            isSelectionInSameBlock,
            direction: isCollapsed
                ? SelectionDirection.NONE
                : computeDirection(
                        anchorBlock,
                        focusBlock,
                        anchor.offset,
                        focus.offset,
                        isSelectionInSameBlock,
                    ),
        };
    }

    getSelectedText(selection = this.getSelection()): string {
        if (!selection || selection.isCollapsed)
            return '';

        const { anchor, focus, direction } = selection;
        // `getSelection()` resolves whichever editor the range landed in.
        if (anchor.block.muya !== this._muya || focus.block.muya !== this._muya)
            return '';

        const [start, end] = direction === SelectionDirection.BACKWARD ? [focus, anchor] : [anchor, focus];
        if (start.block === end.block)
            return start.block.text.slice(start.offset, end.offset);

        const parts = [start.block.text.slice(start.offset)];
        let previous = start.block;
        let block = previous.nextContentInContext();
        while (block) {
            parts.push(getTextSeparator(previous, block), block === end.block ? block.text.slice(0, end.offset) : block.text);
            if (block === end.block)
                return parts.join('');
            previous = block;
            block = block.nextContentInContext();
        }

        // `direction` is DOM order, the walk is tree order: they disagree only
        // for a block no longer in the document.
        debug.warn('the selection end is not reachable from its start');

        return '';
    }

    setSelection(anchor: IAnchorFocusInfo, focus: IAnchorFocusInfo, { syncDom = true } = {}) {
        const reveal = syncDom && !this._muya.isReadOnly;
        if (reveal) {
            this._muya.editor.contentTabs.revealSelection(anchor.block, focus.block);
            this._muya.editor.foldBlocks.revealSelection(anchor.block, focus.block);
        }
        if (anchor.block !== focus.block)
            this._muya.editor.activeContentBlock = null;
        if (reveal) {
            revealBlock(anchor.block);
            revealBlock(focus.block);
        }
        this.anchor = {
            offset: anchor.offset,
        };
        this.anchorBlock = anchor.block;
        this.anchorPath = anchor.path;
        this.focus = {
            offset: focus.offset,
        };
        this.focusBlock = focus.block;
        this.focusPath = focus.path;
        if (syncDom)
            this._updateSelection();
        this._emitSelectionChange();
    }

    private _emitSelectionChange() {
        this._selection.syncTextSelection();
    }

    private _listenSelectActions() {
        const { eventCenter, domNode } = this._muya;

        const handleMousedown = (event: Event) => {
            this._textDrag = false;
            this._htmlPreviewDrag = null;
            if (this._muya.isReadOnly)
                return;
            this._selectInfo = {
                isSelect: true,
                selection: null,
            };

            if (!isMouseEvent(event) || event.button !== 0)
                return;
            if (event.detail < 3) {
                if (event.detail === 1 && !event.shiftKey && !event.defaultPrevented) {
                    this._startHtmlPreviewDrag(event);
                    this._textDrag = !this._htmlPreviewDrag;
                }
                return;
            }

            const line = lineAtPoint(this._doc, event.clientX, event.clientY);
            if (!line)
                return;

            event.preventDefault();
            this._selectInfo.isSelect = false;
            line.block.setCursor(line.start, line.end);
        };

        const handleMouseupOrLeave = () => {
            this._htmlPreviewDrag = null;
            if (this._muya.isReadOnly)
                return;
            const { selection } = this._selectInfo;
            if (!this._selection.table.hasSelection && selection?.anchor.block.outMostBlock && selection.focus.block.outMostBlock)
                this.setSelection(selection.anchor, selection.focus);

            this._selectInfo = {
                isSelect: false,
                selection: null,
            };
        };

        const handleMousemoveOrClick = (event: Event) => {
            if (this._muya.isReadOnly)
                return;
            if (!isMouseEvent(event))
                return;

            const { type, shiftKey } = event;
            if (type === 'mousemove' && !this._selectInfo.isSelect)
                return;

            if (type === 'click' && !shiftKey)
                return;

            if (type === 'mousemove' && this._htmlPreviewDrag) {
                this._extendHtmlPreviewDrag(event, this._htmlPreviewDrag);
                return;
            }

            const selection = this.getSelection();
            if (!selection)
                return;

            const { anchor, focus, isSelectionInSameBlock } = selection;

            if (isSelectionInSameBlock) {
                return;
            }

            const anchorBlock = anchor.block;
            const focusBlock = focus.block;
            const endpointAnchor = {
                offset: anchor.offset,
                block: anchorBlock,
                path: anchorBlock.path,
            };
            const endpointFocus = {
                offset: focus.offset,
                block: focusBlock,
                path: focusBlock.path,
            };

            if (type === 'mousemove') {
                this._selectInfo.selection = {
                    anchor: endpointAnchor,
                    focus: endpointFocus,
                };
            }
            else {
                this.setSelection(endpointAnchor, endpointFocus);
            }
        };

        // A drag can leave and re-enter the editor before the button is released.
        eventCenter.attachDOMEvent(this._doc, 'mouseup', () => {
            if (!this._textDrag)
                return;
            this._textDrag = false;
            const selection = this._readSelection();
            if (!selection || this._selection.table.hasSelection)
                return;
            const { anchor, focus } = selection;
            const start = anchor.offset;
            const end = focus.offset;
            this._clampDrag(selection);
            if (anchor.offset !== start || focus.offset !== end)
                this.setSelection(anchor, focus);
        }, true);
        const cancelDrag = () => {
            this._textDrag = false;
        };
        eventCenter.attachDOMEvent(this._doc, 'keydown', cancelDrag, true);
        eventCenter.attachDOMEvent(this._doc, 'dragstart', cancelDrag, true);
        eventCenter.attachDOMEvent(domNode, 'blur', cancelDrag);
        eventCenter.attachDOMEvent(domNode, 'mousedown', handleMousedown);
        eventCenter.attachDOMEvent(domNode, 'mousemove', handleMousemoveOrClick);
        eventCenter.attachDOMEvent(domNode, 'mouseup', handleMouseupOrLeave);
        eventCenter.attachDOMEvent(domNode, 'mouseleave', handleMouseupOrLeave);
        eventCenter.attachDOMEvent(domNode, 'click', handleMousemoveOrClick);
    }

    private _startHtmlPreviewDrag(event: MouseEvent): void {
        const target = event.target;
        if (!(target instanceof Element) || target.closest('a[href], button, input, select, textarea, summary, video, audio, [draggable="true"]'))
            return;

        const start = caretAt(this._doc, event.clientX, event.clientY);
        const selection = this._doc.getSelection();
        if (!start || !selection)
            return;

        const figure = findHtmlPreviewFigure(start.node);
        if (!figure)
            return;

        // At the line start, the container can receive the press while the caret lands in the preview.
        if (findHtmlPreviewFigure(target) !== figure) {
            const { top, bottom } = figure.getBoundingClientRect();
            if (!target.contains(figure) || event.clientY < top || event.clientY >= bottom)
                return;
        }

        // Blink can start a native drag as soon as the new range covers the mouse-down point.
        event.preventDefault();
        selection.collapse(start.node, getLegalOffset(start.node, start.offset));
        this._htmlPreviewDrag = { figure, start, crossed: false };
    }

    private _extendHtmlPreviewDrag(event: MouseEvent, drag: IHtmlPreviewDrag): void {
        const { domNode } = this._muya;
        if (!(event.buttons & 1) || !domNode.contains(drag.figure))
            return;

        const selection = this._doc.getSelection();
        const caret = caretAt(this._doc, event.clientX, event.clientY);
        if (!selection || !caret || !domNode.contains(caret.node))
            return;

        const targetFigure = findHtmlPreviewFigure(caret.node);
        if (targetFigure === drag.figure) {
            if (!drag.figure.contains(drag.start.node))
                return;
            if (drag.crossed) {
                drag.crossed = false;
                this._selection.clear();
            }
            selection.setBaseAndExtent(drag.start.node, getLegalOffset(drag.start.node, drag.start.offset), caret.node, caret.offset);
            return;
        }
        if (!targetFigure && !resolveEndpoint(caret.node, caret.offset))
            return;

        // Blink clamps a range whose anchor lies inside a noneditable preview.
        // Use the editable figure boundary so the preview is selected as a unit across blocks.
        const target = targetFigure ?? caret.node;
        const forward = drag.figure.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING;
        const focusOffset = targetFigure ? (forward ? targetFigure.childNodes.length : 0) : caret.offset;
        event.preventDefault();
        selection.setBaseAndExtent(drag.figure, forward ? 0 : drag.figure.childNodes.length, target, focusOffset);
        drag.crossed = true;
    }

    private _selectRange(range: Range) {
        const selection = this._doc.getSelection();

        if (selection) {
            selection.removeAllRanges();
            selection.addRange(range);
        }
    }

    private _select(
        startNode: Node,
        startOffset: number,
        endNode?: Node,
        endOffset?: number,
    ) {
        const range = this._doc.createRange();
        range.setStart(startNode, getLegalOffset(startNode, startOffset));
        if (endNode && typeof endOffset === 'number')
            range.setEnd(endNode, getLegalOffset(endNode, endOffset));
        else
            range.collapse(true);

        this._selectRange(range);

        return range;
    }

    private _setFocus(focusNode: Node, focusOffset: number) {
        const selection = this._doc.getSelection();
        if (selection)
            selection.extend(focusNode, getLegalOffset(focusNode, focusOffset));
    }

    private _updateSelection() {
        const {
            anchor,
            focus,
            anchorBlock,
            anchorPath,
            focusBlock,
            focusPath,
            _scrollPage: scrollPage,
        } = this;

        if (!anchor || !focus) {
            const selection = this._doc.getSelection();
            const { domNode } = this._muya;
            if (selection && domNode.contains(selection.anchorNode) && domNode.contains(selection.focusNode)) {
                selection.removeAllRanges();
            }

            return;
        }

        const anchorParagraph = anchorBlock
            ? anchorBlock.domNode
            : scrollPage?.queryBlock(anchorPath);
        const focusParagraph = focusBlock
            ? focusBlock.domNode
            : scrollPage?.queryBlock(focusPath);

        if (!(anchorParagraph instanceof Node) || !(focusParagraph instanceof Node))
            return;
        const { node: anchorNode, offset: anchorOffset } = getNodeAndOffset(
            anchorParagraph,
            anchor.offset,
        );
        const { node: focusNode, offset: focusOffset } = getNodeAndOffset(
            focusParagraph,
            focus.offset,
        );

        this._select(anchorNode, anchorOffset);
        this._setFocus(focusNode, focusOffset);
    }
}

export default TextSelection;
