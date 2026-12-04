import type { Muya } from '../muya';
import type { ITextSelection } from '../selection/types';
import type { IAtxHeadingState, IParagraphState, ISetextHeadingState } from '../state/types';
import type Content from './base/content';
import type Parent from './base/parent';
import { parseInline } from '../inline/parser/lexer';
import { parseReferenceDefinition } from '../inline/referenceDefinitions';
import { sliceInlineMarkdown } from '../inline/serialization';
import { createTextSelectionState, isLegalOffset } from '../selection/state';
import { SelectionDirection, SelectionType } from '../selection/types';
import { atxHeadingBodyRange, changeAtxHeadingLevel } from '../state/headings';
import { MarkdownToState } from '../state/markdownToState';
import { ScrollPage } from './scrollPage';

type THeadingSource = IParagraphState | IAtxHeadingState | ISetextHeadingState;

interface IHeadingSlice {
    block: Parent;
    content: Content;
    state: THeadingSource;
    start: number;
    end: number;
    before: string;
    selected: string;
    after: string;
}

function sliceBlock(muya: Muya, content: Content, start: number, end: number): IHeadingSlice | 'unsupported' | undefined {
    const block = content.parent;
    if (!block?.parent)
        return 'unsupported';
    const state = block.getState();
    if (state.name !== 'paragraph' && state.name !== 'atx-heading' && state.name !== 'setext-heading')
        return 'unsupported';
    if (state.name === 'paragraph' && parseReferenceDefinition(state.text))
        return 'unsupported';
    const body = state.name === 'atx-heading' ? atxHeadingBodyRange(state.text) : { start: 0, end: state.text.length };
    const text = state.text.slice(body.start, body.end);
    const left = Math.max(0, start - body.start);
    const right = Math.min(text.length, end - body.start);
    if (right <= left || !text.slice(left, right).trim())
        return;

    const tokens = left > 0 || right < text.length
        ? parseInline(text, { labels: muya.editor.inlineEngine.labels, options: muya.options, profile: 'inline' })
        : [];
    const before = sliceInlineMarkdown(text, tokens, { start: 0, end: left })?.trim();
    const selected = sliceInlineMarkdown(text, tokens, { start: left, end: right })?.trim();
    const after = sliceInlineMarkdown(text, tokens, { start: right, end: text.length })?.trim();
    if (before === undefined || selected === undefined || after === undefined)
        return 'unsupported';
    if (selected)
        return { block, content, state, start: body.start + left, end: body.start + right, before, selected, after };
}

function selectedSlices(muya: Muya, selection: ITextSelection) {
    const { anchorBlock, focusBlock, direction } = selection.context;
    const reversed = direction === SelectionDirection.BACKWARD;
    const first = reversed ? focusBlock : anchorBlock;
    const last = reversed ? anchorBlock : focusBlock;
    const from = (reversed ? selection.focus : selection.anchor).offset;
    const to = (reversed ? selection.anchor : selection.focus).offset;
    // Split view formats a detached snapshot of the source editor's Markdown.
    if (!muya.domNode.contains(first.domNode ?? null) || !muya.domNode.contains(last.domNode ?? null)
        || !isLegalOffset(first.text, from) || !isLegalOffset(last.text, to)) {
        return;
    }

    const slices: IHeadingSlice[] = [];
    let content: Content | null = first;
    while (content) {
        const start = content === first ? from : 0;
        const end = content === last ? to : content.text.length;
        if (start < end) {
            const slice = sliceBlock(muya, content, start, end);
            if (slice === 'unsupported')
                return;
            if (slice)
                slices.push(slice);
        }
        if (content === last)
            return slices.length ? { slices, reversed } : undefined;
        content = content.nextContentInContext() ?? null;
    }
}

// A split may expose literal Markdown syntax at the start of a new paragraph.
function preserveParagraph(text: string, parser: MarkdownToState): string {
    const blocks = parser.generate(text);
    if (blocks.length === 1 && blocks[0].name === 'paragraph' && !parseReferenceDefinition(text))
        return text;
    return text.replace(/^([ \t]*(?:\d{1,9}(?=[.)]))?)([.#>+*_`~<[|=$)\\-])/gm, '$1\\$2');
}

function headingLine(text: string, level: number): string {
    const line = text
        .replace(/(^|[^\\])((?:\\\\)*)\\(?=\n)/g, '$1$2')
        .replace(/[ \t]*\n[ \t]*/g, ' ')
        .replace(/(^|[ \t])(#+)$/, '$1\\$2');
    return `${'#'.repeat(level)} ${line}`;
}

function replaceSlice(muya: Muya, slice: IHeadingSlice, level: number, parser: MarkdownToState) {
    const { block, content, state, before, selected, after, start, end } = slice;
    if (state.name !== 'paragraph' && state.meta.level === level)
        return { content, start, end };

    const remainder = (text: string): THeadingSource => {
        if (state.name === 'atx-heading')
            return { ...state, text: headingLine(text, state.meta.level) };
        const safeText = preserveParagraph(text, parser);
        if (state.name === 'setext-heading')
            return { ...state, text: safeText };
        return { name: 'paragraph', text: safeText };
    };
    const parent = block.parent!;
    if (before) {
        const part = remainder(before);
        parent.insertBefore(ScrollPage.loadBlock(part.name).create(muya, part), block);
    }
    const text = !before && !after && state.name === 'atx-heading'
        ? changeAtxHeadingLevel(state.text, level)
        : headingLine(selected, level);
    const heading = ScrollPage.loadBlock('atx-heading').create(muya, { name: 'atx-heading', meta: { level }, text });
    parent.insertBefore(heading, block);
    if (after) {
        const part = remainder(after);
        parent.insertBefore(ScrollPage.loadBlock(part.name).create(muya, part), block);
    }
    block.remove();
    return { content: heading.firstContentInDescendant()!, ...atxHeadingBodyRange(text) };
}

export function canMakeHeadingFromSelection(muya: Muya, selection: ITextSelection): boolean {
    return !selection.context.isCollapsed && !!selectedSlices(muya, selection);
}

export function makeHeadingFromSelection(muya: Muya, level: number): void {
    if (!muya.canMutate || muya.editor.isComposing || !Number.isInteger(level) || level < 1 || level > 6)
        return;
    const selection = muya.getSelection();
    if (selection?.kind !== SelectionType.TEXT || selection.context.isCollapsed)
        return;
    const plan = selectedSlices(muya, selection);
    if (!plan)
        return;
    const parser = new MarkdownToState({ ...muya.options, frontMatter: false });
    muya.transact(() => {
        const blocks = plan.slices.map(slice => replaceSlice(muya, slice, level, parser));
        const first = blocks[0]!;
        const last = blocks.at(-1)!;
        const start = { block: first.content, path: first.content.path, offset: first.start };
        const end = { block: last.content, path: last.content.path, offset: last.end };
        muya.setSelection(createTextSelectionState(plan.reversed ? end : start, plan.reversed ? start : end), {
            preventScroll: true,
            preserveFocus: !muya.domNode.isConnected,
        });
    });
}
