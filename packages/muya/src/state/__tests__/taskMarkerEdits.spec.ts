import { describe, expect, it } from 'vitest';
import { taskMarkerEdits } from '../taskMarkerEdits';

const options = { footnote: true, fancyLists: true, githubAlerts: true, multilineBlockquote: true };

describe('task marker positions within the rendered root', () => {
    it.each([
        ['- [ ]', [0, 0]],
        ['-\t[ ] task', [0, 0]],
        ['1. [ ] task', [0, 0]],
        ['(a) [ ] foo\n(b) [x] bar', [0, 0]],
        ['> > - [ ] nested', [0, 0, 0, 0]],
        ['> [!NOTE]\n> - [ ] task', [0, 0, 0]],
        ['>>>\n- [ ] task\n>>>', [0, 0, 0]],
        ['[^id]: - [ ] task', [0, 0, 0]],
        ['> - plain\n> - [ ] next\n> - end', [0, 1, 0]],
        ['- [x] parent\n  - [ ] child', [0, 0, 1, 0]],
    ] as const)('edits a single real marker in %s', (text, path) => {
        const from = text.indexOf('[ ]') + 1;
        expect(taskMarkerEdits(text, { path: [...path], checked: false }, options, false))
            .toEqual([{ from, to: from + 1, insert: 'x' }]);
    });

    it('distinguishes duplicate items from code, HTML and inline examples inside the same quote', () => {
        const text = '> ~~~\n> - [ ] same\n> ~~~\n>\n> <div>\n> - [ ] same\n> </div>\n>\n> - [ ] same [ ] text\n> - [ ] same';
        const from = text.lastIndexOf('[ ]') + 1;
        expect(taskMarkerEdits(text, { path: [0, 2, 1], checked: false }, options, false))
            .toEqual([{ from, to: from + 1, insert: 'x' }]);
    });

    it('maps back past projected media and UTF-16 surrogate pairs', () => {
        const text = `- [ ] 🍃 ![a](data:image/png;base64,${'A'.repeat(70000)})\n- [X] next`;
        const from = text.indexOf('[X]') + 1;
        expect(taskMarkerEdits(text, { path: [0, 1], checked: true }, options, false))
            .toEqual([{ from, to: from + 1, insert: ' ' }]);
    });

    it('updates descendants and derives ancestor state without touching an already completed sibling', () => {
        const text = '- [ ] top\n  - [X] child\n  - [ ] child\n    - [ ] bottom';
        const changes = taskMarkerEdits(text, { path: [0, 0, 1, 1], checked: false }, options, true);
        expect(changes.map(edit => edit.from)).toEqual(Array.from(text.matchAll(/\[ \]/g), match => match.index + 1));
        expect(changes.every(edit => edit.insert === 'x')).toBe(true);
        expect(taskMarkerEdits(text, { path: [0, 0, 1, 0], checked: true }, options, true)).toHaveLength(1);
    });

    it('rejects stale paths, mismatched states and fake tasks', () => {
        const request = { path: [0, 0], checked: false };
        for (const source of ['- [x] done', '    - [ ] code', '~~~\n- [ ] code\n~~~', '<div>\n- [ ] html\n</div>'])
            expect(taskMarkerEdits(source, request, options, false)).toEqual([]);
        expect(taskMarkerEdits('- [ ] real', { ...request, path: [0, 1] }, options, false)).toEqual([]);
    });
});
