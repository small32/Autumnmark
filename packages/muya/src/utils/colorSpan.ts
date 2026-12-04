export type ColorFormatType = 'color' | 'bg_color';
export type InlineStyleProperty = 'color' | 'background-color' | 'font-size' | 'font-family';
export type TInlineStyle = Partial<Record<InlineStyleProperty, string>>;
export type TInlineStyleSelection = Record<InlineStyleProperty, string | 'mixed' | null>;

export interface IColorStyle {
    color: string | null;
    backgroundColor: string | null;
}

const COLOR_PROPERTY = 'color';
const BACKGROUND_COLOR_PROPERTY = 'background-color';
export const INLINE_STYLE_PROPERTIES: readonly InlineStyleProperty[] = [
    COLOR_PROPERTY,
    BACKGROUND_COLOR_PROPERTY,
    'font-size',
    'font-family',
];

export const COLOR_SPAN_CLOSE_TAG = '</span>';

const COLOR_PROPERTY_BY_TYPE: Record<ColorFormatType, 'color' | 'background-color'> = {
    color: COLOR_PROPERTY,
    bg_color: BACKGROUND_COLOR_PROPERTY,
};

export function colorPropertyOf(type: ColorFormatType): 'color' | 'background-color' {
    return COLOR_PROPERTY_BY_TYPE[type];
}

export function parseColorStyle(
    style: string | null | undefined,
): IColorStyle | null {
    const parsed = parseInlineStyle(style);
    return parsed ? { color: parsed.color ?? null, backgroundColor: parsed['background-color'] ?? null } : null;
}

function isInlineStyleProperty(name: string): name is InlineStyleProperty {
    return INLINE_STYLE_PROPERTIES.includes(name as InlineStyleProperty);
}

// A quoted family can contain either of the separators used in a style attribute.
function splitStyleList(value: string, separator: string): string[] {
    const parts: string[] = [];
    let start = 0;
    let quote = '';
    for (let index = 0; index < value.length; index++) {
        const char = value[index];
        if (quote) {
            if (char === '\\')
                index++;
            else if (char === quote)
                quote = '';
        }
        else if (char === '"' || char === '\'') {
            quote = char;
        }
        else if (char === separator) {
            parts.push(value.slice(start, index));
            start = index + 1;
        }
    }
    parts.push(value.slice(start));
    return parts;
}

export function validInlineStyleValue(property: InlineStyleProperty, value: string): boolean {
    if (property === 'font-size')
        return /^(?:\d+(?:\.\d+)?|\.\d+)(?:em|rem|px|pt|%)$/i.test(value);
    if (property === 'font-family') {
        const familyName = /^(?:[\p{L}\p{M}\d _-]+|"(?:[^"\\\r\n\f]|\\[^\r\n\f])+"|'(?:[^'\\\r\n\f]|\\[^\r\n\f])+')$/u;
        return splitStyleList(value, ',').every(family => familyName.test(family.trim()));
    }
    return /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d.%+, /-]+\))$/i.test(value);
}

export function parseInlineStyle(style: string | null | undefined): TInlineStyle | null {
    if (!style || !style.trim())
        return null;

    const result: TInlineStyle = {};
    let matched = false;

    for (const declaration of splitStyleList(style, ';')) {
        const fragment = declaration.trim();
        if (!fragment)
            continue;

        const colonIndex = fragment.indexOf(':');
        if (colonIndex < 0)
            return null;

        const name = fragment.slice(0, colonIndex).trim().toLowerCase();
        if (!isInlineStyleProperty(name))
            return null;

        const rawValue = fragment.slice(colonIndex + 1).trim();
        const value = name === 'font-family' ? rawValue : rawValue.toLowerCase();
        if (!value)
            continue;
        if (!validInlineStyleValue(name, value))
            return null;
        result[name] = value;
        matched = true;
    }

    return matched ? result : null;
}

export function serializeInlineStyle(style: TInlineStyle): string {
    return INLINE_STYLE_PROPERTIES.flatMap(property =>
        style[property] ? [`${property}:${style[property]}`] : [],
    ).join(';');
}

export function colorSpanOpenTag(style: IColorStyle): string {
    return `<span style="${serializeColorStyle(style)}">`;
}

export function serializeColorStyle(style: IColorStyle): string {
    return serializeInlineStyle({
        'color': style.color ?? undefined,
        'background-color': style.backgroundColor ?? undefined,
    });
}
