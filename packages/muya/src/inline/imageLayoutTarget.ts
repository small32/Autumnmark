import type Format from '../block/base/format';
import type { Muya } from '../muya';
import type { TImageLayout } from '../utils/imageLayout';
import { findContentDOM, getOffsetOfParagraph } from '../selection/dom';
import { getBlock } from '../utils/dom';
import { embeddedImageSource, embeddedPictureAttributes } from '../utils/embeddedImage';
import { getImageInfo, imageToHtml, replaceImageMarkup } from '../utils/image';
import { imageLayout, imageLayouts, setLayoutAttributes } from '../utils/imageLayout';
import { startsParagraph } from '../utils/pictureFlow';
import { linkedImageSource } from './linkedImage';

interface IImageLayoutChoice {
    value: TImageLayout;
    label: string;
    checked: boolean;
    enabled: boolean;
    apply: () => void;
}

export interface IImageLayoutMenu {
    label: string;
    opacityLabel: string;
    choices: IImageLayoutChoice[];
    opacities: IImageLayoutChoice[];
}

function pictureOccurrence(muya: Muya, target: Element) {
    const wrapper = target.closest<HTMLElement>('.mu-inline-image, .mu-embedded-picture');
    const marker = target.matches('img') ? target.previousElementSibling : null;
    const element = wrapper ?? (marker instanceof HTMLElement && marker.matches('.mu-image-marked-text') ? marker : null);
    if (!element || element.matches('.mu-inline-drawing, .mu-linked-drawing, .mu-image-uploading'))
        return;
    const raw = embeddedImageSource.get(element) ?? element.dataset.raw ?? element.textContent ?? '';
    const embedded = embeddedPictureAttributes.get(element);
    if (embedded)
        return { element, raw, attrs: embedded };
    const source = linkedImageSource(raw, muya.editor.inlineEngine.labels);
    if (source?.src)
        return { element, raw, attrs: { ...source.attrs, src: source.src } };
}

/** A native menu can outlive a tab switch, a re-render or a change to a shared reference. */
export function imageLayoutAt(muya: Muya, target: Element) {
    if (muya.isReadOnly || !muya.domNode.contains(target))
        return;
    const picture = pictureOccurrence(muya, target);
    if (!picture)
        return;
    const { element, raw, attrs } = picture;
    const content = findContentDOM(element);
    const block = getBlock(content);
    if (!content || !block?.isContent() || !muya.isBlockInDocument(block))
        return;
    const start = getOffsetOfParagraph(element, content);
    const revision = muya.editor.jsonState.revision;
    const current = () => revision === muya.editor.jsonState.revision && !muya.isReadOnly && muya.domNode.contains(element) && muya.isBlockInDocument(block)
        && block.text.startsWith(raw, start) && getOffsetOfParagraph(element, content) === start;
    const paragraph = block.blockName === 'paragraph.content';
    const layout = imageLayout(attrs);
    const canWrap = paragraph && startsParagraph(content, element);
    const enabled = (value: TImageLayout) => !value.startsWith('wrap-') || canWrap;
    const active: TImageLayout = layout === 'background' ? 'inline' : enabled(layout) ? layout : 'inline';
    const apply = (value: TImageLayout) => {
        if (!enabled(value) || !current() || layout === value)
            return;
        const next = { ...attrs };
        setLayoutAttributes(next, value);
        if (value === 'inline' && /^ {0,3}$/.test(block.text.slice(0, start))
            && (block.blockName === 'setextheading.content' || /^[ \t]*\n/.test(block.text.slice(start + raw.length)))) {
            next['data-am-layout'] = 'inline';
        }
        replaceImageMarkup(block, start, raw, imageToHtml(next));
    };
    const choices = (Object.keys(imageLayouts) as TImageLayout[]).map(value => ({
        value,
        label: muya.i18n.t(imageLayouts[value]),
        checked: active === value,
        enabled: enabled(value),
        apply: () => apply(value),
    }));
    const menu: IImageLayoutMenu = {
        label: muya.i18n.t('Image layout'),
        opacityLabel: '',
        choices,
        opacities: [],
    };
    const reference = element.querySelector('img') ?? target;
    const edit = () => {
        if (!current())
            return;
        if (element.matches('.mu-embedded-picture')) {
            element.click();
            return;
        }
        const rect = reference.getBoundingClientRect();
        rect.height = 0;
        muya.eventCenter.emit('muya-image-selector', {
            block: block as Format,
            reference: { getBoundingClientRect: () => rect },
            imageInfo: getImageInfo(element),
        });
    };
    return {
        element,
        reference,
        menu,
        layout: active,
        edit: element.matches('.mu-image-marked-text') ? undefined : edit,
        remove() {
            if (current())
                replaceImageMarkup(block, start, raw, '');
        },
    };
}
