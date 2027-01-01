import type { MarkedExtension } from 'marked';

// A tag on its own line otherwise starts an HTML block, swallowing subsequent Markdown until a blank line.
export default function imageLayoutExtension(): MarkedExtension {
    return {
        extensions: [{
            name: 'positionedImage',
            level: 'block',
            tokenizer(src) {
                if (!/^ {0,3}<img\b/i.test(src))
                    return;
                const end = src.indexOf('\n');
                const line = end < 0 ? src : src.slice(0, end);
                if (!/^ {0,3}<img\s(?:[^<>"']|"[^"]*"|'[^']*')+>\s*$/i.test(line))
                    return;
                const attributes = line.replace(/"[^"]*"|'[^']*'/g, '');
                if (!/\sdata-(?:align|am-layout)\s*=/i.test(attributes))
                    return;
                const tokenizer = this.lexer.options.tokenizer;
                // Marked excludes standalone tags from Setext headings; probe with a non-HTML prefix only.
                const heading = tokenizer?.rules.block.lheading.exec(`!${src}`);
                if (heading) {
                    const text = heading[1].slice(1).trim();
                    return {
                        type: 'heading',
                        raw: heading[0].slice(1).replace(/\n+$/, ''),
                        depth: heading[2][0] === '=' ? 1 : 2,
                        text,
                        tokens: this.lexer.inline(text),
                    };
                }
                return tokenizer?.paragraph(src);
            },
        }],
    };
}
