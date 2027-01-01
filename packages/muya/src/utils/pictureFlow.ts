// Embedded images can be nested in a plain-text span with text on either side.
export function startsParagraph(content: HTMLElement, picture: HTMLElement) {
    for (let node: HTMLElement | null = picture; node && node !== content; node = node.parentElement) {
        for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
            if (sibling instanceof HTMLElement && sibling.matches('.mu-inline-image-caret:empty'))
                continue;
            if (sibling.nodeType === Node.ELEMENT_NODE || sibling.textContent?.trim())
                return false;
        }
    }
    return !picture.closest('a, span.mu-link');
}

function prepareWrap(picture: HTMLElement) {
    const width = picture.dataset.imageWidth ?? picture.getAttribute('width');
    if (width === '100%' || picture.closest('td, th')) {
        picture.classList.add('mu-wrap-block');
        return;
    }
    if (width && /^\d+$/.test(width)) {
        picture.classList.add('mu-wrap-sized');
        picture.style.setProperty('--mu-wrap-width', `${width}px`);
    }
    picture.classList.add('mu-wrap-image');
}

export function applyPictureFlow(content: HTMLElement) {
    const picture = content.querySelector<HTMLElement>('[data-am-layout^="wrap-"]');
    if (picture && startsParagraph(content, picture))
        prepareWrap(picture);
}

export function prepareExportPictures(root: HTMLElement) {
    for (const paragraph of root.querySelectorAll<HTMLElement>('p:has(img[data-am-layout])'))
        applyPictureFlow(paragraph);
    for (const picture of root.querySelectorAll<HTMLElement>('li > img[data-am-layout^="wrap-"]')) {
        const item = picture.parentElement!;
        if (startsParagraph(item, picture))
            prepareWrap(picture);
    }
}

// Layout containment on any intervening paragraph stops the preceding float.
export function watchWrappedParagraphs(root: HTMLElement) {
    const refresh = () => {
        for (const previous of root.querySelectorAll(':scope > .mu-wrap-flow'))
            previous.classList.remove('mu-wrap-flow');
        for (const image of root.querySelectorAll('.mu-wrap-image')) {
            let paragraph = image.closest('.mu-paragraph');
            if (!paragraph || paragraph.parentElement !== root)
                continue;
            do {
                paragraph.classList.add('mu-wrap-flow');
                paragraph = paragraph.nextElementSibling;
            } while (paragraph?.matches('.mu-paragraph') && !paragraph.querySelector('[data-align], [data-am-layout]'));
        }
    };
    refresh();
    const observer = new MutationObserver((records) => {
        for (const record of records) {
            if (record.target === root || [...record.addedNodes, ...record.removedNodes].some(node =>
                node instanceof Element && (node.matches('[data-align], [data-am-layout]') || node.querySelector('[data-align], [data-am-layout]')))) {
                refresh();
                return;
            }
        }
    });
    observer.observe(root, { childList: true, subtree: true });
    return observer;
}
