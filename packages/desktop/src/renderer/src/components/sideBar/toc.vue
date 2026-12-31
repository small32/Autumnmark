<template>
  <div
    class="side-bar-toc"
    :class="[{ 'side-bar-toc-overflow': !wordWrapInToc, 'side-bar-toc-wordwrap': wordWrapInToc }]"
    @dragstart.capture="startDrag"
    @dragover.capture="dragOver"
    @dragleave.capture="leaveDrag"
    @drop.capture="dropSection"
    @dragend.capture="finishDrag"
  >
    <p
      v-if="props.visible !== false && partial && (scanning || buffered?.failed)"
      class="outline-progress"
      role="status"
    >
      {{ buffered?.failed ? t('sideBar.toc.unavailable') : t('commandPalette.loadingHeadings') }}
      <template v-if="scanning && buffered">
        {{ Math.floor(100 * buffered.scannedPages / buffered.pageCount) }}%
      </template>
    </p>
    <virtual-outline
      v-if="props.visible !== false && useVirtual && outlineCount"
      :key="currentFile?.id"
      :model="virtualModel"
      :count="outlineCount"
      :revision="buffered?.projection"
      :live-titles="buffered?.liveTitles"
      :wrap="wordWrapInToc"
      :filtered="defaultCollapsed || collapsedKeys.size > 0"
      :collapsed="isCollapsed"
      :active="activeOutlineSlug"
      :follow="!preserveOutlinePosition"
      :label="t('sideBar.toc.title')"
      :position="currentFile && scrollPositions.get(currentFile.id) || undefined"
      @select="row => handleClick(row.item)"
      @toggle="key => setCollapsed(key, !isCollapsed(key))"
      @position="rememberPosition"
    >
      <template #default="{ row, title }">
        <!-- eslint-disable vue/no-v-html -- sanitized by labelHtmlOf -->
        <span
          class="el-tree-node__label"
          :draggable="!currentFile?.readOnly && !scanning && !buffered?.updating && !buffered?.failed"
          :class="dropMark && dropMark.key === row.key ? 'toc-drop-' + dropMark.side : undefined"
          :data-toc-key="row.key"
          :data-outline-index="row.index"
          :title="title.content"
          v-html="labelHtmlOf({ label: title.content, labelHtml: title.contentHtml })"
        />
        <!-- eslint-enable vue/no-v-html -->
      </template>
    </virtual-outline>
    <el-tree
      v-else-if="props.visible !== false && keyedToc.length"
      :key="currentFile?.id"
      ref="tocTreeRef"
      :data="keyedToc"
      node-key="key"
      :default-expanded-keys="expandedKeys"
      :auto-expand-parent="false"
      highlight-current
      :props="defaultProps"
      :expand-on-click-node="false"
      :indent="10"
      :icon="ArrowRight"
      @node-click="handleClick"
      @node-expand="onExpand"
      @node-collapse="onCollapse"
    >
      <!-- Element Plus escapes `data.label`, so showing the heading HTML needs a
           scoped slot; re-add the label wrapper the default renderer would have
           made so the outline CSS keeps applying. -->
      <template #default="{ data }">
        <!-- eslint-disable vue/no-v-html -- sanitized by labelHtmlOf -->
        <span
          class="el-tree-node__label"
          :draggable="!currentFile?.readOnly"
          :class="dropMark && dropMark.key === data.key ? 'toc-drop-' + dropMark.side : undefined"
          :data-toc-key="data.key"
          :title="plainLabel(data)"
          v-html="labelHtmlOf(data)"
        />
        <!-- eslint-enable vue/no-v-html -->
      </template>
    </el-tree>
    <p
      v-else-if="props.visible !== false && !scanning && !buffered?.failed"
      class="outline-empty"
      role="status"
    >
      <span>{{ t('sideBar.toc.empty') }}</span>
      <span class="outline-empty-hint">{{ t('sideBar.toc.emptyHint') }}</span>
    </p>
  </div>
</template>

<script setup lang="ts">
import { documentViewChanged } from '@/services/documentViewState'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useEditorStore } from '@/store/editor'
import { usePreferencesStore } from '@/store/preferences'
import { deriveKeyedToc, type KeyedTocNode } from '@/util/tocKeys'
import { sectionCuts, type DropSide, type OutlineMoveSession } from '@/util/outlineMove'
import { sanitize, TOC_DOMPURIFY_CONFIG } from '@/util/dompurify'
import bus from '../../bus'
import { storeToRefs } from 'pinia'
import { ArrowRight } from '@element-plus/icons-vue'
import VirtualOutline, { type OutlineScrollPosition } from './virtualOutline.vue'
import { outlineItemForDisplay, outlineItemId, OutlineRows, VIRTUAL_OUTLINE_MIN_ITEMS, type OutlineItem } from '@/util/virtualOutline'
import { usesMarkdownViewport } from '@shared/types/files'
import { useI18n } from 'vue-i18n'
import type { TreeInstance } from 'element-plus'

const { t } = useI18n()
const props = defineProps<{ visible?: boolean }>()

const editorStore = useEditorStore()
const preferencesStore = usePreferencesStore()

const tocTreeRef = ref<TreeInstance | null>(null)
// Heading updates during a TOC jump describe the animation's intermediate
// sections; they must not move the outline the user is browsing.
const preserveOutlinePosition = ref(false)
let modePosition: OutlineScrollPosition | undefined
const resumeFollowingDocument = (event: Event): void => {
  if (!(event.target instanceof Element)) return
  if (event.target.closest('.side-bar-toc')) modePosition = undefined
  if (event.target.closest('.document-body')) {
    modePosition = undefined
    preserveOutlinePosition.value = false
  }
}
const navigationEvents = ['wheel', 'pointerdown', 'keydown'] as const
onMounted(() => {
  for (const event of navigationEvents) {
    document.addEventListener(event, resumeFollowingDocument, { capture: true, passive: true })
  }
})
onBeforeUnmount(() => {
  for (const event of navigationEvents) {
    document.removeEventListener(event, resumeFollowingDocument, true)
  }
})

const defaultProps = {
  children: 'children',
  label: 'label'
}

interface TocNodeData {
  label?: unknown
  labelHtml?: unknown
}

const plainLabel = (data: TocNodeData): string =>
  typeof data.label === 'string' ? data.label : ''

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const MAX_SANITIZED_LABEL_CACHE = 512
const sanitizedLabelCache = new Map<string, string>()

const labelHtmlOf = (data: TocNodeData): string => {
  const html = typeof data.labelHtml === 'string' ? data.labelHtml : ''
  if (!html) return escapeHtml(plainLabel(data))
  const cached = sanitizedLabelCache.get(html)
  if (cached !== undefined) return cached
  const sanitized = sanitize(html, TOC_DOMPURIFY_CONFIG)
  if (sanitizedLabelCache.size >= MAX_SANITIZED_LABEL_CACHE) {
    const oldest = sanitizedLabelCache.keys().next().value
    if (oldest !== undefined) sanitizedLabelCache.delete(oldest)
  }
  sanitizedLabelCache.set(html, sanitized)
  return sanitized
}

const { toc, currentFile } = storeToRefs(editorStore)
const { wordWrapInToc } = storeToRefs(preferencesStore)
const partial = computed(() => usesMarkdownViewport(currentFile.value) && currentFile.value?.bufferedViewportPartial !== false)
const buffered = computed(() => {
  const status = editorStore.bufferedOutline
  return status?.fileId === currentFile.value?.id ? status : undefined
})
const items = computed(() => {
  if (partial.value) return buffered.value?.items
  const headings = editorStore.listToc
  return headings.length >= VIRTUAL_OUTLINE_MIN_ITEMS ? headings.map(outlineItemForDisplay) : headings
})
const activeOutlineSlug = computed(() => {
  const slug = editorStore.activeHeadingSlug
  if (partial.value || !slug) return slug
  const item = editorStore.listToc.find(item => item.slug === slug)
  return item ? outlineItemId(item) ?? null : null
})
const outlineCount = computed(() => {
  void buffered.value?.scannedPages
  return items.value?.length ?? 0
})
const hasHeadings = computed(() => outlineCount.value > 0)
const scanning = computed(() => partial.value && !buffered.value?.failed &&
  (!buffered.value || buffered.value.scannedPages < buffered.value.pageCount))
const useVirtual = computed(() => partial.value || outlineCount.value >= VIRTUAL_OUTLINE_MIN_ITEMS)
type OutlineModel = { rows: OutlineRows; items?: readonly OutlineItem[]; projection?: number }
const ordinaryModel: OutlineModel = { rows: new OutlineRows() }
const bufferedModels = new Map<string, OutlineModel>()
const virtualModel = computed(() => {
  void outlineCount.value
  const status = partial.value ? buffered.value : undefined
  const change = status?.change
  const nextItems = items.value
  const model = status ? bufferedModels.get(status.fileId) ?? { rows: new OutlineRows() } : ordinaryModel
  if (model.items !== nextItems) {
    if (nextItems && change && model.projection === change.previousProjection &&
      (change.labelsUnchanged || model.rows.canReplaceItems(change.start, change.previousEnd, change.count, nextItems))) {
      if (!change.labelsUnchanged) model.rows.replaceItems(change.start, change.previousEnd, nextItems)
    } else if (!nextItems || !model.rows.matches(nextItems)) model.rows = new OutlineRows()
    model.items = nextItems
  }
  model.projection = status?.projection
  if (nextItems && useVirtual.value) model.rows.append(nextItems)
  if (status) bufferedModels.set(status.fileId, model)
  return model.rows
})
const scrollPositions = new Map<string, OutlineScrollPosition>()
function rememberPosition(position: OutlineScrollPosition): void {
  if (currentFile.value) scrollPositions.set(currentFile.value.id, position)
}
watch(() => editorStore.tabs.map(tab => tab.id), ids => {
  for (const id of scrollPositions.keys()) {
    if (!ids.includes(id)) scrollPositions.delete(id)
  }
  for (const id of bufferedModels.keys()) {
    if (!ids.includes(id)) bufferedModels.delete(id)
  }
})

// Stable per-node key so el-tree preserves the user's expand/collapse state
// across content edits (#3028) and tab switches (#3791). See deriveKeyedToc.
const keyedToc = computed<KeyedTocNode[]>(() => useVirtual.value ? [] : deriveKeyedToc(toc.value))

let drag: { session: OutlineMoveSession; source: number; fileId: string; sourceMode: boolean; toc: typeof toc.value } | undefined
const dropMark = ref<{ key: string; side: DropSide }>()

function dragRow(event: DragEvent) {
  const row = event.target instanceof Element ? event.target.closest('.el-tree-node__content') : null
  const data = row?.querySelector<HTMLElement>('[data-toc-key]')?.dataset
  const key = data?.tocKey
  if (row && key && data?.outlineIndex !== undefined) return { row, key, index: Number(data.outlineIndex) }
  const node = key ? tocTreeRef.value?.getNode(key) : undefined
  if (!row || !node || !key) return
  const index = editorStore.listToc.findIndex(item => outlineItemId(item) === node.data.slug)
  if (index >= 0) return { row, key, index }
}

function finishDrag() {
  drag = undefined
  dropMark.value = undefined
}

function startDrag(event: DragEvent) {
  finishDrag()
  const target = dragRow(event)
  const file = currentFile.value
  if (!target || !file || file.readOnly || !event.dataTransfer) return
  bus.emit('begin-outline-move', (session: OutlineMoveSession) => {
    drag = { session, source: target.index, fileId: file.id, sourceMode: preferencesStore.isSourceMode, toc: toc.value }
  })
  if (!drag) {
    event.preventDefault()
    return
  }
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-autumnmark-section', target.key)
}

function dropTarget(event: DragEvent) {
  if (!drag || drag.fileId !== currentFile.value?.id || currentFile.value.readOnly ||
      drag.sourceMode !== preferencesStore.isSourceMode || drag.toc !== toc.value) return
  const target = dragRow(event)
  if (!target) return
  const rect = target.row.getBoundingClientRect()
  const side = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  const cuts = sectionCuts(drag.session, drag.source, target.index, side)
  if (cuts) return { key: target.key, side, cuts } as const
}

function dragOver(event: DragEvent) {
  if (!drag) return
  event.preventDefault()
  event.stopPropagation()
  const target = dropTarget(event)
  dropMark.value = target
  if (event.dataTransfer) event.dataTransfer.dropEffect = target ? 'move' : 'none'
}

function leaveDrag(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node && (event.currentTarget as Element).contains(event.relatedTarget))) {
    dropMark.value = undefined
  }
}

function dropSection(event: DragEvent) {
  if (!drag) return
  event.preventDefault()
  event.stopPropagation()
  const target = dropTarget(event)
  const { session } = drag
  finishDrag()
  if (target) session.apply(target.cuts)
}

const collapsedKeys = computed(() => new Set(currentFile.value?.tocCollapsedKeys ?? []))
const collapsedByDefault = '*'
const defaultCollapsed = computed(() => collapsedKeys.value.has(collapsedByDefault))
const isCollapsed = (key: string): boolean => collapsedKeys.value.has(key) !== defaultCollapsed.value
let restoringTree = false
watch(() => currentFile.value?.id, () => {
  modePosition = undefined
  preserveOutlinePosition.value = false
})

// Both trees use the same heading keys. The virtual row starts 4px above its content.
const virtualRowPadding = 4
function treeContents(tree: HTMLElement): HTMLElement[] {
  return Array.from(tree.querySelectorAll<HTMLElement>('.el-tree-node__content'))
}

watch([() => preferencesStore.isSourceMode, () => currentFile.value?.id], ([, id], [, previousId]) => {
  if (!id || id !== previousId || props.visible === false) return
  const tree = tocTreeRef.value?.$el as HTMLElement | undefined
  if (tree) {
    const top = tree.getBoundingClientRect().top
    const row = treeContents(tree).find(element => element.getBoundingClientRect().bottom + virtualRowPadding > top && element.offsetHeight)
    const key = row?.querySelector<HTMLElement>('[data-toc-key]')?.dataset.tocKey
    if (row && key) rememberPosition({ key, inset: top - row.getBoundingClientRect().top + virtualRowPadding })
  }
  modePosition = scrollPositions.get(id)
  preserveOutlinePosition.value = true
}, { flush: 'sync' })

function restoreModePosition(tree: HTMLElement): void {
  const position = modePosition
  if (!position) return
  const row = treeContents(tree).find(element =>
    element.querySelector<HTMLElement>('[data-toc-key]')?.dataset.tocKey === position.key)
  if (!row?.offsetHeight) return
  tree.scrollTop += row.getBoundingClientRect().top - tree.getBoundingClientRect().top + position.inset - virtualRowPadding
}

function setCollapsed(key: string, collapsed: boolean): void {
  if (!currentFile.value) return
  const next = new Set(collapsedKeys.value)
  if (collapsed !== defaultCollapsed.value) next.add(key)
  else next.delete(key)
  currentFile.value.tocCollapsedKeys = [...next]
  documentViewChanged()
}

const onCollapse = (data: { key?: string }): void => {
  if (restoringTree || !currentFile.value || !data.key) return
  setCollapsed(data.key, true)
}

const onExpand = (data: { key?: string }): void => {
  if (restoringTree || !currentFile.value || !data.key) return
  setCollapsed(data.key, false)
}

const branchKeys = computed(() => {
  const keys: string[] = []
  const visit = (nodes: KeyedTocNode[]): void => {
    for (const node of nodes) {
      if (node.children.length) keys.push(node.key)
      visit(node.children)
    }
  }
  visit(keyedToc.value)
  return keys
})
const canToggleAll = computed(() => {
  void outlineCount.value
  return useVirtual.value ? virtualModel.value.hasBranches : branchKeys.value.length > 0
})
const allCollapsed = computed(() => {
  void outlineCount.value
  return useVirtual.value
    ? virtualModel.value.rootBranches.every(row => isCollapsed(row.key))
    : keyedToc.value.every(node => !node.children.length || isCollapsed(node.key))
})
const setAllExpanded = (expanded: boolean): void => {
  if (!currentFile.value || !canToggleAll.value) return
  currentFile.value.tocCollapsedKeys = expanded ? [] : useVirtual.value ? [collapsedByDefault] : [...branchKeys.value]
  documentViewChanged()
}
const toggleAll = (): void => setAllExpanded(allCollapsed.value)

defineExpose({ hasHeadings, canToggleAll, allCollapsed, setAllExpanded, toggleAll })

// Hidden descendants keep their own state, without expanding their ancestors.
const expandedKeys = computed<string[]>(() => {
  const keys: string[] = []
  const walk = (nodes: KeyedTocNode[]): void => {
    for (const node of nodes) {
      if (!isCollapsed(node.key)) keys.push(node.key)
      walk(node.children)
    }
  }
  walk(keyedToc.value)
  return keys
})

let restoreTreeFrame: number | null = null
const cancelRestoreTreeFrame = (): void => {
  if (restoreTreeFrame !== null) {
    cancelAnimationFrame(restoreTreeFrame)
    restoreTreeFrame = null
  }
}

watch([() => props.visible, () => currentFile.value?.id, keyedToc, collapsedKeys], () => {
  cancelRestoreTreeFrame()
  if (props.visible === false) return
  const tabId = currentFile.value?.id
  const nodes = keyedToc.value
  const apply = () => {
    restoreTreeFrame = null
    if (props.visible === false || tabId !== currentFile.value?.id || nodes !== keyedToc.value) return
    const tree = tocTreeRef.value
    if (!tree) return

    // default-expanded-keys only expands nodes; a rebuilt tree also needs collapses.
    const restore = (items: KeyedTocNode[]): void => {
      for (const item of items) {
        const node = tree.getNode(item.key)
        if (node) {
          const expanded = !isCollapsed(item.key)
          if (node.expanded !== expanded) {
            if (expanded) node.expand(undefined, false)
            else node.collapse()
          }
        }
        restore(item.children)
      }
    }
    restoringTree = true
    try {
      restore(nodes)
      restoreModePosition(tree.$el as HTMLElement)
    } finally {
      restoringTree = false
    }
  }
  if (typeof requestAnimationFrame === 'function') {
    restoreTreeFrame = requestAnimationFrame(apply)
  } else {
    void nextTick(apply)
  }
}, { flush: 'post', immediate: true })

onBeforeUnmount(() => {
  cancelRestoreTreeFrame()
})

const activeNodeKey = computed<string>(() => {
  const slug = activeOutlineSlug.value
  if (typeof slug !== 'string') return ''
  const findKey = (nodes: KeyedTocNode[]): string => {
    for (const node of nodes) {
      if (node.slug === slug) return node.key
      const found = findKey(node.children)
      if (found) return found
    }
    return ''
  }
  return findKey(keyedToc.value)
})

const isTocHidden = (): boolean => props.visible === false

// The current-node-key prop also expands ancestors, so synchronize only through
// the setter to preserve user-collapsed sections during heading changes.
const revealActiveHeading = async(): Promise<void> => {
  if (isTocHidden()) return
  await nextTick()
  if (isTocHidden()) return
  const tree = tocTreeRef.value
  tree?.setCurrentKey(activeNodeKey.value || undefined, false)
  if (!tree) return
  const treeElement = tree.$el as HTMLElement
  let node = activeNodeKey.value ? tree.getNode(activeNodeKey.value) : null
  for (let ancestor = node?.parent; ancestor?.level; ancestor = ancestor.parent) {
    if (!ancestor.expanded) node = ancestor
  }
  if (!node) return
  tree.setCurrentKey(node.key, false)
  if (preserveOutlinePosition.value) return
  const label = Array.from(treeElement.querySelectorAll<HTMLElement>('[data-toc-key]'))
    .find(element => element.dataset.tocKey === node.key)
  if (!label) return
  const bounds = label.getBoundingClientRect()
  const viewport = treeElement.getBoundingClientRect()
  if (bounds.top < viewport.top) treeElement.scrollTop += bounds.top - viewport.top - 8
  else if (bounds.bottom > viewport.bottom) treeElement.scrollTop += bounds.bottom - viewport.bottom + 8
}
watch([activeNodeKey, () => props.visible, keyedToc, expandedKeys], revealActiveHeading, { flush: 'post' })

const handleClick = (data: { slug?: unknown }): void => {
  if (typeof data.slug !== 'string' || !data.slug) return
  const slug = partial.value ? data.slug : editorStore.listToc.find(item => outlineItemId(item) === data.slug)?.slug
  if (!slug) return
  preserveOutlinePosition.value = true
  bus.emit('scroll-to-header', slug)
}
</script>

<style>
.side-bar-toc {
  height: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.outline-empty {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 48px 0 0;
  padding: 24px 12px;
  font-size: 13px;
  text-align: center;
  color: var(--sideBarColor);
}

.outline-empty-hint {
  font-size: 12px;
  line-height: 1.6;
}

.outline-progress {
  margin: 4px 10px;
  color: var(--sideBarColor);
  font-size: 12px;
}

.side-bar-toc .el-tree-node:not(.virtual-outline-row) {
  margin-top: 8px;
}

.side-bar-toc .el-tree {
  background: transparent;
  color: var(--sideBarColor);
  flex: 1;
  min-height: 0;
  scrollbar-width: none;
}

.side-bar-toc .el-tree::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

/* The scoped slot replaced Element Plus's `<el-text truncated>` label, so its
   truncation is re-declared here. `color: inherit` overrides the gray that
   `el-text` imposed, which beat the themed color from `.el-tree` (#5094). */
.side-bar-toc .el-tree-node__label {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  color: inherit;
  align-self: center;
  overflow-wrap: break-word;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.side-bar-toc .el-tree-node__expand-icon {
  color: var(--sideBarIconColor);
}

.side-bar-toc .el-tree-node:focus > .el-tree-node__content {
  background-color: var(--sideBarItemHoverBgColor);
}

.side-bar-toc .el-tree-node__content:hover {
  background: var(--sideBarItemHoverBgColor);
}

/* Element Plus paints `.is-current` from a selector carrying
   `.el-tree--highlight-current`, so overriding it needs that class too. */
.side-bar-toc .el-tree--highlight-current .el-tree-node.is-current > .el-tree-node__content {
  background-color: var(--sideBarItemHoverBgColor);
  color: var(--themeColor);
}

.side-bar-toc > li {
  font-size: 14px;
  margin-bottom: 15px;
  cursor: pointer;
}
.side-bar-toc-overflow .el-tree {
  overflow: auto;
}
.side-bar-toc-wordwrap .el-tree {
  overflow-x: hidden;
  overflow-y: auto;
}

.side-bar-toc-wordwrap .el-tree-node__content {
  white-space: normal;
  height: auto;
  min-height: 26px;
}

.side-bar-toc-wordwrap .el-tree-node__content .el-tree-node__label {
  white-space: normal;
  text-overflow: clip;
  overflow: visible;
}

.side-bar-toc .el-tree-node__label strong {
  font-weight: 700;
}

.side-bar-toc .el-tree-node__label[draggable="true"] {
  flex: 1;
  cursor: grab;
}
.side-bar-toc .el-tree-node__content:has(.toc-drop-before) {
  box-shadow: inset 0 2px var(--themeColor);
}
.side-bar-toc .el-tree-node__content:has(.toc-drop-after) {
  box-shadow: inset 0 -2px var(--themeColor);
}

.side-bar-toc .el-tree-node__label em {
  font-style: italic;
}

.side-bar-toc .el-tree-node__label del {
  opacity: 0.65;
  text-decoration: line-through;
}

.side-bar-toc .el-tree-node__label mark {
  padding: 0 2px;
  color: inherit;
  background: var(--highlightColor);
  border-radius: 2px;
}

.side-bar-toc .el-tree-node__label code {
  padding: 0 3px;
  font-family: 'DejaVu Sans Mono', 'Source Code Pro', 'Droid Sans Mono', Consolas, monospace;
  font-size: 0.9em;
  color: var(--codeBlockColor);
  background: var(--codeBgColor);
  border-radius: 3px;
  /* Prism sets `white-space: normal` on every non-`pre` code element, which
     overrides the label's nowrap setting and makes the row overflow. */
  white-space: inherit;
}

.side-bar-toc .el-tree-node__label sup,
.side-bar-toc .el-tree-node__label sub {
  /* Keeps a raised superscript from growing the row. */
  line-height: 0;
}
</style>
