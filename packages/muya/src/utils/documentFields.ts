import type { HTMLTagToken } from '../inline/model/types';

export const INPUT_FENCE = 'input';
export const BLANK_PLACEHOLDER = '＿＿＿＿';
export const BLANK_OPENING = '<u data-blank>';
export const EMPTY_BLANK = `${BLANK_OPENING}${BLANK_PLACEHOLDER}</u>`;

export function isInputFence(info: string) {
    return info.trim() === INPUT_FENCE;
}

export function isInlineBlank(token: HTMLTagToken): boolean {
    return token.tag === 'u' && token.closeTag !== undefined
        && 'data-blank' in token.attrs
        && !token.raw.includes('\n');
}

export function encodeBlankText(value: string): string {
    if (!value.trim())
        return BLANK_PLACEHOLDER;
    // Entities keep the answer literal in Markdown and protect table pipes and the closing tag.
    return value.replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, char => `&#${char.charCodeAt(0)};`);
}
