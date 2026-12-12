import type { ISizedTableCell } from '../utils/marked/extensions/tableLayout';
import type { ListItemToken, TBlockToken, TLexedToken } from '../utils/marked/types';
import type {
    IAtxHeadingState,
    IBulletListState,
    IListItemState,
    IOrderListState,
    ISetextHeadingState,
    ITableState,
    ITaskListItemState,
    ITaskListState,
    TState,
} from './types';
import { codeFenceLanguage, parseCodeFenceAnnotations } from '../utils/codeFenceAnnotations';
import { createDiagramState, diagramTypeOfLang } from '../utils/diagram/fence';
import { isInputFence } from '../utils/documentFields';
import { parseFenceLine } from '../utils/fenceLine';
import { toListDelimiter } from '../utils/listMarker';
import logger from '../utils/logger';
import { lexBlock } from '../utils/marked/lexBlock';
import { projectMarkdownMedia } from './mediaProjection';

const debug = logger('import markdown: ');

export interface IMarkdownToStateOptions {
    footnote: boolean;
    texMathDollars: boolean;
    texMathGfm: boolean;
    texMathSingleBackslash: boolean;
    texMathDoubleBackslash: boolean;
    trimUnnecessaryCodeBlockEmptyLines: boolean;
    frontMatter: boolean;
    multilineBlockquote: boolean;
    githubAlerts: boolean;
    fancyLists: boolean;
    preserveLeadingEmptyParagraphs?: boolean;
    preserveTrailingEmptyParagraphs?: boolean;
};

const DEFAULT_OPTIONS: IMarkdownToStateOptions = {
    footnote: false,
    texMathDollars: true,
    texMathGfm: false,
    texMathSingleBackslash: false,
    texMathDoubleBackslash: false,
    trimUnnecessaryCodeBlockEmptyLines: false,
    frontMatter: true,
    multilineBlockquote: false,
    githubAlerts: false,
    fancyLists: false,
    preserveLeadingEmptyParagraphs: true,
    preserveTrailingEmptyParagraphs: true,
};

export function getMarkdownToStateOptions(options: Partial<IMarkdownToStateOptions>): IMarkdownToStateOptions {
    const result = { ...DEFAULT_OPTIONS };
    for (const key of Object.keys(result) as (keyof IMarkdownToStateOptions)[]) {
        const value = options[key];
        if (value !== undefined)
            result[key] = value;
    }
    return result;
}

export interface IParsedMarkdown {
    markdown: string;
    options: IMarkdownToStateOptions;
    state: TState[];
}

/** Pair each root state with its UTF-16 offset in the LF-normalized input. */
export function parseMarkdownWithSourceOffsets(markdown: string, options: Partial<IMarkdownToStateOptions>) {
    const offsets: Array<number | null> = [];
    const source = markdown.replace(/\r\n?/g, '\n');
    const projection = projectMarkdownMedia(source);
    const state = new MarkdownToState(options).generate(projection?.markdown ?? source, offsets);
    return projection?.restore(state, offsets) ?? { state, offsets };
}

function sourceTokenOffsets(tokens: TLexedToken[], markdown: string): Map<TBlockToken, number> {
    const offsets = new Map<TBlockToken, number>();
    let end = 0;
    for (const token of tokens) {
        // A mixed list can produce several root blocks that share the original token's raw text.
        const parts = token.type === 'list' ? token.items : [token];
        for (const part of parts) {
            const raw = token.type === 'space' ? part.raw : part.raw.trimEnd();
            if (!raw)
                continue;
            const start = markdown.indexOf(raw, end);
            if (start < 0)
                continue;
            if (!offsets.has(token))
                offsets.set(token, start);
            end = start + raw.length;
        }
    }
    return offsets;
}

// Container tokens push the parent stack; synthetic block-end tokens pop it.
const CONTAINER_TOKEN_TYPES = new Set([
    'block-end',
    'blockquote',
    'githubAlert',
    'multilineBlockquote',
    'list',
    'list_item',
    'footnote',
]);

export class MarkdownToState {
    constructor(private _options: Partial<IMarkdownToStateOptions> = DEFAULT_OPTIONS) {}

    generate(markdown: string, offsets?: Array<number | null>): TState[] {
        return this._convertMarkdownToState(markdown, offsets);
    }

    private _convertMarkdownToState(markdown: string, offsets?: Array<number | null>): TState[] {
        const { trimUnnecessaryCodeBlockEmptyLines, preserveLeadingEmptyParagraphs, preserveTrailingEmptyParagraphs, ...lexOptions }
            = getMarkdownToStateOptions(this._options);

        // Synthetic block-end markers make this stream wider than the lexer output.
        const tokens = lexBlock(markdown, lexOptions);
        const tokenOffsets = offsets && sourceTokenOffsets(tokens, markdown);

        const states: TState[] = [];
        // Reversed work stack replaces O(N^2) Array.shift()/unshift() on nested documents.
        const stack: TBlockToken[] = [];
        for (let i = tokens.length - 1; i >= 0; i--)
            stack.push(tokens[i]!);
        const parentStack: TState[][] = [states];
        const document = { preserveLeadingEmptyParagraphs, preserveTrailingEmptyParagraphs, offsets };

        while (stack.length > 0) {
            const token = stack.pop()!;
            if (token.type === 'space') {
                const parent = parentStack[parentStack.length - 1]!;
                this._handleSpaceToken(token.raw, parent, stack.at(-1), tokenOffsets?.get(token), parent === states ? document : undefined);
                continue;
            }
            const before = states.length;
            if (CONTAINER_TOKEN_TYPES.has(token.type))
                this._handleContainerToken(token, parentStack, stack);
            else
                this._handleLeafToken(token, parentStack, stack, trimUnnecessaryCodeBlockEmptyLines);
            if (offsets && states.length > before)
                offsets.push(tokenOffsets?.get(token) ?? null);
        }

        if (states.length === 0)
            offsets?.push(0);
        return states.length ? states : [{ name: 'paragraph', text: '' }];
    }

    private _handleSpaceToken(
        raw: string,
        parent: TState[],
        next: TBlockToken | undefined,
        start: number | undefined,
        document?: Pick<IMarkdownToStateOptions, 'preserveLeadingEmptyParagraphs' | 'preserveTrailingEmptyParagraphs'> & {
            offsets?: Array<number | null>;
        },
    ) {
        const hasPrevious = parent.length > 0;
        const hasNext = !!next && next.type !== 'block-end';
        if ((!hasPrevious && !document?.preserveLeadingEmptyParagraphs) || (!hasNext && !document?.preserveTrailingEmptyParagraphs))
            return;

        if (!hasPrevious && !hasNext) {
            parent.push({ name: 'paragraph', text: '' });
            document?.offsets?.push(0);
        }
        // At EOF only the preceding line needs a terminator, including the
        // initial editable paragraph in a document containing only blank lines.
        const separatorLength = hasNext ? (hasPrevious ? 2 : 0) : 1;
        this._appendEmptyParagraphs(parent, raw, separatorLength, document?.offsets, start);
    }

    private _appendEmptyParagraphs(
        parent: TState[],
        raw: string,
        separatorLength: number,
        offsets: Array<number | null> | undefined,
        start: number | undefined,
    ) {
        if (raw.length <= separatorLength)
            return;

        // Muya writes two additional line endings per empty paragraph. Preserve an odd remainder
        // so opening and saving Markdown written elsewhere does not add a line ending.
        const lineEnds = [...raw.matchAll(/\n/g)];
        for (let i = separatorLength; i < lineEnds.length; i += 2) {
            const singleBlankLine = i + 1 === lineEnds.length;
            parent.push(singleBlankLine
                ? { name: 'paragraph', text: '', meta: { singleBlankLine } }
                : { name: 'paragraph', text: '' });
            const previousLine = lineEnds[i - 1];
            offsets?.push(start === undefined ? null : start + (previousLine ? previousLine.index + 1 : 0));
        }
    }

    private _pushReversed(stack: TBlockToken[], items: readonly TBlockToken[]) {
        for (let i = items.length - 1; i >= 0; i--)
            stack.push(items[i]!);
    }

    private _handleContainerToken(
        token: TBlockToken,
        parentStack: TState[][],
        stack: TBlockToken[],
    ) {
        const currentParent = parentStack[parentStack.length - 1]!;
        let state: TState;
        switch (token.type) {
            case 'block-end': {
                // Fix #1735 the blockquote maybe empty. like bellow:
                // >
                // bar
                if (
                    currentParent.length === 0
                    && (
                        token.tokenType === 'blockquote'
                        || token.tokenType === 'multilineBlockquote'
                        || token.tokenType === 'list-item'
                    )
                ) {
                    state = {
                        name: 'paragraph' as const,
                        text: '',
                    };
                    currentParent.push(state);
                }
                parentStack.pop();
                break;
            }

            case 'githubAlert': {
                state = { name: 'github-alert', meta: token.meta, children: [] };
                currentParent.push(state);
                parentStack.push(state.children);
                stack.push({ type: 'block-end', tokenType: 'githubAlert' });
                this._pushReversed(stack, token.tokens as TBlockToken[]);
                break;
            }

            case 'blockquote': {
                state = {
                    name: 'block-quote' as const,
                    children: [],
                };
                currentParent.push(state);
                parentStack.push(state.children);
                stack.push({ type: 'block-end', tokenType: 'blockquote' });
                this._pushReversed(stack, token.tokens as TBlockToken[]);
                break;
            }

            case 'multilineBlockquote': {
                state = {
                    name: 'block-quote' as const,
                    meta: { style: 'fenced' as const },
                    children: [],
                };
                currentParent.push(state);
                parentStack.push(state.children);
                stack.push({ type: 'block-end', tokenType: 'multilineBlockquote' });
                this._pushReversed(stack, token.tokens as TBlockToken[]);
                break;
            }

            case 'list': {
                state = this._buildListState(token);
                currentParent.push(state);
                parentStack.push(state.children);
                stack.push({ type: 'block-end', tokenType: 'list' });
                this._pushReversed(stack, token.items as TBlockToken[]);
                break;
            }

            case 'list_item': {
                const { listItemType, checked, orderMarker } = token;
                let itemState: IListItemState | ITaskListItemState;
                if (listItemType === 'task') {
                    itemState = {
                        name: 'task-list-item',
                        meta: {
                            checked: Boolean(checked),
                            ...(orderMarker ? { orderMarker } : {}),
                        },
                        children: [],
                    };
                }
                else {
                    itemState = {
                        name: 'list-item',
                        ...(orderMarker ? { meta: { orderMarker } } : {}),
                        children: [],
                    };
                }

                state = itemState;
                currentParent.push(state);
                parentStack.push(state.children);
                stack.push({ type: 'block-end', tokenType: 'list-item' });
                this._pushReversed(stack, token.tokens as TBlockToken[]);
                break;
            }

            case 'footnote': {
                // Footnote tokens contain nested block tokens; traverse them as container children.
                const { identifier } = token;
                state = {
                    name: 'footnote' as const,
                    meta: { identifier },
                    children: [],
                };
                currentParent.push(state);
                parentStack.push(state.children);
                stack.push({ type: 'block-end', tokenType: 'footnote' });
                this._pushReversed(stack, token.tokens as TBlockToken[]);
                break;
            }
        }
    }

    // `token` is one run of same-kind items (see compatibleTaskList).
    private _buildListState(
        token: Extract<TBlockToken, { type: 'list' }>,
    ): IOrderListState | IBulletListState | ITaskListState {
        const { listType, loose, start } = token;
        const bulletMarkerOrDelimiter = token.items[0].bulletMarkerOrDelimiter;
        const ordered = token.ordered === true;
        // Resolved by `compatibleTaskList` (list's first marker + run offset).
        const orderStart
            = typeof start === 'number' && Number.isFinite(start) ? start : 1;
        const sourceMarkers = token.items.map((item: ListItemToken) => item.orderMarker);
        const markers = sourceMarkers.every((marker): marker is string => !!marker)
            ? { sourceMarkers }
            : {};
        const delimiter = token.delimiter ?? toListDelimiter(bulletMarkerOrDelimiter);
        const style = token.style && token.style !== 'decimal' ? { style: token.style } : {};

        if (listType === 'order') {
            return {
                name: 'order-list',
                meta: {
                    loose,
                    start: orderStart,
                    delimiter,
                    ...style,
                    ...markers,
                },
                children: [],
            };
        }

        if (listType === 'task') {
            return ordered
                ? {
                        name: 'task-list',
                        meta: {
                            ordered: true,
                            loose,
                            start: orderStart,
                            delimiter,
                            ...style,
                            ...markers,
                        },
                        children: [],
                    }
                : {
                        name: 'task-list',
                        meta: { loose, marker: bulletMarkerOrDelimiter || '-' },
                        children: [],
                    };
        }

        return {
            name: 'bullet-list',
            meta: { loose, marker: bulletMarkerOrDelimiter || '-' },
            children: [],
        };
    }

    private _handleLeafToken(
        token: TBlockToken,
        parentStack: TState[][],
        stack: TBlockToken[],
        trimUnnecessaryCodeBlockEmptyLines: boolean,
    ) {
        const currentParent = parentStack[parentStack.length - 1]!;
        let state: TState;
        let value: string;
        switch (token.type) {
            case 'frontmatter': {
                const { lang, style, text } = token;
                value = text.replace(/\r\n/g, '\n').replace(/\n$/, '');

                state = {
                    name: 'frontmatter' as const,
                    meta: {
                        lang,
                        style,
                    },
                    text: value,
                };

                currentParent.push(state);
                break;
            }

            case 'hr': {
                state = {
                    name: 'thematic-break' as const,
                    text: token.raw.replace(/\n+$/, ''),
                };

                currentParent.push(state);
                break;
            }

            case 'heading': {
                currentParent.push(this._buildHeadingState(token));
                break;
            }

            case 'code': {
                currentParent.push(this._buildCodeState(token, trimUnnecessaryCodeBlockEmptyLines));
                break;
            }

            case 'table': {
                currentParent.push(this._buildTableState(token));
                break;
            }

            case 'html': {
                const text = token.text.trim();
                const isSingleImage = /^<img[^<>]+>$/.test(text);
                if (isSingleImage) {
                    state = {
                        name: 'paragraph' as const,
                        text,
                    };
                    currentParent.push(state);
                }
                else {
                    state = {
                        name: 'html-block' as const,
                        text,
                    };
                    currentParent.push(state);
                }
                break;
            }

            case 'multiplemath': {
                const text = token.text.trim();
                const { mathStyle = '' } = token;
                const state = {
                    name: 'math-block' as const,
                    text,
                    meta: { mathStyle },
                };
                currentParent.push(state);
                break;
            }

            case 'text': {
                value = token.text;
                while (stack[stack.length - 1]?.type === 'text') {
                    const next = stack.pop() as Extract<TBlockToken, { type: 'text' }>;
                    value += `\n${next.text}`;
                }
                state = {
                    name: 'paragraph',
                    text: value,
                };
                currentParent.push(state);
                break;
            }

            case 'paragraph': {
                value = token.text;
                state = {
                    name: 'paragraph' as const,
                    text: value,
                };
                currentParent.push(state);
                break;
            }

            case 'def': {
                // Keep reference definitions as raw paragraph text for rendering and lossless Markdown round-trips.
                state = {
                    name: 'paragraph' as const,
                    text: token.raw.replace(/\n+$/, ''),
                };
                currentParent.push(state);
                break;
            }

            default:
                debug.warn(`Unknown type ${token.type}`);
                break;
        }
    }

    private _buildHeadingState(token: Extract<TBlockToken, { type: 'heading' }>): IAtxHeadingState | ISetextHeadingState {
        const { headingStyle, depth } = token;
        const raw = token.raw.replace(/\n+$/, '');
        if (headingStyle === 'atx') {
            return {
                name: 'atx-heading',
                meta: { level: depth },
                text: raw,
            };
        }

        const underlineStart = raw.lastIndexOf('\n');
        return {
            name: 'setext-heading',
            meta: { level: depth },
            text: raw.slice(0, underlineStart),
            syntax: { underline: raw.slice(underlineStart + 1) },
        };
    }

    private _buildTableState(token: Extract<TBlockToken, { type: 'table' }>): ITableState {
        const { header, align, rows } = token;
        const tableState: ITableState = {
            name: 'table',
            children: [],
        };

        // Store the cell text as marked emits it (with the table `\|`
        // escape already resolved to a literal `|`), so the editor shows
        // `` `|` `` rather than the escaped `` `\|` `` inside inline code
        // (#4849). `escapeText` re-adds the `\|` escape on serialization,
        // keeping the markdown round-trip intact.
        for (const row of [header, ...rows]) {
            const { minHeight } = row[0] as ISizedTableCell;
            tableState.children.push({
                name: 'table.row',
                ...(minHeight && { minHeight }),
                children: row.map((cell: ISizedTableCell, i) => ({
                    name: 'table.cell',
                    meta: { align: align[i] || 'none', ...(cell.width && { width: cell.width }) },
                    text: cell.text,
                })),
            });
        }

        return tableState;
    }

    private _buildCodeState(
        token: Extract<TBlockToken, { type: 'code' }>,
        trimUnnecessaryCodeBlockEmptyLines: boolean,
    ): TState {
        const { codeBlockStyle, text, lang: infoString = '', raw = '' } = token;
        // Marked includes the final line terminator for indented code.
        // Read the opening fence itself so its character (` or ~) and
        // run length both survive the round trip (CommonMark §4.5).
        const fence = parseFenceLine(raw);
        const { fenceLength, fenceChar } = fence ?? {};
        // Preserve info-string attributes; diagram detection uses only the first word.
        const info = (fence?.info ?? infoString).trim();
        const lang = codeFenceLanguage(info);
        // walkTokens adds 'fenced', which marked's declared codeBlockStyle type omits.
        const isFenced = (codeBlockStyle as 'indented' | 'fenced' | undefined) === 'fenced';
        const input = isFenced && isInputFence(info);

        // Marked excludes the line break before a closing fence, so a trailing newline represents a blank row.
        let value = isFenced ? text : text.replace(/\n$/, '');
        // Fix: #1265.
        if (
            !input && trimUnnecessaryCodeBlockEmptyLines
            && (value.endsWith('\n') || value.startsWith('\n'))
            && !parseCodeFenceAnnotations(info).ranges.length
        ) {
            value = value.replace(/\n+$/, '').replace(/^\n+/, '');
        }

        const diagramType = diagramTypeOfLang(lang);
        if (diagramType)
            return createDiagramState(diagramType, value);

        return {
            name: 'code-block' as const,
            meta: {
                type: isFenced ? 'fenced' : 'indented',
                lang: info,
                ...(isFenced && fenceLength && fenceLength > 3 ? { fenceLength } : {}),
                ...(isFenced ? { fenceChar: fenceChar ?? '`' } : {}),
            },
            text: value,
        };
    }
}
