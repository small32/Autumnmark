// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Muya } from '../../muya';
import HtmlToMarkdown from '../../state/htmlToMarkdown';
import { MarkdownToHtml } from '../../state/markdownToHtml';
import { watchWrappedParagraphs } from '../../utils/pictureFlow';
import { imageLayoutAt } from '../imageLayoutTarget';
import { getAttributes } from '../parser/htmlAttributes';

const embedded = 'data:image/png;base64,iVBORw0KGgo=';
let muya: Muya;

beforeEach(() => {
    window.MUYA_VERSION = 'test';
    const host = document.createElement('div');
    document.body.appendChild(host);
    muya = new Muya(host, { editEmbeddedImage() {} });
    muya.init();
});

afterEach(() => {
    if (muya.domNode.isConnected)
        muya.destroy();
    delete (window as Partial<Window>).MUYA_VERSION;
});

function picture(index = 0) {
    const element = muya.domNode.querySelectorAll<HTMLElement>('.mu-inline-image, .mu-embedded-picture')[index];
    expect(element).toBeTruthy();
    return imageLayoutAt(muya, element)!;
}

function setLayout(value: string, index = 0) {
    const item = picture(index).menu.choices.find(item => item.value === value)!;
    expect(item.enabled).toBe(true);
    item.apply();
}

describe('picture layout in Markdown', () => {
    it.each([embedded, 'leaf.png'])('keeps the source, dimensions and text through layout transitions for %s', (src) => {
        const tag = `<img src="${src}" width="147" height="92" alt="leaf" title="green" />`;
        muya.setContent(`${tag}\n\n${tag}Words\n`);
        setLayout('center', 1);
        expect(muya.getMarkdown()).toContain(`${tag}\n\n`);
        expect(picture(1).element.classList.contains('center')).toBe(true);
        setLayout('wrap-left', 1);
        expect(muya.getMarkdown()).not.toContain('data-align');
        expect(picture(1).element.classList.contains('mu-wrap-image')).toBe(true);
        const saved = muya.getMarkdown();
        expect(saved).toContain('/>Words');
        muya.setContent(saved);
        expect(picture(1).layout).toBe('wrap-left');
        expect(picture(1).element.classList.contains('mu-wrap-image')).toBe(true);
        setLayout('inline', 1);
        const md = muya.getMarkdown();
        expect(md).not.toMatch(/data-am-|data-align/);
        for (const attribute of [`src="${src}"`, 'width="147"', 'height="92"', 'title="green"', 'alt="leaf"'])
            expect(md.split(attribute)).toHaveLength(3);
    });

    it.each([embedded, 'leaf.png'])('ignores only an empty painted caret before %s', (src) => {
        muya.setContent(`![leaf](${src})`);
        const caret = document.createElement('span');
        caret.className = 'mu-inline-image-caret';
        caret.dataset.muImageCaret = 'start';
        picture().element.before(caret);
        const wrap = () => picture().menu.choices.filter(item => item.value.startsWith('wrap-'));
        expect(wrap().map(item => item.enabled)).toEqual([true, true]);
        caret.textContent = 'x';
        expect(wrap().map(item => item.enabled)).toEqual([false, false]);
        caret.textContent = '';
        setLayout('wrap-right');
        expect(picture().element.classList.contains('mu-wrap-image')).toBe(true);
    });

    it('guards stale commands and only enables wrapping at the start of prose', () => {
        muya.setContent('first ![x](leaf.png)');
        const menu = picture().menu;
        expect(menu.choices.find(item => item.value === 'wrap-right')?.enabled).toBe(false);
        muya.setContent('second ![x](leaf.png)');
        menu.choices.find(item => item.value === 'right')!.apply();
        expect(muya.getMarkdown()).toBe('second ![x](leaf.png)\n');
    });

    it('round trips a positioned image followed by a soft break as editable Markdown', () => {
        const input = '<img src="leaf.png" data-am-layout="wrap-right" />\n**green**\n';
        muya.setContent(input);
        expect(picture().layout).toBe('wrap-right');
        expect(muya.getMarkdown()).toBe(input);
        expect(muya.domNode.querySelector('.mu-paragraph-content')?.textContent).toContain('green');
    });

    it('keeps Markdown after switching a leading image back to inline', async () => {
        muya.setContent('![x](x.png)\n**green**');
        setLayout('center');
        muya.setContent(muya.getMarkdown());
        setLayout('inline');
        const saved = muya.getMarkdown();
        muya.setContent(saved);
        expect(picture().layout).toBe('inline');
        const { html } = await new MarkdownToHtml(saved).renderHtmlWithHeadings();
        expect(html).toContain('<strong>green</strong>');
    });

    it.each(['---', '==='])('preserves a Setext heading with underline %s through layout changes', async (underline) => {
        muya.setContent(`![x](x.png)\n${underline}`);
        for (const layout of ['center', 'inline']) {
            setLayout(layout);
            const saved = muya.getMarkdown();
            muya.setContent(saved);
            expect(muya.domNode.querySelector('.mu-setext-heading')).toBeTruthy();
            expect(picture().layout).toBe(layout);
            const { html } = await new MarkdownToHtml(saved).renderHtmlWithHeadings();
            expect(html).toContain(underline === '---' ? '</h2>' : '</h1>');
            expect(html).not.toContain('<hr');
        }
    });

    it.each(['', ' alt="example data-align=center"'])('leaves ordinary HTML image blocks unchanged: %s', async (attrs) => {
        const { html } = await new MarkdownToHtml(`<img src="x.png"${attrs} />\n**green**`).renderHtmlWithHeadings();
        expect(html).toContain('**green**');
    });

    it('retains layout on HTML paste but skips unrelated styling and handlers', () => {
        const html = '<p><img src="b.png" data-am-layout="wrap-left" width="70" style="color:red" onerror="bad()" />Body</p>';
        const markdown = new HtmlToMarkdown().generate(html);
        expect(markdown).toContain('data-am-layout="wrap-left"');
        expect(markdown).toContain('width="70"');
        expect(markdown).not.toMatch(/style=|onerror/);
    });

    it('exempts just the wrapped prose from deferred layout and releases it on removal', async () => {
        muya.setContent('Before\n\n<img src="leaf.png" data-am-layout="wrap-left" />\n\nNext\n\n## Clear\n\nAfter');
        const root = muya.domNode.querySelector<HTMLElement>('.mu-container')!;
        const observer = watchWrappedParagraphs(root);
        try {
            expect(root.querySelectorAll('.mu-wrap-flow')).toHaveLength(2);
            expect(root.querySelectorAll('.mu-wrap-flow')[1].textContent).toContain('Next');
            setLayout('center');
            await vi.waitFor(() => expect(root.querySelectorAll('.mu-wrap-flow')).toHaveLength(0));
        }
        finally {
            observer.disconnect();
        }
    });

    it('releases the wrap observer when the active document is destroyed', () => {
        muya.setContent(Array.from({ length: 110 }, (_, index) => `Block ${index}`).join('\n\n'));
        const page = muya.editor.scrollPage!;
        muya.options.deferOffscreenBlockLayout = true;
        const support = vi.spyOn(CSS, 'supports').mockReturnValue(true);
        const watch = vi.spyOn(MutationObserver.prototype, 'observe');
        try {
            page.prepareOffscreenLayout({ measureBlocks: false });
            const observer = watch.mock.contexts.find((_, i) => watch.mock.calls[i][0] === page.domNode && watch.mock.calls[i][1]?.subtree);
            expect(observer).toBeDefined();
            const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
            muya.destroy();
            expect(disconnect.mock.contexts).toContain(observer);
            disconnect.mockRestore();
        }
        finally {
            support.mockRestore();
            watch.mockRestore();
        }
    });

    it('does not activate wrapping mid-paragraph, in a heading or inside a link', async () => {
        const tag = '<img src="leaf.png" data-am-layout="wrap-right" />';
        const input = [`Prefix ${tag}`, `# Header ${tag}`, `[${tag}](https://example.com)`, `Prefix <img src="${embedded}" data-am-layout="wrap-left" />`].join('\n\n');
        muya.setContent(input);
        expect(muya.domNode.querySelector('.mu-wrap-image')).toBeNull();
        for (const index of [0, 1, 2, 3]) {
            const options = picture(index).menu.choices;
            expect(options.find(option => option.checked)?.value).toBe('inline');
            expect(options.find(option => option.value === 'wrap-right')?.enabled).toBe(false);
        }
        const { html } = await new MarkdownToHtml(input).renderHtmlWithHeadings();
        expect(html).not.toContain('mu-wrap-image');
    });

    it('drops invalid dimensions and treats unknown alignment like a standard pasted image', () => {
        const convert = (html: string) => new HtmlToMarkdown().generate(html);
        expect(convert('<img src="a.png" data-align="bad" alt="leaf" />')).toBe('![leaf](a.png)');
        const clean = convert('<img src="b.png" width="100%" height="100%" data-align="right" />');
        expect(clean).toContain('width="100%"');
        expect(clean).not.toContain('height=');
        expect(convert('<img src="b.png" width="-12" data-align="left" />')).not.toContain('width=');
    });

    it('accepts only valid image layout values on img tags', () => {
        expect(getAttributes('<img src="a" data-align="a.b" data-am-layout="X" />')).toEqual({ src: 'a', title: '', alt: '' });
        expect(getAttributes('<img src="a" data-align="left" data-am-layout="wrap-right" />'))
            .toEqual({ 'src': 'a', 'title': '', 'alt': '', 'data-am-layout': 'wrap-right' });
        expect(getAttributes('<span data-am-layout="wrap-left" />')).toEqual({});
    });

    it('prepares the same image flow for styled HTML and PDF', async () => {
        const input = '<img src="leaf.png" width="140" data-am-layout="wrap-left" />\n\nParagraph\n\n<img src="b.png" data-align="center" />**text**';
        const { html } = await new MarkdownToHtml(input).renderHtmlWithHeadings();
        const root = document.createElement('div');
        root.innerHTML = html;
        expect(root.querySelector('p img.mu-wrap-image')?.getAttribute('width')).toBe('140');
        expect(root.querySelector('p img[data-align="center"]')?.getAttribute('src')).toBe('b.png');
        expect(root.querySelector('p strong')?.textContent).toBe('text');
    });
});
