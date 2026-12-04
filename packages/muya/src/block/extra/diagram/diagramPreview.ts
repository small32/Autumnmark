import type { Muya } from '../../../muya';
import type { IDiagramState, TState } from '../../../state/types';
import type { IPreviewDiagramPayload } from '../../../ui/previewToolBar';
import { fromEvent } from 'rxjs';
import { CLASS_NAMES, PREVIEW_DOMPURIFY_CONFIG } from '../../../config';
import { sanitize } from '../../../utils';
import { finalizeRenderedDiagram, renderDiagram } from '../../../utils/diagram/render';
import { abbreviateEmbeddedImages, abbreviatePreviewText } from '../../../utils/embeddedImage';
import logger from '../../../utils/logger';
import Parent from '../../base/parent';

const debug = logger('diagramPreview:');

class DiagramPreview extends Parent {
    private _code: string;
    private _type: string;
    private _rendered = false;
    private _cancelFinalize: (() => void) | null = null;
    private _renderAttempt: AbortController | null = null;
    static override blockName = 'diagram-preview';

    static create(muya: Muya, state: IDiagramState) {
        const diagramPreview = new DiagramPreview(muya, state);

        return diagramPreview;
    }

    override get path() {
        debug.warn('You can never call `get path` in diagramPreview');
        return [];
    }

    constructor(muya: Muya, { text, meta }: IDiagramState) {
        super(muya);
        this.tagName = 'div';
        this._code = text;
        this._type = meta.type;
        this.classList = ['mu-diagram-preview'];
        this.attributes = {
            spellcheck: 'false',
            contenteditable: 'false',
        };
        this.createDomNode();
        this._attachDOMEvents();
        this.update();
    }

    override getState(): TState {
        debug.warn('You can never call `getState` in diagramPreview');
        return {} as TState;
    }

    private _attachDOMEvents() {
        const clickObservable = fromEvent(this.domNode!, 'click');
        clickObservable.subscribe(this.clickHandler.bind(this));
    }

    clickHandler(event: Event) {
        event.preventDefault();
        event.stopPropagation();

        if (this.muya.isReadOnly) {
            if (this._rendered) {
                this.muya.eventCenter.emit('preview-diagram', {
                    type: this._type,
                    code: this._code,
                    preview: this.domNode!,
                    label: this.domNode!.getAttribute('aria-label'),
                } satisfies IPreviewDiagramPayload);
            }
            return;
        }

        if (this.parent == null)
            return;

        const cursorBlock = this.parent.firstContentInDescendant();
        cursorBlock?.setCursor(0, 0);
    }

    async update(code = this._code) {
        const { i18n } = this.muya;
        this._renderAttempt?.abort();
        const attempt = new AbortController();
        this._renderAttempt = attempt;
        const { signal } = attempt;
        this._rendered = false;
        if (this._code !== code)
            this._code = code;

        // A previous render may still be waiting for its `<svg>`; it must not
        // describe whatever this one puts in its place.
        this._cancelFinalize?.();
        this._cancelFinalize = null;
        this.domNode!.removeAttribute('role');
        this.domNode!.removeAttribute('aria-label');

        if (code) {
            this.domNode!.innerHTML = i18n.t('Loading...');
            const { mermaidTheme, vegaTheme, plantumlServer, sequenceTheme } = this.muya.options;
            const { _type: type } = this;

            try {
                const rendered = await this._renderDiagram({
                    code,
                    type,
                    mermaidTheme,
                    vegaTheme,
                    plantumlServer,
                    sequenceTheme,
                }, signal);
                if (!rendered)
                    return;
                this._rendered = true;
                if (this.muya.options.editEmbeddedImage)
                    abbreviatePreviewText(this.domNode!);
                const cancel = finalizeRenderedDiagram(this.domNode!, i18n.t('Diagram'));
                const unregister = this.previewScope?.onDispose(cancel, this.domNode!);
                this._cancelFinalize = () => {
                    unregister?.();
                    cancel();
                };
            }
            catch (error) {
                if (signal.aborted)
                    return;
                const detail
                    = error instanceof Error ? error.message : String(error);
                debug.error(`render ${type} diagram failed: ${detail}`);
                this.domNode!.innerHTML = `<div class="mu-diagram-error">&lt; ${i18n.t(
                    'Invalid Diagram Code',
                )} &gt;<div class="mu-diagram-error-detail">${sanitize(
                    this.muya.options.editEmbeddedImage ? abbreviateEmbeddedImages(detail) : detail,
                    PREVIEW_DOMPURIFY_CONFIG,
                    true,
                )}</div></div>`;
            }
        }
        else {
            this.domNode!.innerHTML = `<div class="${CLASS_NAMES.MU_EMPTY}">&lt; ${i18n.t(
                'Empty Diagram',
            )} &gt;</div>`;
        }
    }

    private async _renderDiagram(options: Omit<Parameters<typeof renderDiagram>[0], 'target'>, signal: AbortSignal): Promise<boolean> {
        const host = this.domNode!;
        const page = this.previewScope;
        if (!page) {
            await renderDiagram({ ...options, target: host });
            return !signal.aborted;
        }

        await Promise.resolve();
        while (await page.whenVisible(host, true, signal)) {
            if (signal.aborted || !page.owns(host))
                return false;
            if (!page.canCommit(host))
                continue;
            const target = host.ownerDocument.createElement('div');
            target.style.display = 'contents';
            host.appendChild(target);
            const detach = () => {
                target.remove();
            };
            const unregister = page.onPause(detach);
            signal.addEventListener('abort', detach, { once: true });
            const isCurrent = () => !signal.aborted && page.canCommit(host) && target.parentNode === host;
            try {
                await renderDiagram({ ...options, target, isCurrent });
                if (isCurrent()) {
                    page.commit(host, () => {
                        host.replaceChildren(...target.childNodes);
                    });
                    return true;
                }
            }
            catch (error) {
                if (isCurrent())
                    throw error;
            }
            finally {
                unregister();
                signal.removeEventListener('abort', detach);
                target.remove();
            }
        }
        return false;
    }
}

export default DiagramPreview;
