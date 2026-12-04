import { expect, test } from '../fixtures/muya';
import { getMarkdown } from '../helpers/api';
import { focusEditor, loadMarkdown, slowType } from '../helpers/keyboard';

test('creates a multiline input from the slash menu and saves its text in the fence', async ({ page }) => {
    await loadMarkdown(page, '');
    await focusEditor(page);
    await slowType(page, '/input');
    await page.locator('[data-label="input-box"]').click();

    const box = page.getByRole('textbox', { name: 'Input box' });
    expect(await box.evaluate(el => el.contains(document.getSelection()?.anchorNode ?? null))).toBe(true);
    await expect.poll(() => getMarkdown(page)).toBe('```input\n```\n');
    await page.keyboard.insertText('First line (');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('第二行');
    await page.keyboard.press('Enter');
    const markdown = '```input\nFirst line (\n第二行\n\n```\n';
    await expect.poll(() => getMarkdown(page)).toBe(markdown);

    await loadMarkdown(page, markdown);
    expect(await box.textContent()).toBe('First line (\n第二行\n');
    expect(await getMarkdown(page)).toBe(markdown);
    await page.evaluate(() => window.muya!.setReadOnly(true));
    await expect(box).toHaveAttribute('aria-readonly', 'true');
});

test('displays a prose text field alongside a themed code block', async ({ page }) => {
    await loadMarkdown(page, 'Your answer\n\n```input\n```\n\n```text\nExample code\n```\n');
    await page.addStyleTag({ content: `
        :root { --editor-bg-color: rgb(40, 40, 40); --theme-color: rgb(64, 158, 255); }
        pre { background: rgb(66, 67, 68) !important; border: 0 !important; }
    ` });

    const box = page.getByRole('textbox', { name: 'Input box' });
    await expect(box).toHaveCSS('background-color', 'rgb(40, 40, 40)');
    await expect(box).toHaveCSS('border-top-style', 'solid');
    await expect(page.locator('pre.mu-code-block')).toHaveCSS('background-color', 'rgb(66, 67, 68)');
    const proseFont = await page.locator('.mu-paragraph-content').first().evaluate(el => getComputedStyle(el).fontFamily);
    await expect(box).toHaveCSS('font-family', proseFont);
    expect(await box.evaluate(el => getComputedStyle(el, '::after').content)).toBe('"Type here…"');

    await box.click();
    await expect(box).toHaveCSS('border-top-color', 'rgb(64, 158, 255)');
    await page.keyboard.insertText('A written answer.');
    expect(await box.evaluate(el => getComputedStyle(el, '::after').content)).toBe('none');
    await expect.poll(() => getMarkdown(page)).toContain('```input\nA written answer.\n```');
});

test('inserts a fill-in from a sentence and preserves both sides of the command', async ({ page }) => {
    await loadMarkdown(page, '中国的首都是。\n');
    await focusEditor(page);
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await slowType(page, '/blank');
    await page.keyboard.press('Enter');

    const field = page.getByRole('textbox', { name: 'Fill in the blank' });
    await expect(field).toBeFocused();
    await page.keyboard.insertText('上海');
    await expect.poll(() => getMarkdown(page)).toBe('中国的首都是<u data-blank>上海</u>。\n');
    await field.press('Enter');
    await expect(field).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fill in the blank' })).toHaveText('上海');
});

test('edits and clears a blank without replacing its reference answer or adjacent blanks', async ({ page }) => {
    const source = 'A <u data-blank="参考答案">＿＿＿＿</u> and <u data-blank>第二空</u>.\n';
    await loadMarkdown(page, source);
    const blanks = page.getByRole('button', { name: 'Fill in the blank' });
    await expect(blanks).toHaveCount(2);
    await blanks.first().click();
    const field = page.getByRole('textbox', { name: 'Fill in the blank' });
    await field.fill('A | <B> *C*');
    const saved = source.replace('＿＿＿＿', 'A &#124; &#60;B&#62; &#42;C&#42;');
    await expect.poll(() => getMarkdown(page)).toBe(saved);
    await field.press('Enter');
    const entities = await blanks.first().locator('.mu-html-escape').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-character')));
    expect(entities).toEqual(['|', '<', '>', '*', '*']);
    await expect(blanks.last()).toHaveText('第二空');

    await loadMarkdown(page, saved);
    await blanks.first().click();
    await expect(field).toHaveValue('A | <B> *C*');
    await field.clear();
    await field.press('Enter');
    await expect.poll(() => getMarkdown(page)).toBe(source);

    await blanks.first().click();
    await expect(field).toBeFocused();
    await page.evaluate(() => window.muya!.setReadOnly(true));
    await expect(field).toHaveCount(0);
    await expect(blanks).toHaveCount(0);
    await expect(page.locator('u').first()).toHaveText('＿＿＿＿');
});

test('finds the input box slash command by its Chinese name', async ({ page }) => {
    await page.locator('#language-select').selectOption('zh-CN');
    await loadMarkdown(page, '');
    await page.locator('.mu-paragraph-content').first().click();
    await page.keyboard.insertText('/输入框');
    await page.locator('[data-label="input-box"]').click();
    await expect(page.getByRole('textbox', { name: '输入框' })).toBeVisible();
    await expect.poll(() => getMarkdown(page)).toBe('```input\n```\n');
});

test('finds the fill-in slash command by its Chinese name', async ({ page }) => {
    await page.locator('#language-select').selectOption('zh-CN');
    await loadMarkdown(page, '');
    await page.locator('.mu-paragraph-content').first().click();
    await page.keyboard.insertText('/填空');
    await page.locator('[data-label="inline-blank"]').click();
    await expect(page.getByRole('textbox', { name: '填空' })).toBeFocused();
    await expect.poll(() => getMarkdown(page)).toBe('<u data-blank>＿＿＿＿</u>\n');
});
