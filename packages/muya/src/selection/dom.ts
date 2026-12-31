import type Content from '../block/base/content';
import type { IAnchorFocusInfo } from './types';
import { CLASS_NAMES } from '../config';
import { isElement, lineBounds } from '../utils';
import { getBlock } from '../utils/dom';
import { embeddedImageSource } from '../utils/embeddedImage';

export function isContentDOM(element: HTMLElement) {
    return (
        element
        && element.tagName === 'SPAN'
        && element.classList.contains('mu-content')
    );
}

export function findContentDOM(node: Node | null | undefined) {
    if (!node)
        return null;

    do {
        if (node instanceof HTMLElement && isContentDOM(node))
            return node;

        node = node.parentNode;
    } while (node);

    return null;
}

export function resolveEndpoint(node: Node, offset: number): IAnchorFocusInfo | null {
    const contentDOM = findContentDOM(node);
    if (!contentDOM)
        return null;

    const block = getBlock(contentDOM);
    if (!block?.isContent() || !block.outMostBlock)
        return null;

    const element = node instanceof Element ? node : node.parentElement;
    const atom = element?.closest('.mu-embedded-image, .mu-inline-image');
    const raw = atom ? embeddedImageSource.get(atom) ?? atom.getAttribute('data-raw') : undefined;
    if (atom && raw != null) {
        const start = getOffsetOfParagraph(atom, contentDOM);
        return { offset: start + (offset > 0 ? raw.length : 0), block, path: block.path };
    }

    // The extra line a trailing break paints has no offset of its own — a caret
    // inside the span would read as the end of the line above (#3203).
    const trailingLineEnd = contentDOM.lastElementChild;
    if (
        trailingLineEnd
        && trailingLineEnd.classList.contains(CLASS_NAMES.MU_LINE_END)
        // An IME replaces the newline with its composing string; that path needs
        // the raw offset.
        && trailingLineEnd.textContent === '\n'
        && trailingLineEnd.contains(node)
    ) {
        return { offset: block.text.length, block, path: block.path };
    }

    // A selection anchored to an element carries a child index in `offset`,
    // not a character offset (#5239).
    const base = getOffsetOfParagraph(node, contentDOM);
    const within = node instanceof Element
        ? textLengthBeforeChild(node, offset)
        : offset;

    return {
        offset: base + within,
        block,
        path: block.path,
    };
}

export function findHtmlPreviewFigure(node: Node): HTMLElement | null {
    const element = node instanceof Element ? node : node.parentElement;
    const preview = getBlock(element?.closest(`.${CLASS_NAMES.MU_HTML_PREVIEW}`));
    return preview?.blockName === 'html-preview' ? preview.parent?.domNode ?? null : null;
}

export function resolveHtmlFigureBoundary(node: Node, offset: number): IAnchorFocusInfo | null {
    if (!(node instanceof Element) || (offset !== 0 && offset !== node.childNodes.length))
        return null;

    const figure = getBlock(node);
    if (!figure?.isParent() || figure.blockName !== 'html-block')
        return null;

    const block = figure.firstContentInDescendant();
    if (!block?.outMostBlock)
        return null;

    return { offset: offset === 0 ? 0 : block.text.length, block, path: block.path };
}

function textLengthBeforeChild(element: Node, index: number): number {
    const children = element.childNodes;
    const end = Math.min(index, children.length);
    let length = 0;
    for (let i = 0; i < end; i++) {
        length += getTextContent(children[i], [
            CLASS_NAMES.MU_MATH_RENDER,
            CLASS_NAMES.MU_RUBY_RENDER,
        ]).length;
    }

    return length;
}

export function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
    const position = doc.caretPositionFromPoint?.(x, y);
    if (position)
        return { node: position.offsetNode, offset: position.offset };

    const range = doc.caretRangeFromPoint?.(x, y);

    return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

export function lineAtPoint(
    doc: Document,
    x: number,
    y: number,
): { block: Content; start: number; end: number } | null {
    const caret = caretAt(doc, x, y);
    const clicked = caret && resolveEndpoint(caret.node, caret.offset);
    if (!clicked)
        return null;

    const { block, offset } = clicked;
    const [start, end] = lineBounds(block.text, offset);

    return { block, start, end };
}

/**
 * Nearest offset on `block`'s first (`top`) or last (`bottom`) visual line at
 * viewport x `x`; `null` when no caret can be placed there.
 */
export function offsetInBlockAtPoint(
    doc: Document,
    block: Content,
    x: number,
    edge: 'top' | 'bottom',
): number | null {
    const dom = block.domNode;
    if (!dom?.isConnected)
        return null;

    const rect = dom.getBoundingClientRect();
    if (rect.height === 0)
        return null;

    // One pixel inside the first/last line box keeps the probe on that line
    // without depending on a numeric line-height (`normal` has none).
    const y = edge === 'top' ? rect.top + 1 : rect.bottom - 1;
    const caret = caretAt(doc, x, y);
    if (!caret)
        return null;

    const resolved = resolveEndpoint(caret.node, caret.offset);
    if (!resolved || resolved.block !== block)
        return null;

    return Math.min(Math.max(resolved.offset, 0), block.text.length);
}

export function compareParagraphsOrder(paragraph1: HTMLElement, paragraph2: HTMLElement) {
    return (
        paragraph1.compareDocumentPosition(paragraph2)
        & Node.DOCUMENT_POSITION_FOLLOWING
    );
}

export function getTextContent(node: Node, blackList?: string[]) {
    const embedded = embeddedImageSource.get(node);
    if (embedded !== undefined)
        return embedded;
    if (node.nodeType === Node.TEXT_NODE || !blackList)
        return node.textContent!;

    let text = '';
    if (
        isElement(node)
        && blackList.some(
            className => node.classList && node.classList.contains(className),
        )
    ) {
        return text;
    }

    if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
    }
    else if (
        isElement(node)
        && node.classList.contains(`${CLASS_NAMES.MU_INLINE_IMAGE}`)
    ) {
        const raw = node.getAttribute('data-raw');
        const imageContainer = node.querySelector(
            `.${CLASS_NAMES.MU_IMAGE_CONTAINER}`,
        );
        // A mid-render inline image can lack its container; fall through to the
        // `raw` branch instead of dereferencing null.
        const childNodes = imageContainer?.childNodes;
        const hasImg = imageContainer ? !!imageContainer.querySelector('img') : false;
        if (childNodes && childNodes.length && hasImg) {
            for (const child of childNodes) {
                if (child.nodeType === Node.ELEMENT_NODE && child.nodeName === 'IMG')
                    text += raw;
                else if (child.nodeType === Node.TEXT_NODE)
                    text += child.textContent;
            }
        }
        else {
            text += raw;
        }
    }
    else {
        const childNodes = node.childNodes;

        for (const n of childNodes)
            text += getTextContent(n, blackList);
    }

    return text;
}

export function getOffsetOfParagraph(node: Node, paragraph: HTMLElement): number {
    let offset = 0;
    let preSibling: Node | null = node;

    if (node === paragraph)
        return offset;

    do {
        preSibling = preSibling.previousSibling;
        if (preSibling) {
            offset += getTextContent(preSibling, [
                CLASS_NAMES.MU_MATH_RENDER,
                CLASS_NAMES.MU_RUBY_RENDER,
            ]).length;
        }
    } while (preSibling);

    return node === paragraph || node.parentNode === paragraph
        ? offset
        : offset + getOffsetOfParagraph(node.parentNode!, paragraph);
}

export function clampHtmlDrag(paragraph: HTMLElement, anchor: number, focus: number, range: Range) {
    let start = Math.min(anchor, focus);
    let end = Math.max(anchor, focus);
    const marker = '.mu-hide.mu-output-remove';

    // A zero-width tag and the adjacent text share a hit point. Only trim
    // paired markers enclosing the entire drag, outermost first.
    for (const element of paragraph.querySelectorAll('.mu-raw-html')) {
        if (!range.intersectsNode(element))
            continue;
        const open = element.previousSibling;
        const close = element.nextSibling;
        if (!(open instanceof Element && close instanceof Element && open.matches(marker) && close.matches(marker)))
            continue;

        const tokenStart = getOffsetOfParagraph(open, paragraph);
        if (tokenStart > start)
            break;
        const contentStart = tokenStart + getTextContent(open).length;
        const contentEnd = contentStart + getTextContent(element, [CLASS_NAMES.MU_MATH_RENDER, CLASS_NAMES.MU_RUBY_RENDER]).length;
        if (end > contentEnd + getTextContent(close).length)
            continue;

        const from = Math.max(start, contentStart);
        const to = Math.min(end, contentEnd);
        if (from < to) {
            start = from;
            end = to;
        }
    }
    return anchor < focus ? { anchor: start, focus: end } : { anchor: end, focus: start };
}

export function getNodeAndOffset(
    node: Node,
    offset: number,
): { node: Node; offset: number } {
    if (node.nodeType === Node.TEXT_NODE) {
        return {
            node,
            offset,
        };
    }

    const childNodes = node.childNodes;
    const len = childNodes.length;
    let i;
    let count = 0;

    for (i = 0; i < len; i++) {
        const child = childNodes[i];
        const textContent = getTextContent(child, [
            CLASS_NAMES.MU_MATH_RENDER,
            CLASS_NAMES.MU_RUBY_RENDER,
        ]);
        const textLength = textContent.length;

        // Fix #1460 - put the cursor at the next text node or element if it can be put at the last of /^\n$/ or the next text node/element.
        if (
            /^\n$/.test(textContent) && i !== len - 1
                ? count + textLength > offset
                : count + textLength >= offset
        ) {
            if (embeddedImageSource.has(child))
                return { node, offset: i + (offset === count ? 0 : 1) };
            if (
                isElement(child)
                && child.classList
                && child.classList.contains(`${CLASS_NAMES.MU_INLINE_IMAGE}`)
            ) {
                const imageContainer = child.querySelector(
                    `.${CLASS_NAMES.MU_IMAGE_CONTAINER}`,
                )!;
                const hasImg = imageContainer.querySelector('img');

                if (!hasImg) {
                    return {
                        node: child,
                        offset: 0,
                    };
                }

                // A range inside contenteditable=false has no editable insertion point.
                return { node, offset: i + (offset === count ? 0 : 1) };
            }
            else {
                return getNodeAndOffset(child, offset - count);
            }
        }
        else {
            count += textLength;
        }
    }

    return { node, offset };
}

export function getLegalOffset(node: Node, offset: number): number {
    if (!node || typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0)
        return 0;

    const max = node.nodeType === Node.TEXT_NODE
        ? (node as Text).length
        : node.childNodes.length;

    return Math.min(offset, max);
}
