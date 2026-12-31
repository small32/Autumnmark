export const versionByteLimit = 4 * 1024 * 1024
export const historySizes = [100, 200, 500, 1024] as const
export type SaveSource = 'manual' | 'auto'
export type VersionIssue = 'oversize' | 'media' | 'encoding' | 'storage' | 'unsupported' | 'untitled'
export interface DocumentVersion {
  hash: string
  time: number
  kind: SaveSource | 'baseline' | 'protection'
}
export interface VersionList {
  entries: DocumentVersion[]
  issue?: VersionIssue
}
export interface VersionTarget {
  id: string
  pathname: string
}

export function versionIssue(text: string): VersionIssue | undefined {
  if (text.length > versionByteLimit || new TextEncoder().encode(text).length > versionByteLimit) return 'oversize'
  if (/am3:|~am[iv]-[a-f\d]{64}~|\uE200[\uE300-\uE3FF]{16}\uE201/i.test(text)) return 'media'
  if (/[\uD800-\uDFFF]/u.test(text)) return 'encoding'
}
