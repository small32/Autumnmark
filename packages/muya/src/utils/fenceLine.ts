// Highlight only the first non-whitespace word; preserve the full fence info string elsewhere.
export function firstWordOfInfo(info: string): string {
    return info.trimStart().match(/\S*/)?.[0] ?? '';
}

export interface IFenceLine {
    fenceChar: '`' | '~';
    fenceLength: number;
    info: string;
}

const FENCE_LINE_REG = /^ {0,3}(`{3,}|~{3,})([^\n]*)/;

// Return null for invalid opening fences. Backtick info strings cannot contain backticks; tilde info can.
export function parseFenceLine(text: string): IFenceLine | null {
    const match = FENCE_LINE_REG.exec(text);
    if (!match)
        return null;

    const fence = match[1];
    const info = match[2];
    if (fence[0] === '`' && info.includes('`'))
        return null;

    return { fenceChar: fence[0] as '`' | '~', fenceLength: fence.length, info };
}
