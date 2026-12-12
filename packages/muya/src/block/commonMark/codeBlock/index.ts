import type { Muya } from '../../../muya';
import type { ICodeBlockState } from '../../../state/types';
import type { ICodeFenceAnnotations } from '../../../utils/codeFenceAnnotations';
import type { TBlockPath } from '../../types';
import diff from 'fast-diff';
import { diffToTextOp } from '../../../utils';
import { codeFenceLanguage, parseCodeFenceAnnotations, replaceCodeFenceMaxLines } from '../../../utils/codeFenceAnnotations';
import { isInputFence } from '../../../utils/documentFields';
import { operateClassName } from '../../../utils/dom';
import logger from '../../../utils/logger';
import { languageTitle, loadedLanguages, loadLanguage, transformAliasToOrigin } from '../../../utils/prism';
import Parent from '../../base/parent';
import { createCodeBlockSettingsButton } from '../../codeBlockSettings';
import { ScrollPage } from '../../scrollPage';
import { createCodeResizeHandle } from './resizeHandle';

const debug = logger('codeblock:');

// Must match CodeBlockContent.update() so grammar-change detection agrees with rendering.
function renderedGrammarFor(infoString: string): string {
    const language = isInputFence(infoString) ? '' : codeFenceLanguage(infoString);
    if (!language)
        return '';
    const resolved = transformAliasToOrigin([language])[0];

    return resolved && loadedLanguages.has(resolved) ? resolved : '';
}

class CodeBlock extends Parent {
    public meta: ICodeBlockState['meta'];
    static override blockName = 'code-block';

    // The grammar the content was last rendered with, so a language change that
    // does not change the rendering skips the rebuild. Undefined until the
    // first render, which therefore always happens.
    private _renderedGrammar: string | undefined;
    private _annotationInfo: string | undefined;
    private _titleNode: HTMLSpanElement | null = null;
    public annotations: ICodeFenceAnnotations = { ranges: [] };

    static create(muya: Muya, state: ICodeBlockState) {
        const codeBlock = new CodeBlock(muya, state);
        const { lang } = state.meta;

        const langInput = ScrollPage.loadBlock('language-input').create(
            muya,
            state,
        );
        const code = ScrollPage.loadBlock('code').create(muya, state);

        codeBlock.append(langInput);
        codeBlock.append(code);
        codeBlock.domNode!.append(createCodeResizeHandle(codeBlock, code.domNode!));
        const edge = codeBlock.domNode!.ownerDocument.createElement('span');
        edge.className = 'mu-code-edge mu-copy-remove mu-output-remove';
        edge.contentEditable = 'false';
        codeBlock.domNode!.append(edge);
        const copyButton = (code as { copyButton?: HTMLButtonElement | null }).copyButton;
        if (copyButton)
            codeBlock.domNode!.appendChild(copyButton);
        const settingsButton = createCodeBlockSettingsButton(codeBlock.domNode!.ownerDocument, muya.options.codeBlockSettings);
        if (settingsButton)
            codeBlock.domNode!.append(settingsButton);

        // Keep the gutter outside the code element’s clipping overflow.
        const lnWrapper = (code as { lineNumbersWrapper?: HTMLElement | null }).lineNumbersWrapper;
        if (lnWrapper) {
            codeBlock.domNode!.appendChild(lnWrapper);
            code.domNode!.addEventListener('scroll', () => {
                lnWrapper.scrollTop = code.domNode!.scrollTop;
            });
        }

        // CodeBlockContent already highlighted synchronously during construction when the grammar was cached.
        codeBlock._renderedGrammar = renderedGrammarFor(lang ?? '');
        codeBlock.refreshAnnotations();
        const content = codeBlock.lastContentInDescendant() as { syncCodeDecorations?: () => void } | null;
        content?.syncCodeDecorations?.();

        const language = codeFenceLanguage(lang ?? '');
        if (language && !isInputFence(lang) && !codeBlock._renderedGrammar) {
            const waitForViewport = muya.isReadOnly && !!muya.options.scrollViewport;
            requestAnimationFrame(async () => {
                const page = codeBlock.previewScope;
                if (!page || await page.whenVisible(codeBlock.domNode!, waitForViewport))
                    codeBlock._renderLanguage();
            });
        }

        return codeBlock;
    }

    get lang() {
        return this.meta.lang;
    }

    set lang(value) {
        if (!this.muya.canMutate)
            return;
        this.meta.lang = value;

        if (this.meta.type !== 'fenced') {
            this.meta.type = 'fenced';
            const diffs = diff('indented', 'fenced');
            const { path } = this;
            path.push('meta', 'type');

            this.transactions.editOperation(path, diffToTextOp(diffs));

            // An indented block has no fence yet, so the promoted block
            // defaults to a backtick fence and the json state gains the key.
            this.meta.fenceChar = '`';
            this.transactions.insertValueOperation([...this.path, 'meta', 'fenceChar'], '`');

            operateClassName(this.domNode!, 'remove', 'mu-indented-code');
            operateClassName(this.domNode!, 'add', 'mu-fenced-code');
        }

        this.refreshAnnotations();
        this._renderLanguage();
    }

    setMaxLines(lines: ICodeFenceAnnotations['maxLines']): void {
        if (!this.muya.canMutate || !this.muya.isBlockInDocument(this))
            return;
        const info = replaceCodeFenceMaxLines(this.lang, lines);
        if (info === this.lang) {
            const viewport = this.lastChild!.domNode!;
            viewport.classList.remove('mu-compact-expanded');
            this.muya.editor.compactBlocks.setCodeLimit(viewport, lines);
            return;
        }
        this.muya.transact(() => {
            if (this.meta.type === 'indented') {
                // Replacing the block lets undo restore its original indentation and fence-free state.
                const state = this.getState();
                state.meta = { ...state.meta, type: 'fenced', fenceChar: '`', lang: info };
                const selection = this.muya.getSelectionState();
                this.replaceWith(CodeBlock.create(this.muya, state));
                if (selection)
                    this.muya.setSelection(selection);
            }
            else {
                const input = this.firstContentInDescendant()!;
                input.text = info;
                this.meta.lang = info;
                input.update();
            }
            // The resize commits a document edit while the caret can be offscreen.
            this.muya.editor.selection.preventScrollOnNextNotification();
        });
    }

    refreshAnnotations(): void {
        const info = this.meta.lang ?? '';
        if (info === this._annotationInfo)
            return;
        this._annotationInfo = info;
        const language = codeFenceLanguage(info);
        const input = this.meta.type === 'fenced' && isInputFence(info);
        const container = this._updatePresentation(input);
        container.dataset.readingLanguage = language ? languageTitle(language) : this.muya.i18n.t('Plain text');
        const viewport = this.lastChild!.domNode!;
        const body = this.lastContentInDescendant()!.domNode!;
        this.muya.editor.compactBlocks.track(viewport, input ? null : body);
        if (input) {
            body.setAttribute('data-input-box', '');
            body.setAttribute('role', 'textbox');
            body.setAttribute('aria-label', this.muya.i18n.t('Input box'));
            body.setAttribute('aria-placeholder', this.muya.i18n.t('Type here…'));
            body.setAttribute('aria-multiline', 'true');
            body.setAttribute('aria-readonly', String(this.muya.isReadOnly));
        }
        else if (body.hasAttribute('data-input-box')) {
            for (const attr of ['data-input-box', 'role', 'aria-label', 'aria-placeholder', 'aria-multiline', 'aria-readonly'])
                body.removeAttribute(attr);
        }
        const previous = this.annotations;
        const next = parseCodeFenceAnnotations(info);
        this.annotations = next;
        if (previous.maxLines !== next.maxLines) {
            viewport.classList.remove('mu-compact-expanded');
            this.muya.editor.compactBlocks.setCodeLimit(viewport, next.maxLines);
        }
        this.domNode!.classList.toggle('mu-code-block-annotated', !!next.title || next.ranges.length > 0);
        if (next.title) {
            if (!this._titleNode) {
                this._titleNode = this.domNode!.ownerDocument.createElement('span');
                this._titleNode.className = 'mu-code-block-title';
                this._titleNode.contentEditable = 'false';
                this.domNode!.prepend(this._titleNode);
            }
            this._titleNode.textContent = next.title;
        }
        else if (this._titleNode) {
            this._titleNode.remove();
            this._titleNode = null;
        }
        if (previous.title || next.title || previous.ranges.length || next.ranges.length)
            this.lastContentInDescendant()?.update();
    }

    private _updatePresentation(input: boolean): HTMLElement {
        const tag = input ? 'div' : 'pre';
        if (tag !== this.tagName) {
            // Keep the live editing surfaces and their listeners when an info string changes.
            const previous = this.domNode!;
            this.tagName = tag;
            this.createDomNode();
            for (const { name, value } of previous.attributes)
                this.domNode!.setAttribute(name, value);
            this.domNode!.append(...previous.childNodes);
            previous.replaceWith(this.domNode!);
        }
        const container = this.domNode!;
        container.classList.toggle('mu-input-box', input);
        container.classList.toggle('mu-code-block', !input);
        container.classList.toggle('mu-code-panel', !input);
        return container;
    }

    private _renderLanguage() {
        // Rerender only when the displayed grammar changes, including to plain text (#5515).
        // Load status cannot detect this; every unknown language prefix should not rebuild the DOM.
        const rerenderIfGrammarChanged = async () => {
            const page = this.previewScope;
            if (page && !await page.whenVisible(this.domNode!))
                return;
            const grammar = renderedGrammarFor(this.meta.lang ?? '');
            if (grammar === this._renderedGrammar)
                return;

            this._renderedGrammar = grammar;
            this.lastContentInDescendant()?.update();
        };

        // The full info string may include attributes; Prism uses only its first word.
        const language = codeFenceLanguage(this.meta.lang ?? '');
        if (!language || isInputFence(this.meta.lang)) {
            void rerenderIfGrammarChanged();

            return;
        }

        loadLanguage(language)
            .then(rerenderIfGrammarChanged)
            .catch((err) => {
                debug.warn(err);
                void rerenderIfGrammarChanged();
            });
    }

    override get path(): TBlockPath {
        const { path: pPath } = this.parent!;
        const offset = this.parent!.offset(this);

        return [...pPath, offset];
    }

    constructor(muya: Muya, { meta }: ICodeBlockState) {
        super(muya);
        this.tagName = meta.type === 'fenced' && isInputFence(meta.lang) ? 'div' : 'pre';
        // Live fence edits must leave the document snapshot intact until the text operation commits.
        this.meta = { ...meta };
        this.classList = ['mu-code-block', 'mu-code-panel', `mu-${meta.type}-code`];
        if (meta.fenceChar === '~')
            this.classList.push('mu-tilde-fence');
        if (muya.options.codeBlockLineNumbers)
            this.classList.push('mu-line-numbers');
        this.createDomNode();
    }

    queryBlock(path: TBlockPath) {
        if (path.length === 0) {
            return this;
        }
        else {
            if (path[0] === 'meta' || path[0] === 'type')
                return this;
            else if (path[0] === 'lang')
                return this.firstContentInDescendant();
            else
                return this.lastContentInDescendant();
        }
    }

    override getState(): ICodeBlockState {
        const state: ICodeBlockState = {
            name: 'code-block',
            meta: { ...this.meta },
            text: this.lastContentInDescendant()!.text,
        };

        return state;
    }
}

export default CodeBlock;
