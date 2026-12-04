import type { ITokenRange, Token } from './model/types';
import { tokenEvents } from './model/traversal';

export enum SourceGenerationMode {
    PreserveSource = 'preserve-source',
    RebuildWrappers = 'rebuild-wrappers',
}

function wrapperParts(token: Token): [string, string] | null {
    switch (token.type) {
        case 'strong':
        case 'em':
        case 'del':
        case 'mark':
            return [token.marker, token.backlash + token.marker];
        case 'html_tag':
            return token.closeTag !== undefined && token.children !== undefined ? [token.openTag, token.closeTag] : null;
        default:
            return null;
    }
}

// Rebuild wrappers for child edits (#2063); raw preserves marker edits from Backspace.
export function generator(tokens: Token[], mode: SourceGenerationMode = SourceGenerationMode.PreserveSource): string {
    if (mode === SourceGenerationMode.PreserveSource)
        return tokens.map(token => token.raw).join('');
    const parts: string[] = [];
    for (const { token, exiting } of tokenEvents(tokens, token => wrapperParts(token) !== null)) {
        const wrapper = wrapperParts(token);
        if (wrapper)
            parts.push(wrapper[exiting ? 1 : 0]);
        else if (!exiting)
            parts.push(token.raw);
    }
    return parts.join('');
}

/** Each slice has to stand on its own after it moves into a separate block. */
export function sliceInlineMarkdown(source: string, tokens: readonly Token[], range: ITokenRange): string | undefined {
    if (range.start >= range.end)
        return '';
    const parts: string[] = [];
    let offset = range.start;
    for (const token of tokens) {
        if (token.range.end <= range.start)
            continue;
        if (token.range.start >= range.end)
            break;
        const start = Math.max(range.start, token.range.start);
        const end = Math.min(range.end, token.range.end);
        parts.push(source.slice(offset, start));
        const fragment = start === token.range.start && end === token.range.end
            ? token.raw
            : sliceToken(source, token, { start, end });
        if (fragment === undefined)
            return;
        parts.push(fragment);
        offset = end;
    }
    parts.push(source.slice(offset, range.end));
    return parts.join('');
}

function sliceToken(source: string, token: Token, range: ITokenRange): string | undefined {
    if (token.type === 'text' || token.type === 'soft_line_break' || token.type === 'hard_line_break')
        return source.slice(range.start, range.end);
    if (token.type === 'inline_code') {
        const body = token.contentRange ?? {
            start: token.range.start + token.marker.length,
            end: token.range.end - token.marker.length,
        };
        const text = source.slice(Math.max(range.start, body.start), Math.min(range.end, body.end));
        if (!text)
            return '';
        const longestRun = (text.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length), 0);
        const marker = '`'.repeat(longestRun + 1);
        const needsPadding = text.startsWith('`') || text.endsWith('`') || (text.trim() && text.startsWith(' ') && text.endsWith(' '));
        return needsPadding ? `${marker} ${text} ${marker}` : marker + text + marker;
    }

    if (!('children' in token) || !token.children?.length)
        return;
    const first = token.children[0].range.start;
    const last = token.children.at(-1)!.range.end;
    const content = sliceInlineMarkdown(source, token.children, {
        start: Math.max(range.start, first),
        end: Math.min(range.end, last),
    });
    if (!content?.trim())
        return content;

    // Flanking whitespace belongs outside emphasis markers after a split.
    const body = content.trim();
    const leading = content.slice(0, content.length - content.trimStart().length);
    const trailing = content.slice(content.trimEnd().length);
    const opening = source.slice(token.range.start, first);
    const closing = token.type === 'reference_link' && !token.isFullLink
        ? `][${token.label}]`
        : source.slice(last, token.range.end);
    return leading + opening + body + closing + trailing;
}
