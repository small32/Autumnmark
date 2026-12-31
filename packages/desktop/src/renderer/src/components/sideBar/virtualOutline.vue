<template>
  <div
    ref="scroller"
    class="el-tree el-tree--highlight-current virtual-outline"
    role="tree"
    tabindex="0"
    :aria-label="label"
    :aria-activedescendant="mountedRows.some(row => row.key === focused) ? focusedId : undefined"
    @scroll.passive="onScroll"
    @wheel.passive="clearReveal"
    @pointerdown="clearReveal"
    @keydown="onKeydown"
  >
    <div
      class="virtual-outline-space"
      :style="{ height: physicalHeight + 'px' }"
    >
      <div
        v-for="(row, index) in mountedRows"
        :id="`outline-item-${row.index}`"
        :key="row.key"
        class="el-tree-node virtual-outline-row"
        :class="{ 'is-current': row.key === current?.key, 'virtual-outline-focused': row.key === focused }"
        :style="{ top: scrollTop + heights.offset(first + index) - logicalTop + 'px' }"
        :data-visible-index="first + index"
        role="treeitem"
        :aria-label="titleOf(row).content"
        :aria-level="row.depth"
        :aria-selected="row.key === current?.key"
        :aria-expanded="row.end > row.index + 1 ? !collapsed(row.key) : undefined"
      >
        <div
          class="el-tree-node__content"
          :style="{ paddingInlineStart: (row.depth - 1) * 10 + 'px' }"
          @click="select(row)"
        >
          <button
            v-if="row.end > row.index + 1"
            class="virtual-outline-toggle"
            type="button"
            tabindex="-1"
            aria-hidden="true"
            @click.stop="toggle(row.key)"
          >
            <arrow-right
              class="el-tree-node__expand-icon"
              :class="{ expanded: !collapsed(row.key) }"
            />
          </button>
          <span
            v-else
            class="virtual-outline-toggle"
            aria-hidden="true"
          />
          <slot
            :row="row"
            :title="titleOf(row)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowRight } from '@element-plus/icons-vue'
import { OutlineHeights, type OutlineRow, type OutlineRows } from '@/util/virtualOutline'
import type { BufferedOutlineStatus } from '@shared/bufferedOutline'

export interface OutlineScrollPosition {
  key: string
  inset: number
}

const props = defineProps<{
  model: OutlineRows
  count: number
  revision?: number
  liveTitles?: BufferedOutlineStatus['liveTitles']
  wrap: boolean
  filtered: boolean
  collapsed(key: string): boolean
  active: string | null
  follow: boolean
  label: string
  position?: OutlineScrollPosition
}>()
const emit = defineEmits<{
  select: [row: OutlineRow]
  toggle: [key: string]
  position: [position: OutlineScrollPosition]
}>()

const titleOf = ({ item }: OutlineRow) => (item.slug && props.liveTitles?.get(item.slug)) || item

const rowHeight = 34
const scrollHeightLimit = 8_000_000
const scroller = ref<HTMLElement>()
const scrollTop = ref(0)
const viewportHeight = ref(0)
const focused = ref('')
const measureRevision = ref(0)
const resetMeasurements = ref(0)
const visible = computed(() => {
  void props.count
  return props.filtered ? props.model.visible(props.collapsed) : props.model.rows
})
const heights = computed(() => {
  void resetMeasurements.value
  return new OutlineHeights(props.filtered ? visible.value.length : props.count, rowHeight)
})
const totalHeight = computed(() => {
  void measureRevision.value
  return heights.value.offset(heights.value.count)
})
const physicalHeight = computed(() => Math.min(scrollHeightLimit, totalHeight.value))
const scale = computed(() => Math.max(1, (totalHeight.value - viewportHeight.value) /
  Math.max(1, physicalHeight.value - viewportHeight.value)))
const logicalTop = computed(() => scrollTop.value * scale.value)
const first = computed(() => {
  void measureRevision.value
  return heights.value.indexAt(Math.max(0, logicalTop.value - viewportHeight.value))
})
const mountedRows = computed(() => {
  void measureRevision.value
  void props.revision
  const last = heights.value.indexAt(logicalTop.value + 2 * Math.max(viewportHeight.value, 250))
  return visible.value.slice(first.value, last + 1)
})
const focusedId = computed(() => `outline-item-${mountedRows.value.find(row => row.key === focused.value)?.index}`)
const current = computed(() => {
  void props.revision
  const { bySlug, rows } = props.model
  const index = props.active ? bySlug.get(props.active) : undefined
  if (index === undefined) return
  let target = rows[index]
  for (let parent = target.parent; parent >= 0; parent = rows[parent].parent) {
    if (props.collapsed(rows[parent].key)) target = rows[parent]
  }
  return target
})

let observer: ResizeObserver | undefined
let width = 0
let topRow = props.position
let restoring = !!topRow
let revealKey: string | undefined

function clearReveal(): void {
  revealKey = undefined
}

function visibleIndex(index: number): number {
  const rows = visible.value
  let first = 0
  let last = rows.length
  while (first < last) {
    const middle = Math.floor((first + last) / 2)
    if (rows[middle].index < index) first = middle + 1
    else last = middle
  }
  return rows[first]?.index === index ? first : -1
}

function moveTo(offset: number): void {
  const element = scroller.value
  if (!element) return
  element.scrollTop = offset / scale.value
  scrollTop.value = element.scrollTop
}

function onScroll(): void {
  scrollTop.value = scroller.value?.scrollTop ?? 0
  if (restoring) return
  const index = heights.value.indexAt(logicalTop.value)
  const row = visible.value[index]
  if (!row) return
  topRow = { key: row.key, inset: logicalTop.value - heights.value.offset(index) }
  emit('position', topRow)
}

function restoreTop(): void {
  if (revealKey) {
    const index = visibleIndex(props.model.byKey.get(revealKey) ?? -1)
    if (index >= 0) {
      revealIndex(index)
      return
    }
    clearReveal()
  }
  if (!topRow) return
  const { key, inset } = topRow
  const index = visibleIndex(props.model.byKey.get(key) ?? -1)
  if (index < 0) return
  restoring = false
  const top = heights.value.offset(index)
  moveTo(top + Math.min(inset, heights.value.offset(index + 1) - top - 1))
}

function reveal(row: OutlineRow): void {
  const index = visibleIndex(row.index)
  if (index < 0) return
  revealKey = row.key
  revealIndex(index)
}

function revealIndex(index: number): void {
  restoring = false
  const top = heights.value.offset(index)
  const bottom = heights.value.offset(index + 1)
  if (top < logicalTop.value) moveTo(top)
  else if (bottom > logicalTop.value + viewportHeight.value) moveTo(bottom - viewportHeight.value)
}

function select(row: OutlineRow): void {
  focused.value = row.key
  emit('select', row)
}

function toggle(key: string): void {
  restoring = false
  emit('toggle', key)
}

function onKeydown(event: KeyboardEvent): void {
  const rows = visible.value
  const index = visibleIndex(props.model.byKey.get(focused.value) ?? -1)
  const row = rows[Math.max(index, 0)]
  if (!row) return
  let target: OutlineRow | undefined
  switch (event.key) {
    case 'ArrowDown':
      target = rows[Math.min(index + 1, rows.length - 1)]
      break
    case 'ArrowUp':
      target = rows[Math.max(index - 1, 0)]
      break
    case 'Home':
      target = rows[0]
      break
    case 'End':
      target = rows.at(-1)
      break
    case 'ArrowRight':
      if (row.end > row.index + 1 && props.collapsed(row.key)) toggle(row.key)
      else if (row.end > row.index + 1) target = rows[Math.max(0, index) + 1]
      break
    case 'ArrowLeft':
      if (row.end > row.index + 1 && !props.collapsed(row.key)) toggle(row.key)
      else target = props.model.rows[row.parent]
      break
    case ' ':
    case 'Enter':
      select(row)
      break
    default:
      clearReveal()
      return
  }
  event.preventDefault()
  if (target) {
    focused.value = target.key
    reveal(target)
  }
}

let measurements = heights.value
function observeRows(): void {
  observer?.disconnect()
  if (!scroller.value) return
  observer?.observe(scroller.value)
  if (props.wrap) {
    for (const row of scroller.value.querySelectorAll<HTMLElement>('[data-visible-index]')) observer?.observe(row)
  }
}

onMounted(() => {
  observer = new ResizeObserver(entries => {
    if (!scroller.value) return
    let changed = false
    if (measurements !== heights.value) measurements = heights.value
    for (const entry of entries) {
      if (entry.target === scroller.value) {
        viewportHeight.value = scroller.value.clientHeight
        const nextWidth = scroller.value.clientWidth
        if (props.wrap && width && nextWidth !== width) {
          resetMeasurements.value++
          measurements = heights.value
        }
        width = nextWidth
      } else if (props.wrap) {
        const index = Number((entry.target as HTMLElement).dataset.visibleIndex)
        const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height
        if (index < visible.value.length) {
          const resized = measurements.set(index, height)
          changed ||= resized
        }
      }
    }
    if (changed) {
      const anchor = topRow
      measureRevision.value++
      void nextTick(() => {
        // Row wrapping can grow the scroll range after the keyboard reveal was clamped by the DOM.
        if (revealKey || topRow === anchor) restoreTop()
      })
    }
  })
  observeRows()
  restoreTop()
})
onBeforeUnmount(() => observer?.disconnect())

watch(mountedRows, observeRows, { flush: 'post' })
watch(() => props.wrap, () => { resetMeasurements.value++ }, { flush: 'sync' })
watch(heights, () => {
  restoreTop()
  observeRows()
}, { flush: 'post' })
watch([current, () => props.follow], ([row, follow]) => {
  if (!follow) clearReveal()
  else if (row && !restoring) reveal(row)
}, { flush: 'post' })
</script>

<style>
.side-bar-toc .virtual-outline {
  overflow: auto;
  overflow-anchor: none;
  scrollbar-width: thin;
}

.virtual-outline-space {
  position: relative;
  overflow: clip;
}

.side-bar-toc .virtual-outline-row {
  position: absolute;
  inset-inline: 0;
  margin: 0;
  padding-block: 4px;
}

.virtual-outline-row .el-tree-node__content {
  cursor: pointer;
  height: 26px;
}

.virtual-outline-focused .el-tree-node__content {
  outline: 1px solid var(--focusColor);
  outline-offset: -1px;
}

.virtual-outline-toggle {
  display: grid;
  place-items: center;
  flex: 0 0 24px;
  height: 24px;
  background: transparent;
  border: 0;
  padding: 0;
  color: inherit;
  cursor: inherit;
}

.virtual-outline-toggle .el-tree-node__expand-icon {
  width: 12px;
  height: 12px;
  padding: 0;
}
</style>
