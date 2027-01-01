import { decodeHTMLAttribute } from 'entities';
import { imageLayout, setLayoutAttributes } from '../../utils/imageLayout';

// selected from https://developer.mozilla.org/en-US/docs/Web/HTML/Attributes
export const WHITELIST_ATTRIBUTES = [
    'align',
    'alt',
    'checked',
    'class',
    'color',
    'dir',
    'disabled',
    'for',
    'height',
    'hidden',
    'href',
    'id',
    'lang',
    'lazyload',
    'rel',
    'spellcheck',
    'src',
    'srcset',
    'start',
    'style',
    'target',
    'title',
    'type',
    'value',
    'width',
];

export function validDimension(value: string, allowFullPercent: boolean) {
    if (allowFullPercent && value.trim() === '100%')
        return '100%';
    if (!/^\d+$/.test(value))
        return '';
    const num = Number.parseInt(value, 10);

    return num >= 0 ? num.toString() : '';
}

export function getAttributes(html: string): Record<string, string> {
    const name = /^<([A-Z][A-Z\d-]*)/i.exec(html)!;
    const tagName = name[1].toLowerCase();
    const attrs: Record<string, string> = tagName === 'img' ? { title: '', src: '', alt: '' } : {};
    // Parse the already validated opener without a DOM tree builder dropping table/head tags.
    const attributes = /[ \t\r\n]+([A-Z_:][\w.:-]*)(?:[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)'|([^ \t\r\n"'=<>`]+)))?/gi;
    const seen = new Set<string>();
    attributes.lastIndex = name[0].length;
    for (const match of html.matchAll(attributes)) {
        const attribute = match[1].toLowerCase();
        const allowed = WHITELIST_ATTRIBUTES.includes(attribute)
            || (tagName === 'u' && attribute === 'data-blank')
            || (tagName === 'img' && ['data-align', 'data-am-layout', 'data-am-opacity'].includes(attribute));
        if (!allowed || seen.has(attribute))
            continue;
        seen.add(attribute);
        const value = decodeHTMLAttribute(match[2] ?? match[3] ?? match[4] ?? '');
        attrs[attribute] = attribute === 'width' || attribute === 'height'
            ? validDimension(value, tagName === 'img' && attribute === 'width')
            : value;
    }
    if (tagName === 'img')
        setLayoutAttributes(attrs, imageLayout(attrs), attrs['data-am-opacity']);
    return attrs;
}
