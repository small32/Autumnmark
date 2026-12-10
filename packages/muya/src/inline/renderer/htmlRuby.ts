import type { HTMLTagToken } from '../model/types';
import type Renderer from './index';
import type { ISyntaxRenderOptions } from './types';
import { CLASS_NAMES, PREVIEW_DOMPURIFY_CONFIG } from '../../config';
import { sanitize } from '../../utils';
import { htmlToVNode } from '../../utils/snabbdom';

export default function htmlRuby(
    this: Renderer,
    {
        h,
        cursor,
        block,
        token,
        outerClass,
    }: ISyntaxRenderOptions & { token: HTMLTagToken },
) {
    const className = this.getClassName(outerClass, block, token, cursor);
    const { children } = token;
    const { start, end } = token.range;
    const content = this.highlight(h, block, start, end, token);
    // Raw HTML rebuilt through innerHTML bypasses the attribute filter applied
    // by buildRawHtmlTag, so sanitize it before it reaches the live DOM.
    const vNode = htmlToVNode(sanitize(token.raw, PREVIEW_DOMPURIFY_CONFIG, false) as string);
    const previewSelector = `span.${CLASS_NAMES.MU_RUBY_RENDER}`;

    return children?.length
        ? [
                h(`span.${className}.${CLASS_NAMES.MU_RUBY}`, [
                    h(
                        `span.${CLASS_NAMES.MU_INLINE_RULE}.${CLASS_NAMES.MU_RUBY_TEXT}`,
                        content,
                    ),
                    h(
                        previewSelector,
                        {
                            attrs: {
                                contenteditable: 'false',
                                spellcheck: 'false',
                            },
                            dataset: {
                                start: String(start + token.openTag.length),
                                end: String(end - (token.closeTag?.length ?? 0)),
                            },
                        },
                        vNode,
                    ),
                ]),
                // if children is empty string, no need to render ruby characters...
            ]
        : [
                h(`span.${className}.${CLASS_NAMES.MU_RUBY}`, [
                    h(
                        `span.${CLASS_NAMES.MU_INLINE_RULE}.${CLASS_NAMES.MU_RUBY_TEXT}`,
                        content,
                    ),
                ]),
            ];
}
