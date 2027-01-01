import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/muya';
import { getMarkdown } from '../helpers/api';
import { editor } from '../helpers/selectors';

test.skip(({ browserName }) => browserName !== 'chromium', 'Requires CDP composition input');

test.beforeEach(async ({ page }) => {
    await page.evaluate(() => window.muya!.setContent(''));
    await page.locator(editor.paragraph).click();
});

async function startPinyin(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    const starts = await page.evaluateHandle(() => {
        const events: string[] = [];
        document.addEventListener('compositionstart', event => events.push(event.data), true);
        return events;
    });
    for (const text of ['n', 'ni']) {
        await cdp.send('Input.imeSetComposition', {
            text,
            selectionStart: text.length,
            selectionEnd: text.length,
        });
    }
    expect(await starts.evaluate(events => events.length)).toBe(1);
    return cdp;
}

for (const cancel of [false, true]) {
    test(`${cancel ? 'cancel' : 'commit'} pinyin in the language field reached from four spaces`, async ({ page }) => {
        for (let i = 0; i < 4; i++)
            await page.keyboard.press('Space');
        await page.keyboard.press('ArrowLeft');
        const language = page.locator(editor.languageInput);
        await expect(language).toBeVisible();
        const cdp = await startPinyin(page);
        expect(await language.textContent()).toBe('ni');
        expect(await getMarkdown(page)).toBe('    \n');
        if (cancel) {
            await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
            await expect(language).toBeEmpty();
            expect(await language.evaluate(el => el.matches(':empty'))).toBe(true);
            expect(await getMarkdown(page)).toBe('    \n');
        }
        else {
            await cdp.send('Input.insertText', { text: '你' });
            await expect(language).toHaveText('你');
            expect(await getMarkdown(page)).toBe('```你\n\n```\n');
        }
    });
}

for (const { name, keys, expected, input } of [
    { name: 'after the space', keys: [], expected: '第一行\n 你', input: '你' },
    { name: 'before the space', keys: ['ArrowLeft'], expected: '第一行\n你 ', input: '你' },
    { name: 'after leaving and returning', keys: ['Control+Home', 'Control+End', 'ArrowLeft'], expected: '第一行\n你 ', input: '你' },
    { name: 'with plain input', keys: ['ArrowLeft'], expected: '第一行\nx ', input: 'x' },
]) {
    test(`keeps the soft break and second line ${name}`, async ({ page }) => {
        const paragraph = page.locator(editor.paragraph);
        const height = () => paragraph.evaluate(el => el.getBoundingClientRect().height);
        await page.keyboard.insertText('第一行');
        await page.keyboard.press('Shift+Enter');
        const twoLines = await height();
        await page.keyboard.press('Space');
        expect(await paragraph.textContent()).toBe('第一行\n ');
        expect(await getMarkdown(page)).toBe('第一行\n \n');
        expect(await height()).toBeCloseTo(twoLines, 0);
        for (const key of keys) {
            await page.keyboard.press(key);
            expect(await height()).toBeCloseTo(twoLines, 0);
        }
        expect(await page.evaluate(() => window.muya!.getSelectionState())).toMatchObject({
            anchor: { offset: keys.length ? 4 : 5 },
        });
        if (input === '你') {
            const cdp = await startPinyin(page);
            await cdp.send('Input.insertText', { text: input });
        }
        else {
            await page.keyboard.press(input);
        }
        expect(await paragraph.textContent()).toBe(expected);
        expect(await getMarkdown(page)).toBe(`${expected}\n`);
        expect(await height()).toBeCloseTo(twoLines, 0);
    });
}
