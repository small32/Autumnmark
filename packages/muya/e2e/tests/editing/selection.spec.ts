import { expect, test } from '../fixtures/muya';
import { loadMarkdown, metaKey } from '../helpers/keyboard';
import { editor, toolbar } from '../helpers/selectors';

test.describe('selection', () => {
    for (const [direction, xOffset] of [
        ['forward', 8],
        ['backward', 8],
        ['forward', -2],
        ['backward', -2],
    ] as const) {
        const startPosition = xOffset < 0 ? 'the line start' : 'within the text';
        test(`dragging ${direction} from ${startPosition} selects through consecutive HTML previews`, async ({ page }) => {
            const html = ['prompt', 'history', 'response1']
                .map(name => `<${name}>\n{{${name}}}\n</${name}>`)
                .join('\n\n');
            await loadMarkdown(page, `Before.\n\n${html}\n\nAfter.\n`);
            const previews = page.locator('.mu-html-preview');
            await expect(previews).toHaveCount(3);
            const start = direction === 'forward' ? 0 : 2;
            const end = 2 - start;
            const points = await Promise.all([start, 1, end].map(async (index) => {
                const box = await previews.nth(index).boundingBox();
                if (!box)
                    throw new Error('HTML preview is not visible');
                return { x: box.x + xOffset, y: box.y + box.height / 2 };
            }));

            await page.mouse.move(points[0].x, points[0].y);
            await page.mouse.down();
            await page.mouse.move(points[1].x, points[1].y, { steps: 8 });
            await page.mouse.move(points[2].x, points[2].y, { steps: 8 });
            await page.mouse.up();

            await expect.poll(() => page.evaluate(() => {
                const muya = window.muya!;
                return {
                    text: muya.getSelectedText(),
                    direction: muya.editor.selection.getTextSelection()?.direction,
                };
            })).toEqual({ text: html, direction });
        });
    }

    test('keeps keyboard-selected block endpoints across a transient native collapse', async ({ page }) => {
        await page.evaluate(() => window.muya!.setContent('alpha\n\nbeta\n'));
        await page.locator(editor.paragraph).first().click();
        await page.evaluate(() => {
            window.muya!.editor.scrollPage!.firstContentInDescendant()!.setCursor(0, 0, true);
        });
        await page.keyboard.down('Shift');
        for (let i = 0; i < 8; i++)
            await page.keyboard.press('ArrowRight');
        await page.keyboard.up('Shift');
        const selected = await page.evaluate(() => window.muya!.getSelectionState());
        expect(selected?.kind).toBe('text');
        if (selected?.kind === 'text')
            expect(selected.anchor.path).not.toEqual(selected.focus.path);

        await page.evaluate(() => {
            const muya = window.muya!;
            const block = muya.editor.scrollPage!.firstContentInDescendant()!;
            const text = document.createTreeWalker(block.domNode!, NodeFilter.SHOW_TEXT).nextNode();
            window.getSelection()!.collapse(text, 0);
            muya.updateParagraph('blockquote');
        });
        await expect.poll(() => page.evaluate(() => window.muya!.getMarkdown()))
            .toBe('> alpha\n>\n> beta\n');
    });

    test('#select-all button (clicked twice) selects across blocks', async ({ page }) => {
        await page.evaluate(() => {
            window.muya!.setContent('first paragraph\n\nsecond paragraph\n');
        });
        await page.locator(editor.paragraph).first().click();
        // selectAll's semantics: first call selects within the active block,
        // a subsequent call (when current block is already fully selected)
        // spans the whole document.
        await page.locator(toolbar.selectAll).click();
        await page.locator(toolbar.selectAll).click();
        const hasMultiBlockSelection = await page.evaluate(() => {
            const sel = window.muya!.editor.selection.getTextSelection();
            if (!sel)
                return false;
            const { anchor, focus } = sel;
            return anchor.block !== focus.block;
        });
        expect(hasMultiBlockSelection).toBe(true);
    });

    test('Cmd/Ctrl+A selects the whole document', async ({ page }) => {
        await page.evaluate(() => {
            window.muya!.setContent('alpha\n\nbeta\n\ngamma\n');
        });
        await page.locator(editor.paragraph).first().click();
        await page.keyboard.press(`${metaKey()}+a`);
        // After select-all the browser selection should span across blocks.
        const selText = await page.evaluate(() => window.getSelection()?.toString());
        expect(selText).toContain('alpha');
        expect(selText).toContain('gamma');
    });
});
