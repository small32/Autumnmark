import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/muya';
import { getMarkdown } from '../helpers/api';
import { editor, floats } from '../helpers/selectors';

async function selectAllOfFirstParagraph(page: Page) {
    const para = page.locator(editor.paragraph).first();
    // Triple-click to select the full paragraph text — this is the standard
    // browser gesture that fires selectionchange so the IFT pops up.
    await para.click({ clickCount: 3 });
    return para;
}

// Inline strong markers (`**`) are rendered as `span.mu-remove` sibling nodes
// either side of the `<strong.mu-inline-rule>` run. Source of truth:
// packages/muya/src/inline/renderer/delEmStrongFactory.ts builds
// `span.${className}.mu-remove` where className comes from
// Renderer#getClassName: when the caret is OUTSIDE the token the markers get
// `mu-hide` (collapsed); when the caret is INSIDE (checkConflicted true) they
// get `mu-gray` (revealed). `.mu-remove` is stable across both states, so we
// scope to it and assert the mu-hide/mu-gray toggle.
const strongMarker = `${editor.paragraph} span.mu-remove`;
const strongMarkerHidden = `${editor.paragraph} span.mu-remove.mu-hide`;
const strongMarkerGray = `${editor.paragraph} span.mu-remove.mu-gray`;

test.describe('inline format toolbar', () => {
    test('appears on text selection', async ({ page }) => {
        await page.evaluate(() => window.muya!.setContent('hello world'));
        await selectAllOfFirstParagraph(page);
        await expect(page.locator(floats.inlineFormatToolbar)).toBeVisible();
    });

    test('stays dismissed on an unrelated mouseup while text is still selected', async ({ page }) => {
        await page.evaluate(() => window.muya!.setContent('hello world'));
        await selectAllOfFirstParagraph(page);
        const toolbar = page.locator(floats.inlineFormatToolbar);
        await expect(toolbar).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(toolbar).not.toBeInViewport();
        await page.evaluate(() => {
            document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        await expect(toolbar).not.toBeInViewport();
        await selectAllOfFirstParagraph(page);
        await expect(toolbar).toBeInViewport();
    });

    for (const completion of ['compositionend', 'document load'] as const) {
        test(`resumes after ${completion} clears the editor composition state`, async ({
            page,
        }) => {
            await page.evaluate(() => window.muya!.setContent('hello world'));
            await selectAllOfFirstParagraph(page);
            const toolbar = page.locator(floats.inlineFormatToolbar);
            await expect(toolbar).toBeInViewport();
            await page.locator(editor.paragraphContent).dispatchEvent('compositionstart');
            expect(await page.evaluate(() => window.muya!.editor.isComposing)).toBe(true);
            await expect(toolbar).not.toBeInViewport();

            if (completion === 'compositionend')
                await page.locator(editor.paragraphContent).dispatchEvent('compositionend', {
                    data: '',
                });
            else await page.evaluate(() => window.muya!.setContent('new document'));

            expect(await page.evaluate(() => window.muya!.editor.isComposing)).toBe(false);
            await selectAllOfFirstParagraph(page);
            await expect(toolbar).toBeInViewport();
        });
    }

    test('clicking the strong button wraps the selection in **bold**', async ({ page }) => {
        await page.evaluate(() => window.muya!.setContent('hello world'));
        await selectAllOfFirstParagraph(page);
        await expect(page.locator(floats.inlineFormatToolbar)).toBeVisible();
        await page.locator(`${floats.inlineFormatToolbar} li.item.strong`).click();
        const md = await getMarkdown(page);
        expect(md).toContain('**hello world**');
    });

    test('clicking the em button wraps the selection in *italic*', async ({ page }) => {
        await page.evaluate(() => window.muya!.setContent('alpha'));
        await selectAllOfFirstParagraph(page);
        await page.locator(`${floats.inlineFormatToolbar} li.item.em`).click();
        const md = await getMarkdown(page);
        expect(md).toMatch(/[*_]alpha[*_]/);
    });

    test('strong run renders with collapsed (mu-hide) markers when the caret is outside', async ({
        page,
    }) => {
        await page.evaluate(() => window.muya!.setContent('a **bold** b'));
        // Click at the very start of the paragraph so the caret sits OUTSIDE
        // the strong token; the markers should collapse to `.mu-hide`.
        await page
            .locator(editor.paragraph)
            .first()
            .click({
                position: {
                    x: 2,
                    y: 2,
                },
            });

        const strongRun = page.locator(`${editor.paragraph} strong.mu-inline-rule`);
        await expect(strongRun).toHaveCount(1);
        await expect(strongRun).toHaveText('bold');

        // Two `**` marker spans, both collapsed via `.mu-hide`, none revealed.
        await expect(page.locator(strongMarker)).toHaveCount(2);
        await expect(page.locator(strongMarkerHidden)).toHaveCount(2);
        await expect(page.locator(strongMarkerGray)).toHaveCount(0);

        expect(await getMarkdown(page)).toContain('**bold**');
    });

    test('mu-hide toggles off the **markers as the caret enters the strong run, and back on as it leaves', async ({
        page,
    }) => {
        await page.evaluate(() => window.muya!.setContent('a **bold** b'));

        // 1) Caret outside the strong run → both markers carry `.mu-hide`.
        await page
            .locator(editor.paragraph)
            .first()
            .click({
                position: {
                    x: 2,
                    y: 2,
                },
            });
        await expect(page.locator(strongMarkerHidden)).toHaveCount(2);
        await expect(page.locator(strongMarkerGray)).toHaveCount(0);

        // 2) Move the caret INTO the strong run by clicking the rendered word.
        //    The markers re-render WITHOUT `.mu-hide` (they become `.mu-gray`,
        //    i.e. revealed) — this is the toggle the inline renderer performs
        //    via Renderer#getClassName + checkConflicted.
        await page.locator(`${editor.paragraph} strong.mu-inline-rule`).click();
        await expect(page.locator(strongMarkerHidden)).toHaveCount(0);
        await expect(page.locator(strongMarkerGray)).toHaveCount(2);

        // 3) Move the caret back OUT → `.mu-hide` returns on both markers.
        await page
            .locator(editor.paragraph)
            .first()
            .click({
                position: {
                    x: 2,
                    y: 2,
                },
            });
        await expect(page.locator(strongMarkerHidden)).toHaveCount(2);
        await expect(page.locator(strongMarkerGray)).toHaveCount(0);
    });

    test('anchors to the live selection and wraps all buttons after drag-selecting or shift-clicking out of a revealed inline format', async ({
        page,
    }) => {
        await page.evaluate(() => {
            window.muya!.setContent(
                '行尾 <span style="color: #3370ff">加两个后方空格</span> 或 反斜杠 会形成硬性换行',
            );
        });

        const para = page.locator(editor.paragraph).first();
        const wrapper = page.locator('.mu-format-picker-container');

        const wordRect = async (word: string) =>
            para.evaluate((element, target) => {
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                    const text = walker.currentNode.textContent ?? '';
                    const index = text.indexOf(target);
                    if (index !== -1) {
                        const range = document.createRange();
                        range.setStart(walker.currentNode, index);
                        range.setEnd(walker.currentNode, index + target.length);
                        return range.getBoundingClientRect().toJSON() as {
                            left: number;
                            top: number;
                            right: number;
                            bottom: number;
                            width: number;
                            height: number;
                        };
                    }
                }
                return null;
            }, word);

        const readLayout = () =>
            page.evaluate(() => {
                const floatBox = document.querySelector<HTMLElement>('.mu-format-picker-container')!;
                const lastItem = floatBox.querySelector<HTMLElement>('.mu-format-picker li.item:last-of-type')!;
                const sel = document.getSelection();
                const selRect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
                return {
                    opacity: Number.parseFloat(getComputedStyle(floatBox).opacity),
                    box: floatBox.getBoundingClientRect().toJSON() as {
                        left: number;
                        top: number;
                        right: number;
                        bottom: number;
                        width: number;
                        height: number;
                    },
                    lastItem: lastItem.getBoundingClientRect().toJSON() as {
                        left: number;
                        right: number;
                    },
                    selection: selRect
                        ? (selRect.toJSON() as {
                                left: number;
                                top: number;
                                right: number;
                                bottom: number;
                                width: number;
                                height: number;
                            })
                        : null,
                };
            });

        await para.locator('span[style]').click();
        const target = await wordRect('反斜杠');
        expect(target).not.toBeNull();

        await page.mouse.move(target!.left + 2, target!.top + target!.height / 2);
        await page.mouse.down();
        await page.mouse.move(target!.right - 2, target!.top + target!.height / 2, { steps: 6 });
        await page.mouse.up();

        await expect(wrapper).toHaveCSS('opacity', '1');
        const expectAnchored = () => expect.poll(async () => {
            const layout = await readLayout();
            if (!layout.selection)
                return false;
            const above = Math.abs((layout.box.bottom + 5) - layout.selection.top) <= 6;
            const below = Math.abs((layout.selection.bottom + 5) - layout.box.top) <= 6;
            return layout.opacity === 1 && (above || below);
        }).toBe(true);
        await expectAnchored();

        const dragLayout = await readLayout();
        expect(dragLayout.selection).not.toBeNull();
        expect(dragLayout.box.width).toBeGreaterThan(200);
        expect(dragLayout.lastItem.right).toBeLessThanOrEqual(dragLayout.box.right + 1);
        expect(dragLayout.lastItem.left).toBeGreaterThanOrEqual(dragLayout.box.left - 1);
        const dragSelCenter = (dragLayout.selection!.left + dragLayout.selection!.right) / 2;
        const dragBoxCenter = (dragLayout.box.left + dragLayout.box.right) / 2;
        expect(Math.abs(dragBoxCenter - dragSelCenter)).toBeLessThan(dragLayout.box.width);

        await para.locator('span[style]').click();
        const targetAfter = await wordRect('反斜杠');
        expect(targetAfter).not.toBeNull();

        await page.keyboard.down('Shift');
        await page.mouse.click(targetAfter!.right - 2, targetAfter!.top + targetAfter!.height / 2);
        await page.keyboard.up('Shift');

        await expect(wrapper).toHaveCSS('opacity', '1');
        await expectAnchored();
        const shiftLayout = await readLayout();
        expect(shiftLayout.selection).not.toBeNull();
        expect(shiftLayout.lastItem.right).toBeLessThanOrEqual(shiftLayout.box.right + 1);
    });

    test('follows small scrolls, stays inside the scrollport near the header, drops the colour panel below, and fits narrow panes', async ({
        page,
    }) => {
        const scrollerTop = await page.evaluate(() => {
            const container = window.muya!.domNode.parentElement!;
            const header = document.createElement('div');
            header.id = 'mock-header';
            header.style.cssText = 'height: 80px; width: 100%; position: relative; z-index: 2;';
            container.parentElement!.insertBefore(header, container);

            container.style.height = '420px';
            container.style.overflowY = 'auto';
            container.style.padding = '0';

            const lines = Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1} with selectable words`);
            window.muya!.setContent(lines.join('\n\n'));
            window.muya!.flush();

            return container.getBoundingClientRect().top;
        });

        const wrapper = page.locator('.mu-format-picker-container');

        const midPara = page.locator(editor.paragraph).nth(5);
        await midPara.click({ clickCount: 3 });
        await expect(wrapper).toHaveCSS('opacity', '1');
        const beforeTop = (await wrapper.boundingBox())!.y;

        await page.evaluate(() => {
            window.muya!.domNode.parentElement!.scrollTop += 24;
        });
        await expect.poll(async () => (await wrapper.boundingBox())!.y).toBeLessThan(beforeTop - 16);
        await expect(wrapper).toHaveCSS('opacity', '1');

        await page.evaluate(() => {
            const scroller = window.muya!.domNode.parentElement!;
            const first = document.querySelectorAll<HTMLElement>('.mu-paragraph')[0];
            scroller.scrollTop = Math.max(0, first.offsetTop - 4);
        });
        await page.locator(editor.paragraph).first().click({ clickCount: 3 });
        await expect(wrapper).toHaveCSS('opacity', '1');
        await expect.poll(async () => (await wrapper.boundingBox())!.y).toBeGreaterThanOrEqual(scrollerTop - 1);

        await page.locator(floats.colorToggle).hover();
        await expect(page.locator(floats.colorPicker)).toBeVisible();
        await expect(page.locator(`${floats.inlineFormatToolbar} li.item.color`)).toHaveClass(/mu-color-panel-below/);

        await page.evaluate(() => {
            const scroller = window.muya!.domNode.parentElement!;
            scroller.style.width = '200px';
            scroller.style.marginLeft = 'auto';
        });
        await page.locator(editor.paragraph).first().click({ clickCount: 3 });
        await expect(wrapper).toHaveCSS('opacity', '1');
        await expect.poll(async () => (await wrapper.boundingBox())!.x).toBeGreaterThanOrEqual(0);
        const narrowLayout = await page.evaluate(() => {
            const floatBox = document.querySelector<HTMLElement>('.mu-format-picker-container')!;
            const firstItem = floatBox.querySelector<HTMLElement>('.mu-format-picker li.item:first-of-type')!;
            const lastItem = floatBox.querySelector<HTMLElement>('.mu-format-picker li.item:last-of-type')!;
            return {
                viewportWidth: window.innerWidth,
                firstLeft: firstItem.getBoundingClientRect().left,
                lastRight: lastItem.getBoundingClientRect().right,
            };
        });
        expect(narrowLayout.firstLeft).toBeGreaterThanOrEqual(0);
        expect(narrowLayout.lastRight).toBeLessThanOrEqual(narrowLayout.viewportWidth + 0.5);
    });

    test('clamps vertically inside the scrollport for tall selections and hides if scrollport is shorter than the toolbar', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1110, height: 758 });
        await page.evaluate(() => {
            const container = window.muya!.domNode.parentElement!;
            container.style.cssText = 'position: fixed; top: 90px; left: 125px; width: 740px; height: 420px; overflow-y: auto; padding: 0; margin: 0;';
            const longText = 'The quick brown fox jumped over the lazy dog. '.repeat(80);
            window.muya!.setContent(longText);
            window.muya!.flush();
        });

        const para = page.locator(editor.paragraph).first();
        const wrapper = page.locator('.mu-format-picker-container');

        await para.click({ clickCount: 3, position: { x: 26, y: 14 } });
        await expect(wrapper).toHaveCSS('opacity', '1');

        const tallBox = (await wrapper.boundingBox())!;
        expect(tallBox.y).toBeGreaterThanOrEqual(90 - 0.5);
        expect(tallBox.y + tallBox.height).toBeLessThanOrEqual(510 + 0.5);

        await page.evaluate(() => {
            const container = window.muya!.domNode.parentElement!;
            container.style.height = '16px';
        });
        await page.setViewportSize({ width: 1100, height: 758 });
        await expect(wrapper).toHaveCSS('opacity', '0');
    });

    test('hides when the selected block or its ancestor becomes display:none instead of keeping a stale snapshot', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1110, height: 758 });
        await page.evaluate(() => {
            const container = window.muya!.domNode.parentElement!;
            container.style.cssText = 'position: fixed; top: 90px; left: 125px; width: 740px; height: 420px; overflow-y: auto; padding: 0; margin: 0;';
            window.muya!.setContent('Short selectable paragraph');
            window.muya!.flush();
        });

        const para = page.locator(editor.paragraph).first();
        const wrapper = page.locator('.mu-format-picker-container');

        await para.click({ clickCount: 3 });
        await expect(wrapper).toHaveCSS('opacity', '1');

        await page.evaluate(() => {
            window.muya!.editor.scrollPage!.firstContentInDescendant()!.domNode!.style.display = 'none';
        });
        await expect(wrapper).toHaveCSS('opacity', '0');

        await page.setViewportSize({ width: 1080, height: 758 });
        await page.waitForTimeout(150);
        await expect(wrapper).toHaveCSS('opacity', '0');

        await page.evaluate(() => {
            window.muya!.editor.scrollPage!.firstContentInDescendant()!.domNode!.style.display = '';
        });
        await para.click({ clickCount: 3 });
        await expect(wrapper).toHaveCSS('opacity', '1');

        await page.evaluate(() => {
            window.muya!.domNode.parentElement!.style.display = 'none';
        });
        await expect(wrapper).toHaveCSS('opacity', '0');
    });

    test('positions in viewport coordinates and follows small scrolls on a scrolled document host', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1110, height: 758 });
        await page.evaluate(() => {
            const lines = Array.from({ length: 90 }, (_, i) => `Selectable paragraph ${i} body text`);
            window.muya!.setContent(lines.join('\n\n'));
            window.muya!.flush();
        });

        const targetPara = page.locator(editor.paragraph).nth(55);
        await targetPara.evaluate(el => el.scrollIntoView({ block: 'center' }));
        const scrollY = await page.evaluate(() => window.scrollY);
        expect(scrollY).toBeGreaterThan(500);

        await targetPara.click({ clickCount: 3, position: { x: 26, y: 14 } });

        const wrapper = page.locator('.mu-format-picker-container');
        await expect(wrapper).toHaveCSS('opacity', '1');

        const readViewportLayout = () =>
            page.evaluate(() => {
                const floatBox = document.querySelector<HTMLElement>('.mu-format-picker-container')!;
                const box = floatBox.getBoundingClientRect();
                const sel = document.getSelection();
                const selRect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
                return {
                    viewportHeight: window.innerHeight,
                    top: box.top,
                    bottom: box.bottom,
                    selTop: selRect?.top ?? null,
                };
            });

        const before = await readViewportLayout();
        expect(before.selTop).not.toBeNull();
        expect(before.top).toBeGreaterThanOrEqual(0);
        expect(before.bottom).toBeLessThanOrEqual(before.viewportHeight);
        expect(Math.abs((before.selTop! - before.bottom) - 5)).toBeLessThanOrEqual(3);

        await page.evaluate(() => window.scrollBy(0, 24));
        await expect.poll(async () => {
            const after = await readViewportLayout();
            return after.selTop !== null
                && after.top >= 0
                && after.bottom <= after.viewportHeight
                && Math.abs((after.selTop - after.bottom) - 5) <= 3;
        }).toBe(true);
        await expect(wrapper).toHaveCSS('opacity', '1');
    });
});
