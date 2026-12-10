import type { IParagraphState, TState } from '../state/types';
import type { Labels, ReferenceDefinitionToken } from './model/types';
import { decodeMarkdownString } from '../utils/markdownEscape';
import { beginRules } from './parser/rules';
import { normalizeReferenceLabel } from './referenceLabel';

export function parseReferenceDefinition(text: string): Omit<ReferenceDefinitionToken, 'type' | 'parent' | 'range'> | null {
    const match = beginRules.reference_definition.exec(text);
    if (!match)
        return null;
    return {
        raw: match[0],
        leftBracket: match[1],
        label: match[2],
        backlash: match[3] || '',
        rightBracket: match[4],
        leftHrefMarker: match[5] || '',
        href: match[6] ?? match[8] ?? '',
        rightHrefMarker: match[7] || '',
        leftTitleSpace: match[9] ?? '',
        titleMarker: match[10] || '',
        title: match[11] || '',
        rightTitleSpace: match[12] || '',
    };
}

export function getReferenceDefinition(blockOrState: Pick<IParagraphState, 'text'>) {
    const definition = parseReferenceDefinition(blockOrState.text);
    if (!definition)
        return { label: null, info: null };
    return {
        label: normalizeReferenceLabel(definition.label + definition.backlash),
        info: {
            href: decodeMarkdownString(definition.href),
            title: decodeMarkdownString(definition.title),
        },
    };
}

function* paragraphsIn(state: readonly TState[]): Generator<IParagraphState> {
    const stack: Iterator<TState>[] = [state[Symbol.iterator]()];
    while (stack.length) {
        const next = stack[stack.length - 1].next();
        if (next.done) {
            stack.pop();
            continue;
        }
        const block = next.value;
        if (block.name === 'paragraph')
            yield block;
        else if ('children' in block && Array.isArray(block.children))
            stack.push(block.children[Symbol.iterator]());
    }
}

export function getReferenceDefinitionParagraphs(block: TState): IParagraphState[] {
    return Array.from(paragraphsIn([block])).filter(paragraph => parseReferenceDefinition(paragraph.text));
}

export class ReferenceDefinitionIndex {
    private _labelsState: readonly TState[] | null = null;
    private _labels: Labels = new Map();

    // Definitions live in paragraphs across the document; rescanning for every block caused #4887.
    collect(state: readonly TState[], read = getReferenceDefinition): Labels {
        if (this._labelsState === state)
            return this._labels;

        const labels = new Map();
        for (const paragraph of paragraphsIn(state)) {
            const { label, info } = read(paragraph);
            if (label && info && !labels.has(label))
                labels.set(label, info);
        }

        this._labels = labels;
        this._labelsState = state;
        return labels;
    }
}
