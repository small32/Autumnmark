import schema from '@shared/preferences/schema.json'
import { t } from '@/i18n'
import { themeLabel } from '@/prefComponents/theme/config'
import notice from '@/services/notification'

const prismThemes = import.meta.glob<string>('../assets/themes/prismjs/*.theme.css', {
  eager: true, import: 'default', query: '?inline'
})

const labelKey = 'preferences.editor.codeBlock.theme'
const styleId = 'code-block-theme-style'

export const codeBlockSettings = {
  popoverId: 'code-block-theme-menu',
  label: () => t(labelKey)
}

export const codeBlockThemeOptions = () => schema.codeBlockTheme.enum.map(value => ({
  value,
  label: value === 'auto' ? t('preferences.editor.codeBlock.followAppTheme') : themeLabel(value)
}))

export async function saveCodeBlockTheme(value: string): Promise<void> {
  try {
    const result = await window.electron.ipcRenderer.invoke('mt::preferences::update', { codeBlockTheme: value })
    if (result.status === 'persisted') return
  } catch {
    // A closed IPC connection has the same outcome as a failed write.
  }
  void notice.notify({ type: 'error', message: t('preferences.theme.changeFailed') })
}

export function applyCodeBlockTheme(value: string): void {
  const existing = document.head.querySelector<HTMLStyleElement>(`#${styleId}`)
  const css = prismThemes[`../assets/themes/prismjs/${value}.theme.css`]
  if (!css) {
    existing?.remove()
    return
  }

  const style = existing ?? document.createElement('style')
  style.id = styleId
  style.media = 'screen'
  style.textContent = codeBlockPalette(css)
  if (!existing) document.head.append(style)
}

function codeBlockPalette(css: string): string {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  const block = ':root .mu-editor .mu-container pre:is(.mu-code-block, .mu-diagram-source)'
  const code = `${block} > code.mu-code`
  let foreground = ''
  let background = ''
  const tokens: string[] = []

  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue
    // The bundled Prism themes use this selector for the original block's colors.
    if (rule.selectorText.split(', ').includes('pre.ag-paragraph')) {
      foreground = rule.style.color || foreground
      background = rule.style.backgroundColor || background
    }
    const selectors = rule.selectorText.split(', ').filter(selector => /\.(token|namespace)\b/.test(selector))
    if (selectors.length) {
      tokens.push(`${selectors.map(selector => `${code} ${selector}`).join(', ')} { ${rule.style.cssText} }`)
    }
  }

  return `
${block} {
  --code-block-color: ${foreground};
  --code-block-bg-color: ${background};
  --codeBlockBgColor: var(--code-block-bg-color);
  --editor-color-80: color-mix(in srgb, ${foreground} 80%, transparent);
  --editor-color-50: color-mix(in srgb, ${foreground} 60%, transparent);
  --editor-color-30: color-mix(in srgb, ${foreground} 50%, transparent);
  --editor-color-10: color-mix(in srgb, ${foreground} 15%, transparent);
  --float-hover-color: color-mix(in srgb, ${foreground} 12%, transparent);
  --icon-color: ${foreground};
  color: var(--code-block-color);
  background: var(--code-block-bg-color);
  caret-color: var(--code-block-color);
  border-color: var(--editor-color-10);
}
${code}, ${block} > .mu-code-block-title {
  color: var(--code-block-color);
  text-shadow: none;
}
${code} :is(.token, .namespace) {
  color: inherit;
  background: transparent;
  text-shadow: none;
}
${tokens.join('\n')}`
}
