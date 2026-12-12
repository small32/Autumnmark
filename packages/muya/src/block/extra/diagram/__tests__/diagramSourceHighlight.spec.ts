// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../../../../muya';
import { insertBlockBelowByLabel } from '../../../blockTransforms';

vi.mock('../../../../utils/diagram/render', async importOriginal => ({
    ...await importOriginal<object>(),
    renderDiagram: vi.fn(),
}));

let muya: Muya;

function boot(markdown: string) {
    const host = document.createElement('div');
    document.body.append(host);
    muya = new Muya(host, { markdown });
    muya.init({ focus: false });
}

afterEach(() => {
    muya.destroy();
    muya.domNode.remove();
});

describe('diagram source highlighting', () => {
    it('loads Mermaid syntax for existing diagram state with a YAML language', async () => {
        const text = 'flowchart LR\nA[Draft] --> B[Review]';
        const markdown = `\`\`\`mermaid\n${text}\n\`\`\`\n`;
        boot(markdown);

        const source = muya.domNode.querySelector('.mu-diagram-source')!;
        await vi.waitFor(() => {
            expect(source.querySelector('.token.keyword')?.textContent).toBe('flowchart');
            expect(source.querySelector('.token.arrow')?.textContent).toBe('-->');
        });
        expect(muya.getMarkdown()).toBe(markdown);
    });

    it('highlights Flowchart.js source entered after inserting an empty diagram', async () => {
        boot('Before');
        const page = muya.editor.scrollPage!;
        const paragraph = page.firstContentInDescendant()!.parent!;
        muya.transact(() => insertBlockBelowByLabel({ block: paragraph, muya, label: 'diagram flowchart' }));

        const content = page.lastContentInDescendant()!;
        muya.transact(() => {
            content.text = 'step=>condition: Ready?|approved\nstep(yes, right)->done';
            content.update();
        });
        const source = muya.domNode.querySelector('.mu-diagram-source')!;
        await vi.waitFor(() => {
            expect(source.querySelector('.token.keyword')?.textContent).toBe('condition');
            expect(source.querySelector('.token.label')?.textContent).toBe('Ready?');
            expect(source.querySelector('.token.branch')?.textContent).toBe('yes');
        });
        expect(muya.getMarkdown()).toContain(`\`\`\`flowchart\n${content.text}\n\`\`\``);
    });
});
