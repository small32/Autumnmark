import type { IMuyaOptions } from '../types';

export function createCodeBlockSettingsButton(doc: Document, settings: IMuyaOptions['codeBlockSettings']): HTMLButtonElement | null {
    if (!settings)
        return null;

    const button = doc.createElement('button');
    const label = settings.label();
    button.type = 'button';
    button.className = 'mu-code-settings mu-copy-remove mu-output-remove';
    button.contentEditable = 'false';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('popovertarget', settings.popoverId);
    button.textContent = '⚙\uFE0E';
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', event => event.stopPropagation());
    button.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ')
            event.stopPropagation();
    });
    return button;
}
