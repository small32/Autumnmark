import type { UponSanitizeAttributeHook, UponSanitizeElementHook } from 'dompurify';
import { EXPORT_DOMPURIFY_CONFIG } from '../config';
import { addHook, removeHook } from './dompurify';
import { resolveExportImageSrc } from './fileUrl';
import { imageLayout, layoutAttributes } from './imageLayout';
import { sanitize } from './index';

// MathML is removed on export; retain its TeX annotation for accessible and plain-text labels.
const preserveMathSource: UponSanitizeElementHook = (node) => {
    if (!(node instanceof Element) || !node.classList.contains('katex'))
        return;

    const source = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (source != null)
        node.setAttribute('aria-label', source);
};

// Sanitize export HTML after resolving local image sources to absolute file URLs.
export function sanitizeExportHtml(html: string, localDirectory?: string, preserveFootnoteIdentifiers = false): string {
    // Resolve Windows drive paths before DOMPurify would reject the drive as a scheme.
    const resolveImageSrc: UponSanitizeAttributeHook = (node, data) => {
        if (data.attrName === 'data-am-layout' || data.attrName === 'data-am-opacity' || (node.nodeName === 'IMG' && data.attrName === 'data-align')) {
            if (node.nodeName !== 'IMG') {
                data.keepAttr = false;
                return;
            }
            const attrs = { 'data-align': node.getAttribute('data-align'), 'data-am-layout': node.getAttribute('data-am-layout') };
            const value = layoutAttributes(imageLayout(attrs), data.attrValue)[data.attrName];
            if (value)
                data.attrValue = value;
            else
                data.keepAttr = false;
        }
        if (node.nodeName === 'IMG' && data.attrName === 'src')
            data.attrValue = resolveExportImageSrc(data.attrValue, localDirectory);
    };
    // `file:` is allowed so exported images keep working, but a clickable
    // `file:` link can launch a local executable from the exported page.
    const rejectFileLinks: UponSanitizeAttributeHook = (_node, data) => {
        if (data.attrName === 'href' && /^\s*file:/i.test(data.attrValue))
            data.keepAttr = false;
    };
    // The purifier is shared, so these hooks are attached for this call only.
    addHook('uponSanitizeAttribute', resolveImageSrc);
    addHook('uponSanitizeAttribute', rejectFileLinks);
    addHook('uponSanitizeElement', preserveMathSource);
    try {
        const config = preserveFootnoteIdentifiers
            ? { ...EXPORT_DOMPURIFY_CONFIG, ADD_ATTR: [...EXPORT_DOMPURIFY_CONFIG.ADD_ATTR, 'data-identifier'] }
            : EXPORT_DOMPURIFY_CONFIG;
        return sanitize(html, config, false) as string;
    }
    finally {
        removeHook('uponSanitizeElement', preserveMathSource);
        removeHook('uponSanitizeAttribute', rejectFileLinks);
        removeHook('uponSanitizeAttribute', resolveImageSrc);
    }
}
