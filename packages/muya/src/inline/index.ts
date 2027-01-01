import type Format from '../block/base/format';
import type { Muya } from '../muya';
import type { IRenderCursor } from '../selection/types';
import type { IParagraphState, TState } from '../state/types';
import type { IHighlight, Labels, Token } from './model/types';
import { prepareReadingLinks } from '../editor/readOnly';
import { isImageToken } from '../utils/image';
import logger from '../utils/logger';
import { applyPictureFlow } from '../utils/pictureFlow';
import { InlineBlankEditor } from './blankEditor';
import { projectEmbeddedImages } from './embeddedImages';
import { tokenizer } from './lexer';
import { profileForBlock } from './parser/profiles';
import { getReferenceDefinition, ReferenceDefinitionIndex } from './referenceDefinitions';
import Renderer from './renderer';
import { ImageMounts } from './resources/imageMounts';
import { ImageResources } from './resources/images';

const debug = logger('inlineEngine:');

function isStandaloneImage(tokens: Token[], isImageMarker?: (raw: string) => boolean): boolean {
    const visible = tokens.length === 1 ? tokens : tokens.filter(token => token.raw.trim());
    if (visible.length !== 1)
        return false;
    const [token] = visible;
    if (token.type === 'link' || token.type === 'reference_link' || (token.type === 'html_tag' && token.tag === 'a'))
        return isStandaloneImage(token.children ?? [], isImageMarker);
    return isImageToken(token) || token.type === 'reference_image' || isImageMarker?.(token.raw.trim()) === true;
}

class InlineEngine {
    private _labels: Labels = new Map();
    private _viewportReferences: { before: Labels; after: Labels } | undefined;
    private _mountedLabels: Labels | undefined;
    private _referenceContextRevision = 0;
    private _renderedLabels = this._labels;

    get labels(): Labels {
        return this._labels;
    }

    get referenceContextRevision(): number {
        return this._referenceContextRevision;
    }

    setViewportReferenceDefinitions(before: readonly TState[], after: readonly TState[]): void {
        const prefix = new ReferenceDefinitionIndex().collect(before);
        const suffix = new ReferenceDefinitionIndex().collect(after);
        const same = (current: Labels | undefined, next: Labels) =>
            (current?.size ?? 0) === next.size && [...next].every(([label, info]) => {
                const previous = current?.get(label);
                return previous?.href === info.href && previous?.title === info.title;
            });
        if (same(this._viewportReferences?.before, prefix) && same(this._viewportReferences?.after, suffix))
            return;
        this._viewportReferences = prefix.size || suffix.size ? { before: prefix, after: suffix } : undefined;
        this._mountedLabels = undefined;
        this._referenceContextRevision++;
    }

    public renderer: Renderer;
    readonly blankEditor: InlineBlankEditor;
    private _references = new ReferenceDefinitionIndex();

    constructor(public muya: Muya) {
        this.blankEditor = new InlineBlankEditor(muya);
        this.renderer = new Renderer(() => {
            const selected = muya.editor.selection?.image;
            const context = muya.editor.documentContext;
            return {
                root: muya.domNode,
                readOnly: muya.isReadOnly,
                softNewlineAsSpace: muya.options.softNewlineAsSpace,
                references: this.labels,
                documentDirname: context ? context.dirname ?? '' : undefined,
                documentPathname: context?.pathname,
                resolvePreviewImage: muya.options.resolvePreviewImage,
                selectedImage: selected ? { block: selected.block, range: { ...selected.imageInfo.token.range } } : null,
                translate: text => muya.i18n.t(text),
            };
        }, new ImageMounts(muya.domNode), new ImageResources());
    }

    private _tokenizer(block: Pick<Format, 'text' | 'blockName'>, highlights: IHighlight[]) {
        const { options } = this.muya;
        const { text } = block;
        const { labels } = this;

        return tokenizer(text, { profile: profileForBlock(block.blockName), labels, options, highlights });
    }

    /** Invalidates pending and completed loads before repainting all image occurrences. */
    invalidateImageCache() {
        this.renderer.invalidateImages();

        const { scrollPage } = this.muya.editor;
        if (!scrollPage)
            return;

        scrollPage.breadthFirstTraverse((node) => {
            if (node.isContent())
                node.update();
        });
    }

    setImagePreview(src: string, preview: string): void {
        this.renderer.images.setPreview(src, preview);
    }

    dispose(): void {
        this.renderer.dispose();
    }

    refreshDocumentImageSources(): void {
        this.muya.editor.scrollPage?.breadthFirstTraverse((node) => {
            if (node.isContent() && /[[!]|<(?:img|video)\b/i.test(node.text))
                node.update();
            if (node.blockName === 'html-block' && node.isParent()) {
                const preview = node.attachments.head as { update?: (html: string) => void } | null;
                preview?.update?.(node.firstContentInDescendant()?.text ?? '');
            }
        });
    }

    patch(block: Format, cursor?: IRenderCursor, highlights: IHighlight[] = []) {
        this.collectReferenceDefinitions();
        const { domNode } = block;
        if (block.isParent())
            debug.error('Patch can only handle content block');

        const projection = projectEmbeddedImages(block);
        if (domNode)
            this.renderer.mounts.replaceBlockMounts(domNode);
        const view = projection ? { text: projection.text, blockName: block.blockName, domNode, previewScope: block.previewScope } : block;
        const ranges = projection ? highlights.map(h => ({ ...h, start: projection.offset(h.start), end: projection.offset(h.end) })) : highlights;
        const tokens = this._tokenizer(view, ranges);
        const renderCursor = !this.muya.isReadOnly && cursor?.block === block ? cursor : {};
        const caret = projection && renderCursor.anchor && renderCursor.focus
            ? { block: view, anchor: { offset: projection.offset(renderCursor.anchor.offset) }, focus: { offset: projection.offset(renderCursor.focus.offset) } }
            : renderCursor;
        const html = this.renderer.output(tokens, view, caret);
        const singlePicture = block.blockName === 'paragraph.content' && isStandaloneImage(tokens, projection?.isImageMarker);
        const hasLayout = /data-am-layout\s*=/i.test(block.text);
        const standalone = singlePicture && !hasLayout;
        domNode!.innerHTML = standalone ? `<span class="mu-compact-image-body">${html}</span>` : html;
        projection?.mount(domNode!, true);
        if (block.blockName === 'paragraph.content') {
            if (hasLayout)
                applyPictureFlow(domNode!);
            this.muya.editor.compactBlocks.track(domNode!, standalone ? domNode!.firstElementChild as HTMLElement : null);
        }

        if (this.muya.isReadOnly)
            prepareReadingLinks(domNode!);
    }

    collectReferenceDefinitions(): Labels {
        const mounted = this._references.collect(this.muya.editor.transactions.candidateState, state => this.getLabelInfo(state));
        if (this._mountedLabels === mounted)
            return this.labels;
        this._mountedLabels = mounted;
        const context = this._viewportReferences;
        this._labels = context ? new Map([...context.after, ...mounted, ...context.before]) : mounted;
        return this.labels;
    }

    refreshReferenceLinks(rebuilt = false): void {
        const labels = this.collectReferenceDefinitions();
        const previous = this._renderedLabels;
        if (previous === labels)
            return;
        this._renderedLabels = labels;
        if (rebuilt)
            return;

        const { scrollPage } = this.muya.editor;
        for (const label of new Set([...previous.keys(), ...labels.keys()])) {
            const before = previous.get(label);
            const after = labels.get(label);
            if (before?.href !== after?.href || before?.title !== after?.title)
                scrollPage?.updateRefLinkAndImage(label);
        }
    }

    getLabelInfo(blockOrState: Pick<IParagraphState, 'text'>) {
        return getReferenceDefinition(blockOrState);
    }
}

export default InlineEngine;
