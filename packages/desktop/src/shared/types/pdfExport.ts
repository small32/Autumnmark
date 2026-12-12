import type { IMuyaOptions } from '@muyajs/core'

export interface HeaderFooterPart {
  type?: number
  left?: string
  center?: string
  right?: string
}

export interface ExportStyledHtmlOptions {
  documentPath?: string | null
  title?: string
  printOptimization?: boolean
  extraCss?: string
  tocOptions?: { tocTitle?: string; tocIncludeTopHeading?: boolean }
  header?: HeaderFooterPart | null
  footer?: HeaderFooterPart | null
  headerFooterStyled?: boolean
  dir?: string
  editorTheme?: { css: string; dark: boolean; useThemeFont: boolean }
}

export interface BufferedPdfRequest {
  documentId: string
  draft: string
  options: ExportStyledHtmlOptions
  engineOptions: Partial<IMuyaOptions>
}
