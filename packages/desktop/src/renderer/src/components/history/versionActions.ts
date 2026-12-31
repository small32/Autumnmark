import type { EditMarkdown } from '@shared/markdownEdits'
import type { VersionTarget } from '@shared/documentVersions'

export function lineComparison(current: string, version: string): string | undefined {
  const budget = 512 * 1024
  if ([current, version].some(text => text.length > budget || new TextEncoder().encode(text).length > budget)) return
  const a = current.replace(/\r\n?/g, '\n').split('\n', 2001)
  const b = version.split('\n', 2001)
  if (a.length > 2000 || b.length > 2000 || a.length * b.length > 1000000) return
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] = a[i] === b[j] ? 1 + lengths[i + 1][j + 1] : Math.max(lengths[i + 1][j], lengths[i][j + 1])
    }
  }
  const lines: string[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      lines.push('  ' + a[i++])
      j++
    } else if (j === b.length || (i < a.length && lengths[i + 1][j] >= lengths[i][j + 1])) {
      lines.push('- ' + a[i++])
    } else {
      lines.push('+ ' + b[j++])
    }
  }
  return lines.join('\n')
}

export async function restoreVersion(
  target: VersionTarget, before: string, version: string,
  current: () => boolean, protect: (target: VersionTarget, text: string) => Promise<void>, edit: EditMarkdown
) {
  if (!current()) throw new Error('Document changed')
  await protect(target, before)
  if (!current()) throw new Error('Document changed')
  edit(target.id, markdown => {
    if (markdown !== before || !current()) throw new Error('Document changed')
    return [{ start: 0, end: markdown.length, text: version }]
  })
}
