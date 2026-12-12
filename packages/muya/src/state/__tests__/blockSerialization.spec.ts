// @vitest-environment happy-dom
import type Parent from '../../block/base/parent';
import type TreeNode from '../../block/base/treeNode';
import type CodeBlock from '../../block/commonMark/codeBlock';
import type { Nullable } from '../../types';
import type { ICodeBlockState } from '../types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../../muya';
import { MarkdownToState, parseMarkdownWithSourceOffsets } from '../markdownToState';
import ExportMarkdown from '../stateToMarkdown';

function roundTrip(md: string): string {
    const states = new MarkdownToState({
        footnote: false,
        texMathDollars: true,
        texMathGfm: false,
        texMathSingleBackslash: false,
        texMathDoubleBackslash: false,
        trimUnnecessaryCodeBlockEmptyLines: false,
        frontMatter: true,
    }).generate(md);
    return new ExportMarkdown({ listIndentation: 1 }).generate(states);
}

function parse(md: string) {
    return new MarkdownToState({
        footnote: false,
        texMathDollars: true,
        texMathGfm: false,
        texMathSingleBackslash: false,
        texMathDoubleBackslash: false,
        trimUnnecessaryCodeBlockEmptyLines: false,
        frontMatter: true,
    }).generate(md);
}

const bootedHosts: HTMLElement[] = [];

beforeEach(() => {
    window.MUYA_VERSION = 'test';
});

afterEach(() => {
    while (bootedHosts.length)
        bootedHosts.pop()!.remove();
});

function bootMuya(markdown: string): Muya {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const muya = new Muya(host, { markdown } as ConstructorParameters<typeof Muya>[1]);
    muya.init();
    bootedHosts.push(muya.domNode);
    return muya;
}

function findCodeBlock(muya: Muya): CodeBlock {
    let node: Nullable<TreeNode> = muya.editor.scrollPage!.firstContentInDescendant();
    while (node && node.blockName !== 'code-block')
        node = node.parent;
    return node as CodeBlock;
}

describe('stateToMarkdown — empty paragraphs', () => {
    it.each([
        ['paragraph', 'Middle'],
        ['atx-heading', '# Heading'],
        ['table', '| Name |\n| ---- |\n| Cell |'],
        ['code-block', '~~~text\nCode\n~~~'],
        ['math-block', '$$\nx+y\n$$'],
    ])('round-trips empty paragraphs on both sides of a %s', (name, block) => {
        const blocks = ['Before', block, 'After'];
        const paragraph = { name: 'paragraph', text: '' };
        expect(parse(`${blocks.join('\n\n')}\n`).map(state => state.name)).toEqual(['paragraph', name, 'paragraph']);

        for (const lineEnds of [3, 4, 8]) {
            const separator = '\n'.repeat(lineEnds);
            const markdown = `${blocks.join(separator)}\n`;
            const { state, offsets } = parseMarkdownWithSourceOffsets(markdown, {});
            const count = Math.ceil((lineEnds - 2) / 2);
            expect(state).toHaveLength(3 + count * 2);
            expect(state[count + 1].name).toBe(name);
            for (let i = 0; i < count; i++) {
                const first = i + 1;
                const second = count + i + 2;
                expect(state[first]).toMatchObject(paragraph);
                expect(state[second]).toMatchObject(paragraph);
                expect(offsets[first]).toBe('Before'.length + 2 + i * 2);
                expect(offsets[second]).toBe('Before'.length + lineEnds + block.length + 2 + i * 2);
            }
            expect(roundTrip(markdown)).toBe(markdown);
        }
    });

    it('keeps a short blank paragraph when rebuilding live editor state', () => {
        const markdown = 'Before\n\n\n# Heading\n\n\nAfter\n';
        const muya = bootMuya(markdown);
        expect(muya.domNode.querySelectorAll('.mu-paragraph')).toHaveLength(4);
        const state = muya.editor.scrollPage!.children.map(block => (block as Parent).getState());
        muya.setContent(state);
        expect(muya.getMarkdown()).toBe(markdown);
    });

    it.each([0, 1, 2, 7, 40])('round-trips %i empty paragraphs at each document edge', (count) => {
        const before = '\n'.repeat(count * 2);
        const markdown = `${before}# Heading${'\n'.repeat(1 + count * 2)}`;
        const { state, offsets } = parseMarkdownWithSourceOffsets(markdown, {});
        expect(state).toHaveLength(count * 2 + 1);
        expect(state[count].name).toBe('atx-heading');
        expect(state.filter(block => block.name === 'paragraph' && block.text === '')).toHaveLength(count * 2);
        expect(offsets[count]).toBe(before.length);
        expect(roundTrip(markdown)).toBe(markdown);
    });

    it('keeps the original line ending counts in Markdown from other editors', () => {
        for (const markdown of ['\nAfter\n\n', '\n\n\nAfter\n\n\n\n', '---\nname: test\n---\n\n\n\n\n', '$$\nx+y\n$$\n\n\n\n\n']) {
            expect(roundTrip(markdown)).toBe(markdown);
        }
    });

    it('restores each editable paragraph in a whitespace-only document', () => {
        const markdown = '\n'.repeat(5);
        expect(parse(markdown)).toEqual(Array.from({ length: 3 }, () => ({ name: 'paragraph', text: '' })));
        expect(roundTrip(markdown)).toBe(markdown);
    });

    it('ignores outer whitespace on a document fragment', () => {
        const { state } = parseMarkdownWithSourceOffsets('\n\n\nBefore\n\n\n# Heading\n\n\n\n\n', {
            preserveLeadingEmptyParagraphs: false,
            preserveTrailingEmptyParagraphs: false,
        });
        expect(state.map(block => block.name)).toEqual(['paragraph', 'paragraph', 'atx-heading']);
    });
});

describe('stateToMarkdown — heading round-trip', () => {
    it('round-trips an atx heading at every level', () => {
        const md = `# h1

## h2

### h3

#### h4

##### h5

###### h6
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a setext h1 with `===` underline', () => {
        const md = `Hello world
===========
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a setext h2 with `---` underline', () => {
        const md = `Hello world
-----------
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a thematic break', () => {
        const md = `before

---

after
`;
        expect(roundTrip(md)).toBe(md);
    });
});

describe('stateToMarkdown — code block round-trip', () => {
    it('round-trips a fenced code block with a language tag', () => {
        const md = `\`\`\`js
const x = 1;
const y = 2;
\`\`\`
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a fenced code block without a language tag', () => {
        const md = `\`\`\`
plain code
two lines
\`\`\`
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a fenced code block containing blank lines', () => {
        const md = `\`\`\`js
line 1

line 3
\`\`\`
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a tilde-fenced code block with a language tag', () => {
        const md = `~~~js
const x = 1;
~~~
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a tilde-fenced code block without a language tag', () => {
        const md = `~~~
plain code
~~~
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('keeps the tilde fence when its info string contains backticks', () => {
        // CommonMark §4.5 Example 146: a tilde info string may contain
        // backticks and tildes; the fence character must not be rewritten.
        const md = `~~~aa \`\`\` ~~~
foo
~~~
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('always records fenceChar for fenced blocks', () => {
        const tilde = parse('~~~js\nx\n~~~\n')[0] as ICodeBlockState;
        expect(tilde.meta).toEqual({ type: 'fenced', lang: 'js', fenceChar: '~' });

        const backtick = parse('```js\nx\n```\n')[0] as ICodeBlockState;
        expect(backtick.meta).toEqual({ type: 'fenced', lang: 'js', fenceChar: '`' });

        const indented = parse('    x\n')[0] as ICodeBlockState;
        expect(indented.meta.fenceChar).toBeUndefined();
    });

    it('grows the tilde fence past an interior run of the same character', () => {
        const md = `~~~~
~~~
~~~~
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('switches to a tilde fence when a backtick fence carries a backtick in its info string', () => {
        const out = new ExportMarkdown({ listIndentation: 1 }).generate([
            { name: 'code-block', meta: { type: 'fenced', lang: 'a`b', fenceChar: '`' }, text: 'x' },
        ]);
        expect(out).toContain('~~~a`b');
        expect(out).toContain('~~~\n');
    });
});

describe('stateToMarkdown — blockquote round-trip', () => {
    it('round-trips a single-line blockquote', () => {
        const md = `> quoted
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a multi-line blockquote', () => {
        const md = `> first line
> second line
> third line
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a nested blockquote', () => {
        const md = `> outer
>
> > inner quoted
`;
        expect(roundTrip(md)).toBe(md);
    });
});

describe('stateToMarkdown — math block round-trip', () => {
    it('round-trips a `$$`-delimited math block', () => {
        const md = `$$
a^2 + b^2 = c^2
$$
`;
        expect(roundTrip(md)).toBe(md);
    });
});

describe('stateToMarkdown — table round-trip', () => {
    // The column width emitted by stateToMarkdown is `max(5, cell+2)`, so a
    // table with single-character cells canonicalises to width-5 columns.
    it('round-trips a simple 2x2 table with default alignment', () => {
        const md = `| a   | b   |
| --- | --- |
| 1   | 2   |
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a table with explicit left/center/right alignment', () => {
        const md = `| a   | b   | c   |
|:--- |:---:| ---:|
| 1   | 2   | 3   |
`;
        expect(roundTrip(md)).toBe(md);
    });
});

describe('stateToMarkdown — table edge cases', () => {
    it('round-trips a cell containing an escaped pipe', () => {
        // Pipes inside cells must be `\|`-escaped both at parse time
        // (markdownToState.restoreTableEscapeCharacters) and at serialize
        // time. Column width is `max(5, longestCell + 2)`, so col 1 (one
        // char `a`) gets width 5 and col 2 (`b \|piped`, 9 chars) gets 11.
        const md = `| a   | b \\|piped |
| --- | --------- |
| 1   | 2         |
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('serialises an empty trailing cell as a blank cell, not nothing', () => {
        const md = `| a   | b   |
| --- | --- |
| 1   |     |
`;
        expect(roundTrip(md)).toBe(md);
    });
});

describe('muya getMarkdown — ordered list source markers', () => {
    // `getMarkdown` serializes the JSON state, which only sees block metadata
    // once an edit re-inserts the list from `block.getState()` (as toggling a
    // loose list or indenting does). Replacing the list with its clone forces
    // that path without changing the list's structure.
    it('preserves repeated ordered markers after the list is rebuilt from its blocks (#4772)', () => {
        const md = `Below is the numbered list:

1. One
1. Two
1. Three

Text after numbered list.
`;
        const muya = bootMuya(md);
        const list = muya.editor.scrollPage!.find(1) as Parent;

        list.replaceWith(list.clone());
        muya.flush();

        expect(muya.getMarkdown()).toBe(md);
    });
});

describe('markdownToState — indented code block', () => {
    it('parses a 4-space-indented block as a code-block with meta.type "indented"', () => {
        const states = parse('    code\n');

        expect(states.length).toBe(1);
        const state = states[0];
        expect(state.name).toBe('code-block');
        if (state.name !== 'code-block')
            throw new Error('expected a code-block state');
        expect(state.meta.type).toBe('indented');
        expect(state.meta.lang).toBe('');
        expect(state.text).toBe('code');
    });

    it('round-trips an indented code block back to 4-space-indented markdown', () => {
        const md = '    code\n';
        expect(roundTrip(md)).toBe(md);
    });

    it('round-trips a multi-line indented code block preserving each line indent', () => {
        const md = '    line one\n    line two\n';
        expect(roundTrip(md)).toBe(md);
    });
});

describe('codeBlock — fence metadata', () => {
    it('applies a height edit once when the block was built from the document snapshot', () => {
        const muya = bootMuya('');
        const source = '~~~ts title="example.ts"\nfirst\nsecond\nthird\n~~~\n';
        muya.setContent(source);
        const block = findCodeBlock(muya);
        const snapshot = muya.editor.jsonState.rawState;
        block.setMaxLines(2);
        expect(snapshot[0]).toMatchObject({ meta: { lang: 'ts title="example.ts"' } });
        expect(muya.getMarkdown()).toBe(source.replace('example.ts"', 'example.ts" max-lines=2'));
        muya.undo();
        expect(muya.getMarkdown()).toBe(source);
    });
});

describe('codeBlock — setting lang promotes an indented block to fenced', () => {
    it('flips meta.type indented -> fenced and updates the live block lang', async () => {
        const muya = bootMuya('    code\n');
        const codeBlock = findCodeBlock(muya);
        expect(codeBlock).toBeTruthy();
        expect(codeBlock.meta.type).toBe('indented');

        codeBlock.lang = 'js';

        expect(codeBlock.meta.type).toBe('fenced');
        expect(codeBlock.meta.lang).toBe('js');

        await vi.waitFor(() => {
            const state = muya.getState()[0];
            expect(state.name).toBe('code-block');
            if (state.name !== 'code-block')
                throw new Error('expected a code-block state');
            expect(state.meta.type).toBe('fenced');
            expect(state.meta.fenceChar).toBe('`');
        });
    });

    it('swaps the DOM class from mu-indented-code to mu-fenced-code', () => {
        const muya = bootMuya('    code\n');
        const codeBlock = findCodeBlock(muya);
        const node = codeBlock.domNode as HTMLElement;
        expect(node.classList.contains('mu-indented-code')).toBe(true);
        expect(node.classList.contains('mu-fenced-code')).toBe(false);

        codeBlock.lang = 'js';

        expect(node.classList.contains('mu-indented-code')).toBe(false);
        expect(node.classList.contains('mu-fenced-code')).toBe(true);
    });

    it('emits a fenced block from getMarkdown (CHARACTERIZATION: drops the language tag — see suspectedBugs)', async () => {
        const muya = bootMuya('    code\n');
        const codeBlock = findCodeBlock(muya);

        codeBlock.lang = 'js';

        // The setter dispatches an OT op ONLY for `meta.type`, never for
        // `meta.lang`. So the serialized JSON state ends up `fenced` but with
        // an EMPTY language: getMarkdown opens a bare ``` fence and the `js`
        // info string is lost. This pins the actual current behaviour.
        await vi.waitFor(() => {
            const md = muya.getMarkdown();
            expect(md).toContain('```');
            expect(md).toContain('code');
        });

        const md = muya.getMarkdown();
        expect(md.startsWith('    ')).toBe(false);
        // Bug: the language tag never reaches the serializer.
        expect(md).not.toContain('```js');
        expect(md).toBe('```\ncode\n```\n');

        const state = muya.getState()[0];
        if (state.name !== 'code-block')
            throw new Error('expected a code-block state');
        expect(state.meta.lang).toBe('');
        expect(codeBlock.meta.lang).toBe('js');
    });
});

describe('stateToMarkdown — frontmatter round-trip', () => {
    it('round-trips a YAML frontmatter block', () => {
        const md = `---
title: hello
author: world
---

# body
`;
        expect(roundTrip(md)).toBe(md);
    });

    it('does not mistake a paragraph ending in --- for closing front matter', () => {
        const md = '---\nA paragraph ending with ---\n\n## Heading\n';
        const states = new MarkdownToState().generate(md);

        expect(states.map(block => block.name)).toEqual(['thematic-break', 'paragraph', 'atx-heading']);
        expect(roundTrip(md)).toBe('---\n\nA paragraph ending with ---\n\n## Heading\n');
    });

    it.each([
        ['---', '---', 'title: Example'],
        ['+++', '+++', 'title = "Example"'],
        [';;;', ';;;', '{"title":"Example"}'],
        ['{', '}', '"title": "Example { }",\n"nested": {\n"title": "Details"\n}'],
    ])('round-trips %s metadata directly followed by a heading', (start, end, metadata) => {
        const markdown = `${start}\n${metadata}\n${end}\n## Heading\n`;
        const parser = new MarkdownToState();
        const state = parser.generate(markdown);

        expect(state.map(block => block.name)).toEqual(['frontmatter', 'atx-heading']);
        expect(state[0]).toMatchObject({ text: metadata });
        expect(parser.generate(roundTrip(markdown))).toEqual(state);
    });

    it('preserves the indentation and blank lines of multiline metadata', () => {
        const markdown = '---\n\n  title: Example\n  description: |\n    extra indentation\n\n---\n\n## Heading\n';
        expect(roundTrip(markdown)).toBe(markdown);
    });
});
