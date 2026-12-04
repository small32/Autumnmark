import type { UponSanitizeAttributeHook, UponSanitizeElementHook } from 'dompurify';
import { EXPORT_DOMPURIFY_CONFIG } from '../config';
import { addHook, removeHook } from './dompurify';
import { resolveExportImageSrc } from './fileUrl';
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
        if (node.nodeName === 'IMG' && data.attrName === 'src')
            data.attrValue = resolveExportImageSrc(data.attrValue, localDirectory);
    };
    // The purifier is shared, so these hooks are attached for this call only.
    addHook('uponSanitizeAttribute', resolveImageSrc);
    addHook('uponSanitizeElement', preserveMathSource);
    try {
        const config = preserveFootnoteIdentifiers
            ? { ...EXPORT_DOMPURIFY_CONFIG, ADD_ATTR: [...EXPORT_DOMPURIFY_CONFIG.ADD_ATTR, 'data-identifier'] }
            : EXPORT_DOMPURIFY_CONFIG;
        return sanitize(html, config, false) as string;
    }
    finally {
        removeHook('uponSanitizeElement', preserveMathSource);
        removeHook('uponSanitizeAttribute', resolveImageSrc);
    }
}
