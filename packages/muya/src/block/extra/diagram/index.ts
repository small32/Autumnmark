import type { Muya } from '../../../muya';
import type { IDiagramMeta, IDiagramState } from '../../../state/types';
import type { TBlockPath } from '../../types';
import type DiagramPreview from './diagramPreview';
import flowchartIcon from '../../../assets/icons/flowchart/2.png';
import { getUniqueId } from '../../../utils';
import logger from '../../../utils/logger';
import { loadLanguage } from '../../../utils/prism';
import Parent from '../../base/parent';
import { createCodeBlockSettingsButton } from '../../codeBlockSettings';
import { ScrollPage } from '../../scrollPage';

const debug = logger('diagram:');

const diagramNames = {
    'mermaid': 'Mermaid',
    'plantuml': 'PlantUML',
    'vega-lite': 'Vega-Lite',
    'flowchart': 'Flowchart.js',
    'sequence': 'Sequence',
} as const;

function createCaption(doc: Document, text: string) {
    const caption = doc.createElement('span');
    caption.className = 'mu-diagram-caption mu-copy-remove mu-output-remove';
    caption.contentEditable = 'false';
    caption.textContent = text;
    return caption;
}

class DiagramBlock extends Parent {
    public meta: IDiagramMeta;
    private _sourcePanel: { region: HTMLElement; toggle: HTMLButtonElement } | null = null;
    private _sourcePinned = false;
    static override blockName = 'diagram';

    static create(muya: Muya, state: IDiagramState) {
        const diagramBlock = new DiagramBlock(muya, state);
        const { type } = state.meta;
        const lang = type === 'mermaid' || type === 'flowchart' ? type : state.meta.lang;
        const diagramPreview = ScrollPage.loadBlock('diagram-preview').create(
            muya,
            state,
        );
        const diagramContainer = ScrollPage.loadBlock('diagram-container').create(
            muya,
            { ...state, meta: { ...state.meta, lang } },
        );

        diagramBlock.appendAttachment(diagramPreview);
        diagramBlock.append(diagramContainer);
        diagramBlock._addSourcePanel(state.meta.type, diagramContainer.domNode!, diagramPreview.domNode!);

        if (lang)
            void diagramBlock._loadSyntax(lang);

        return diagramBlock;
    }

    private async _loadSyntax(lang: string): Promise<void> {
        const page = this.previewScope;
        const target = this.domNode!;
        await Promise.resolve();
        if (page && !await page.whenVisible(target))
            return;
        try {
            const results = await loadLanguage(lang);
            if (page && !await page.whenVisible(target))
                return;
            if (Array.isArray(results) && results.some(({ status }) => status === 'loaded' || status === 'cached'))
                this.lastContentInDescendant()?.update();
        }
        catch (error) {
            debug.warn(error);
        }
    }

    override get path() {
        const { path: pPath } = this.parent!;
        const offset = this.parent!.offset(this);

        return [...pPath, offset];
    }

    constructor(muya: Muya, { meta }: IDiagramState) {
        super(muya);
        this.tagName = 'figure';
        this.meta = { ...meta };
        this.classList = ['mu-diagram-block'];
        this.classList.push('mu-diagram-card');
        this.createDomNode();
    }

    override get active() {
        return super.active;
    }

    override set active(value: boolean) {
        super.active = value;
        if (this.muya.isReadOnly)
            this._sourcePinned = false;
        this._syncSourcePanel();
    }

    get preview(): DiagramPreview | null {
        const attachment = this.attachments.head;
        return attachment?.blockName === 'diagram-preview' ? attachment as DiagramPreview : null;
    }

    private _addSourcePanel(type: keyof typeof diagramNames, region: HTMLElement, preview: HTMLElement) {
        const figure = this.domNode!;
        const doc = figure.ownerDocument;
        const { i18n } = this.muya;
        const header = doc.createElement('div');
        header.className = 'mu-diagram-header mu-copy-remove mu-output-remove';
        header.contentEditable = 'false';

        const icon = doc.createElement('img');
        icon.className = 'mu-diagram-icon';
        icon.src = flowchartIcon;
        icon.alt = '';
        icon.draggable = false;

        const title = doc.createElement('span');
        title.className = 'mu-diagram-title';
        title.textContent = i18n.t('{type} diagram').replace('{type}', diagramNames[type]);

        const toggle = doc.createElement('button');
        toggle.type = 'button';
        toggle.className = 'mu-diagram-source-toggle';
        region.id = getUniqueId();
        toggle.setAttribute('aria-controls', region.id);
        toggle.addEventListener('mousedown', event => event.preventDefault());
        toggle.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ')
                event.stopPropagation();
        });
        toggle.addEventListener('click', (event) => {
            event.stopPropagation();
            this._toggleSource();
        });
        header.append(icon, title, toggle);
        const settingsButton = createCodeBlockSettingsButton(doc, this.muya.options.codeBlockSettings);
        if (settingsButton)
            header.append(settingsButton);

        const previewPanel = doc.createElement('div');
        previewPanel.className = 'mu-diagram-preview-panel';
        previewPanel.contentEditable = 'false';
        previewPanel.append(createCaption(doc, i18n.t('Live preview')), preview);

        region.prepend(createCaption(doc, i18n.t('Source')));
        figure.prepend(header);
        figure.append(previewPanel);
        this._sourcePanel = { region, toggle };
        this._syncSourcePanel();
    }

    private get _sourceExpanded(): boolean {
        const { activeContentBlock } = this.muya.editor;
        return !this.muya.isReadOnly && (this._sourcePinned
            || (!!activeContentBlock && activeContentBlock === this.firstContentInDescendant()));
    }

    private _syncSourcePanel() {
        if (!this._sourcePanel)
            return;
        const { region, toggle } = this._sourcePanel;
        const expanded = this._sourceExpanded;
        this.domNode!.classList.toggle('mu-diagram-source-open', expanded);
        region.setAttribute('aria-hidden', String(!expanded));
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.textContent = this.muya.i18n.t(expanded ? 'Collapse source' : 'Edit source');
    }

    private _toggleSource() {
        const { muya } = this;
        muya.flush();
        if (!this._sourcePanel || muya.isReadOnly || !muya.isBlockInDocument(this))
            return;
        const content = this.firstContentInDescendant();
        if (!content)
            return;

        if (this._sourceExpanded) {
            this._sourcePinned = false;
            if (muya.editor.activeContentBlock === content)
                muya.editor.selection.clear();
            this._syncSourcePanel();
            this._sourcePanel.toggle.focus({ preventScroll: true });
        }
        else {
            this._sourcePinned = true;
            this._syncSourcePanel();
            content.setCursor(0, 0);
        }
    }

    queryBlock(path: TBlockPath) {
        return path.length && path[0] === 'text'
            ? this.firstContentInDescendant()
            : this;
    }

    override getState(): IDiagramState {
        const { meta } = this;
        const text = this.firstContentInDescendant()?.text;

        if (text == null)
            throw new Error('text is null when getState in diagram block.');

        return {
            name: 'diagram',
            text,
            meta: { ...meta },
        };
    }
}

export default DiagramBlock;
