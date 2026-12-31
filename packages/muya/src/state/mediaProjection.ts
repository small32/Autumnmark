import type { TState } from './types';

const minimumPayloadLength = 64 * 1024;
const mediaPayload = /(data:(?:image|video)\/[\w.+-]+(?:;[\w-]+=[\w.+-]+)*;base64,)([a-z0-9+/]+={0,2})/gi;

export interface IMarkdownSourceProjection {
    markdown: string;
    sourceOffset: (offset: number | null) => number | null;
    restore: (state: TState[], offsets: Array<number | null>) => { state: TState[]; offsets: Array<number | null> };
}

export function projectMarkdownMedia(source: string): IMarkdownSourceProjection | undefined {
    if (source.length < minimumPayloadLength || !/data:(?:image\/|video\/)/i.test(source))
        return;
    let prefix = 'QXV0dW1uTWVkaWE';
    while (source.includes(prefix)) prefix += 'Q';

    const payloads: string[] = [];
    const parts: string[] = [];
    const spans: Array<{ start: number; end: number; shift: number }> = [];
    let cursor = 0;
    let shift = 0;
    for (const match of source.matchAll(mediaPayload)) {
        const payload = match[2];
        if (payload.length < minimumPayloadLength)
            continue;
        const offset = match.index + match[1].length;
        const start = offset - shift;
        const reference = `${prefix}${payloads.length}Z`;
        spans.push({ start, end: start + reference.length, shift });
        payloads.push(payload);
        parts.push(source.slice(cursor, offset), reference);
        cursor = offset + payload.length;
        shift += payload.length - reference.length;
    }
    if (!payloads.length)
        return;
    parts.push(source.slice(cursor));
    const references = new RegExp(`${prefix}(\\d+)Z`, 'g');
    const restoreText = (text: string) => text.replace(references, (ref, index: string) => payloads[Number(index)] ?? ref);

    // Parse a display copy. Editor state and its offsets still address the byte-preserving source.
    const restoreValue = (value: unknown): unknown => {
        if (typeof value === 'string')
            return restoreText(value);
        if (Array.isArray(value))
            return value.map(restoreValue);
        if (value && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).map(([key, item]) => [restoreText(key), restoreValue(item)]));
        return value;
    };
    const sourceOffset = (offset: number | null) => {
        if (offset === null)
            return null;
        let low = 0;
        let high = spans.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (spans[middle].end <= offset)
                low = middle + 1;
            else high = middle;
        }
        const next = spans[low];
        if (!next)
            return offset + shift;
        return Math.min(offset, next.start) + next.shift;
    };
    return {
        markdown: parts.join(''),
        sourceOffset,
        restore: (state, offsets) => ({ state: state.map(node => restoreValue(node) as TState), offsets: offsets.map(sourceOffset) }),
    };
}
