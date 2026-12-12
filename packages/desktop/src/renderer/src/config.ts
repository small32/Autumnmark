import { pineInkTheme } from '../../common/theme'

export const PATH_SEPARATOR: string = window.path.sep

export const COMMON_STYLE_ID = 'ag-common-style'

export const DEFAULT_CODE_FONT_FAMILY =
  '"DejaVu Sans Mono", "Source Code Pro", "Droid Sans Mono", monospace'
export const DEFAULT_STYLE = Object.freeze({
  codeFontFamily: DEFAULT_CODE_FONT_FAMILY,
  codeFontSize: '14px',
  hideScrollbar: false,
  theme: pineInkTheme.id
})

export { railscastsThemes, oneDarkThemes } from '../../common/theme'
export { DEFAULT_EDITOR_FONT_FAMILY, THEME_STYLE_ID } from './editorStyleConfig'
