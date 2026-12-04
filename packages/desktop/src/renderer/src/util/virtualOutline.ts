export interface OutlineItem {
  content?: string
  contentHtml?: string
  githubSlug?: string
  slug?: string
  anchor?: string
  lvl: number | null
}

export const outlineItemId = (item: OutlineItem): string | undefined => item.anchor ?? item.slug

export function outlineItemForDisplay(item: OutlineItem): OutlineItem {
  const { content, contentHtml, lvl, githubSlug } = item
  return { content, contentHtml, lvl, githubSlug, slug: outlineItemId(item) }
}

export const VIRTUAL_OUTLINE_MIN_ITEMS = 201

export interface OutlineRow {
  key: string
  item: OutlineItem
  index: number
  parent: number
  depth: number
  end: number
}

export class OutlineRows {
  readonly rows: OutlineRow[] = []
  readonly bySlug = new Map<string, number>()
  readonly byKey = new Map<string, number>()
  readonly rootBranches: OutlineRow[] = []
  hasBranches = false
  private readonly _ordinals = new Map<string, number>()
  private readonly _parents: OutlineRow[] = []

  // Retaining the model preserves measured row heights as text offsets move.
  matches(items: readonly OutlineItem[]): boolean {
    return this.rows.length === items.length && this.rows.every(({ item }, index) => {
      const next = items[index]
      return item.slug === next.slug && item.lvl === next.lvl && item.githubSlug === next.githubSlug &&
        item.content === next.content && item.contentHtml === next.contentHtml
    })
  }

  canReplaceItems(start: number, previousEnd: number, count: number, items: readonly OutlineItem[]): boolean {
    if (this.rows.length !== items.length || previousEnd - start !== count) return false
    for (let index = start; index < previousEnd; index++) {
      if (this.rows[index].item.lvl !== items[index].lvl) return false
    }
    return true
  }

  replaceItems(start: number, end: number, items: readonly OutlineItem[]): void {
    // The unchanged hierarchy lets row keys continue to own focus, collapse state and heights across a rename.
    for (let index = start; index < end; index++) {
      const { slug } = this.rows[index].item
      if (slug) this.bySlug.delete(slug)
    }
    for (let index = start; index < end; index++) {
      const item = items[index]
      this.rows[index].item = item
      if (item.slug) this.bySlug.set(item.slug, index)
    }
  }

  append(items: readonly OutlineItem[]): void {
    for (let index = this.rows.length; index < items.length; index++) {
      const item = items[index]
      for (let parent = this._parents.at(-1); parent && (parent.item.lvl ?? 0) >= (item.lvl ?? 0); parent = this._parents.at(-1)) {
        parent.end = index
        this._parents.pop()
      }
      const base = item.githubSlug || 'heading'
      const ordinal = this._ordinals.get(base) ?? 0
      this._ordinals.set(base, ordinal + 1)
      const parent = this._parents.at(-1)
      if (parent) {
        this.hasBranches = true
        if (parent.parent < 0 && parent.index + 1 === index) this.rootBranches.push(parent)
      }
      const row = {
        key: JSON.stringify([base, ordinal]), item, index, parent: parent?.index ?? -1,
        depth: this._parents.length + 1, end: items.length
      }
      this.rows.push(row)
      this.byKey.set(row.key, index)
      if (item.slug) this.bySlug.set(item.slug, index)
      this._parents.push(row)
    }
    for (const row of this._parents) row.end = items.length
  }

  visible(collapsed: (key: string) => boolean): OutlineRow[] {
    const result: OutlineRow[] = []
    for (let index = 0; index < this.rows.length;) {
      const row = this.rows[index]
      result.push(row)
      index = collapsed(row.key) ? row.end : index + 1
    }
    return result
  }
}

/** A sparse Fenwick tree stores only deviations from the estimated row height. */
export class OutlineHeights {
  private readonly _deltas = new Map<number, number>()
  private readonly _measured = new Map<number, number>()

  constructor(readonly count: number, readonly estimate: number) {}

  set(index: number, height: number): boolean {
    const delta = height - (this._measured.get(index) ?? this.estimate)
    if (Math.abs(delta) < 0.5) return false
    this._measured.set(index, height)
    for (let slot = index + 1; slot <= this.count; slot += slot & -slot)
      this._deltas.set(slot, (this._deltas.get(slot) ?? 0) + delta)
    return true
  }

  offset(index: number): number {
    let total = index * this.estimate
    for (let slot = index; slot > 0; slot -= slot & -slot) total += this._deltas.get(slot) ?? 0
    return total
  }

  indexAt(offset: number): number {
    let first = 0
    let last = this.count
    while (first < last) {
      const middle = Math.floor((first + last) / 2)
      if (this.offset(middle + 1) <= offset) first = middle + 1
      else last = middle
    }
    return Math.min(first, Math.max(this.count - 1, 0))
  }
}
