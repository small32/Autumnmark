const codeLanguages = {
  py: 'python',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  json: 'json', css: 'css',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml', ini: 'ini',
  sh: 'shell', bash: 'shell', ps1: 'powershell', sql: 'sql',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', java: 'java', cs: 'csharp', go: 'go', rs: 'rust'
} as const

export type CodeLanguage = typeof codeLanguages[keyof typeof codeLanguages]
export const CODE_EXTENSIONS = Object.keys(codeLanguages)
const codeModes = new Set<string>(Object.values(codeLanguages))

export function codeLanguageForPath(path?: string | null): CodeLanguage | null {
  const extension = path?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
  return extension && Object.hasOwn(codeLanguages, extension)
    ? codeLanguages[extension as keyof typeof codeLanguages] : null
}

export const isCodePath = (path?: string | null) => codeLanguageForPath(path) !== null

export const isCodeMode = (mode: unknown): mode is CodeLanguage => typeof mode === 'string' && codeModes.has(mode)

export function usesSourceView(file: { pathname?: string | null; readOnly?: boolean } | null | undefined, sourceMode: boolean) {
  return isCodePath(file?.pathname) || (sourceMode && !file?.readOnly)
}
