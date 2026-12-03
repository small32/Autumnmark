import { escapeHTML } from '../index';

const OPENING = /^(---|\+\+\+|;;;|\{)[ \t]*\r?\n/;
const CLOSINGS = {
    '-': /^---[ \t]*(?:\r?\n|$)/gm,
    '+': /^\+\+\+[ \t]*(?:\r?\n|$)/gm,
    ';': /^;;;[ \t]*(?:\r?\n|$)/gm,
};

const STYLE_LANG = {
    '-': 'yaml',
    '+': 'toml',
    ';': 'json',
    '{': 'json',
} as const;

interface IFrontMatterToken {
    type: 'frontmatter';
    raw: string;
    text: string;
    style: keyof typeof STYLE_LANG;
    lang: 'yaml' | 'toml' | 'json';
}

function braceClosing(text: string, start: number) {
    const braces = /"(?:[^"\\\r\n]|\\[^\r\n])*"|[{}]/g;
    braces.lastIndex = start;
    let depth = 1;
    for (const { 0: part, index } of text.matchAll(braces)) {
        if (part === '{') {
            depth++;
        }
        else if (part === '}') {
            depth--;
            if (depth === 0) {
                const delimiter = text[index - 1] === '\n' ? /^\}[ \t]*(?:\r?\n|$)/.exec(text.slice(index)) : null;
                return delimiter ? { start: index, end: index + delimiter[0].length } : null;
            }
        }
    }
    return null;
}

function frontMatterClosing(text: string, start: number, style: keyof typeof STYLE_LANG) {
    if (style === '{')
        return braceClosing(text, start);
    const pattern = CLOSINGS[style];
    pattern.lastIndex = start;
    const closing = pattern.exec(text);
    return closing ? { start: closing.index, end: closing.index + closing[0].length } : null;
}

export default function getFrontMatterInfo(text: string): { token: IFrontMatterToken | null; src: string } {
    const opening = OPENING.exec(text);
    if (!opening)
        return { token: null, src: text };

    const style = opening[1][0] as keyof typeof STYLE_LANG;
    const start = opening[0].length;
    const closing = frontMatterClosing(text, start, style);
    if (!closing)
        return { token: null, src: text };

    return {
        token: {
            type: 'frontmatter',
            raw: text.slice(0, closing.end),
            text: text.slice(start, closing.start),
            style,
            lang: STYLE_LANG[style],
        },
        src: text.slice(closing.end),
    };
}

export function frontMatterRender(token: IFrontMatterToken) {
    const { text, style, lang } = token;

    return `<pre class="front-matter" data-style="${style}" data-lang="${lang}">\n${escapeHTML(text)}</pre>\n`;
}
