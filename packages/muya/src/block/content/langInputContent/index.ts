import type { Muya } from '../../../muya';
import type { IRenderCursor } from '../../../selection/types';
import type { ICodeBlockState } from '../../../state/types';
import type CodeBlock from '../../commonMark/codeBlock';
import { CLASS_NAMES } from '../../../config';
import { projectEmbeddedImages } from '../../../inline/embeddedImages';
import { getTextContent } from '../../../selection/dom';
import { firstWordOfInfo, isInputEvent } from '../../../utils';
import { createDiagramState, diagramTypeOfLang } from '../../../utils/diagram/fence';
import Content from '../../base/content';
import { ScrollPage } from '../../scrollPage';
import { escapeLangInputInnerHtml } from './escape';

class LangInputContent extends Content {
    public override parent: CodeBlock | null = null;

    static override blockName = 'language-input';

    static create(muya: Muya, state: ICodeBlockState) {
        const content = new LangInputContent(muya, state);

        return content;
    }

    constructor(muya: Muya, { meta }: ICodeBlockState) {
        super(muya, meta.lang);
        this.classList = [...this.classList, CLASS_NAMES.MU_LANGUAGE_INPUT];
        this.attributes.hint = muya.i18n.t('Input Language Identifier...');
        this.createDomNode();
    }

    override getAnchor() {
        return this.parent;
    }

    override update(_cursor?: IRenderCursor, highlights = []) {
        const projection = projectEmbeddedImages(this);
        this.domNode!.innerHTML = escapeLangInputInnerHtml(projection?.text ?? this.text, projection ? [] : highlights);
        projection?.mount(this.domNode!, false);
        this.parent?.refreshAnnotations();
    }

    private _updateLanguage(lang: string) {
        const changed = lang !== this.text;
        // 取消输入后只清除遮挡提示的 <br>，写入 parent.lang 会把缩进代码块转成围栏。
        if (!changed && (lang !== '' || !this.domNode!.hasChildNodes()))
            return;

        const cursor = this.getCursor();
        if (changed) {
            this.text = lang;
            this.parent!.lang = lang;
        }
        if (cursor)
            this.setCursor(cursor.start.offset, cursor.end.offset, true);
        else
            this.update();
        if (changed)
            this.muya.eventCenter.emit('content-change', { block: this });
    }

    updateLanguage(lang: string): void {
        this._updateLanguage(lang);
    }

    override inputHandler(event?: Event) {
        if (this.isComposed || (event && isInputEvent(event)
            && (event.isComposing || event.inputType === 'historyUndo' || event.inputType === 'historyRedo'))) {
            return;
        }

        const textContent = getTextContent(this.domNode!, [CLASS_NAMES.MU_TRAILING_BREAK]);
        // Keep info-string attributes when editing; highlighting derives the first word elsewhere.
        this._updateLanguage(textContent);
    }

    override enterHandler(event: Event) {
        event.preventDefault();
        event.stopPropagation();

        const { parent } = this;
        parent!.lastContentInDescendant()?.setCursor(0, 0);
    }

    override blurHandler() {
        super.blurHandler();
        // Leaving the input commits the language. Deferred: blur runs inside
        // the editor's active-block setter, which the replacement's setCursor
        // would re-enter.
        Promise.resolve().then(() => this._convertToDiagramIfNeeded());
    }

    // A diagram language makes the block a diagram, as loading its ```lang
    // fence does (#5060).
    private _convertToDiagramIfNeeded() {
        const codeBlock = this.parent;
        if (!codeBlock?.outMostBlock)
            return;

        const type = diagramTypeOfLang(firstWordOfInfo(codeBlock.lang));
        if (!type)
            return;

        const code = codeBlock.lastContentInDescendant()!;
        const caretInCode = this.muya.editor.activeContentBlock === code;
        const diagramBlock = ScrollPage.loadBlock('diagram').create(
            this.muya,
            createDiagramState(type, code.text),
        );
        codeBlock.replaceWith(diagramBlock);

        if (caretInCode)
            diagramBlock.lastContentInDescendant()?.setCursor(0, 0, true);
    }

    override backspaceHandler(event: Event) {
        const { start, end } = this.getCursor()!;
        const { text } = this;
        // The next if statement is used to fix Firefox compatibility issues
        if (start.offset === 1 && end.offset === 1 && text.length === 1) {
            event.preventDefault();
            const lang = '';
            this._updateLanguage(lang);
        }
        if (start.offset === 0 && end.offset === 0) {
            event.preventDefault();
            const cursorBlock = this.previousContentInContext();
            if (cursorBlock) {
                const offset = cursorBlock.text.length;
                cursorBlock.setCursor(offset, offset, true);
            }
        }
    }
}

export default LangInputContent;
