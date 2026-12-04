import type { InlineStyleProperty, TInlineStyle, TInlineStyleSelection } from '../utils/colorSpan';
import type { ITokenRange, Token } from './model/types';
import { escapeHTML } from '../utils';
import { COLOR_SPAN_CLOSE_TAG, INLINE_STYLE_PROPERTIES, parseInlineStyle, serializeInlineStyle } from '../utils/colorSpan';
import { tokenEvents } from './model/traversal';

export function inlineStyleOf(token: Token): TInlineStyle | null {
    if (token.type !== 'html_tag' || token.tag.toLowerCase() !== 'span' || !token.closeTag
        || Object.keys(token.attrs).some(name => name !== 'style')) {
        return null;
    }
    return parseInlineStyle(token.attrs.style);
}

function inlineChildren(token: Token): Token[] {
    return 'children' in token ? token.children ?? [] : [];
}

function intersects(a: ITokenRange, b: ITokenRange): boolean {
    return a.start < b.end && a.end > b.start;
}

function contains(a: ITokenRange, b: ITokenRange): boolean {
    return a.start <= b.start && a.end >= b.end;
}

export function readInlineStyles(tokens: Token[], selection: ITokenRange): TInlineStyleSelection {
    const result: TInlineStyleSelection = {
        'color': null,
        'background-color': null,
        'font-size': null,
        'font-family': null,
    };
    let found = false;
    const visit = (siblings: Token[], inherited: TInlineStyle) => {
        for (const token of siblings) {
            if (!intersects(token.range, selection))
                continue;
            const style = { ...inherited, ...inlineStyleOf(token) };
            const children = inlineChildren(token);
            if (children.length) {
                visit(children, style);
                continue;
            }
            if (token.type === 'header' || token.type === 'tail_header')
                continue;
            for (const property of INLINE_STYLE_PROPERTIES) {
                const value = style[property] ?? null;
                if (!found)
                    result[property] = value;
                else if (result[property] !== value)
                    result[property] = 'mixed';
            }
            found = true;
        }
    };
    visit(tokens, {});
    return result;
}

export function rewriteInlineStyle(
    text: string,
    tokens: Token[],
    selection: ITokenRange,
    property: InlineStyleProperty,
    value: string | null,
): { text: string; start: number; end: number } {
    let output = '';
    let openStyle = '';
    let newStart: number | undefined;
    let newEnd = selection.end;

    const append = (start: number, end: number, style: TInlineStyle) => {
        if (start >= end)
            return;
        const css = serializeInlineStyle(style);
        if (css !== openStyle) {
            if (openStyle)
                output += COLOR_SPAN_CLOSE_TAG;
            if (css)
                output += `<span style="${escapeHTML(css)}">`;
            openStyle = css;
        }
        if (intersects({ start, end }, selection)) {
            newStart ??= output.length + Math.max(0, selection.start - start);
            newEnd = output.length + Math.min(end, selection.end) - start;
        }
        output += text.slice(start, end);
    };

    const changedStyle = (style: TInlineStyle): TInlineStyle => ({
        ...style,
        [property]: value ?? undefined,
    });

    const visit = (siblings: Token[], range: ITokenRange, style: TInlineStyle) => {
        let offset = range.start;
        for (const token of siblings) {
            const { start, end } = token.range;
            append(offset, start, style);
            offset = end;
            const ownStyle = inlineStyleOf(token);
            const overlaps = intersects(token.range, selection);
            const adjacentStyle = ownStyle && (end === selection.start || start === selection.end);
            if (!overlaps && !adjacentStyle && !serializeInlineStyle(style)) {
                append(start, end, style);
                continue;
            }

            const children = inlineChildren(token);
            if (ownStyle && token.type === 'html_tag') {
                const body = { start: start + token.openTag.length, end: end - token.closeTag!.length };
                visit(children, body, { ...style, ...ownStyle });
            }
            else if (token.type === 'text' && overlaps) {
                const from = Math.max(start, selection.start);
                const to = Math.min(end, selection.end);
                append(start, from, style);
                append(from, to, changedStyle(style));
                append(to, end, style);
            }
            else if (children.length) {
                const body = { start: children[0]!.range.start, end: children.at(-1)!.range.end };
                const canWrap = contains(selection, body)
                    && !Array.from(tokenEvents(children)).some(({ token, exiting }) => !exiting && inlineStyleOf(token));
                if (canWrap) {
                    append(start, end, changedStyle(style));
                }
                else {
                    // Keep link destinations and delimiter pairs outside the affected text.
                    append(start, body.start, {});
                    visit(children, body, style);
                    append(body.end, end, {});
                }
            }
            else if (contains(selection, token.range) && (token.type === 'emoji' || token.type === 'html_escape')) {
                append(start, end, changedStyle(style));
            }
            else {
                append(start, end, style);
            }
        }
        append(offset, range.end, style);
    };

    visit(tokens, { start: 0, end: text.length }, {});
    if (openStyle)
        output += COLOR_SPAN_CLOSE_TAG;
    return { text: output, start: newStart ?? selection.start, end: newEnd };
}
