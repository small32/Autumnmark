import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'

const MIN_PANE_WIDTH = 220
const DIVIDER_WIDTH = 1

interface ActiveResize {
  pointerId: number
  handle: HTMLElement
  previousX: number
  leftRatio: number
}

export function useSplitResize(
  container: Ref<HTMLElement | null>,
  enabled: Readonly<Ref<boolean>>,
  sourceOnRight: () => boolean
) {
  const preferredSourceRatio = ref(0.5)
  const availableWidth = ref(0)
  const resizing = ref(false)
  const minPaneRatio = computed(() => Math.min(1 / 3, MIN_PANE_WIDTH / Math.max(availableWidth.value, 1)))
  const clampRatio = (ratio: number) => Math.max(minPaneRatio.value, Math.min(1 - minPaneRatio.value, ratio))
  const sourceRatio = computed(() => clampRatio(preferredSourceRatio.value))
  const leftRatio = computed(() => sourceOnRight() ? 1 - sourceRatio.value : sourceRatio.value)
  let drag: ActiveResize | undefined
  let frame: number | undefined

  function setWidth(width: number) {
    availableWidth.value = Math.max(0, width - DIVIDER_WIDTH)
  }

  function setLeftRatio(ratio: number) {
    const clamped = clampRatio(ratio)
    preferredSourceRatio.value = sourceOnRight() ? 1 - clamped : clamped
  }

  function flushResize() {
    frame = undefined
    if (drag) setLeftRatio(drag.leftRatio)
  }

  function stopResize() {
    const active = drag
    if (!active) return
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      flushResize()
    }
    drag = undefined
    resizing.value = false
    if (active.handle.hasPointerCapture(active.pointerId)) active.handle.releasePointerCapture(active.pointerId)
  }

  function startResize(event: PointerEvent) {
    const handle = event.currentTarget
    if (drag || event.button !== 0 || !event.isPrimary || !(handle instanceof HTMLElement) || !container.value) return
    setWidth(container.value.getBoundingClientRect().width)
    if (!availableWidth.value) return
    drag = { pointerId: event.pointerId, handle, previousX: event.clientX, leftRatio: leftRatio.value }
    resizing.value = true
    handle.setPointerCapture(event.pointerId)
    handle.focus({ preventScroll: true })
    event.preventDefault()
  }

  function moveResize(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId || !availableWidth.value) return
    const delta = event.clientX - drag.previousX
    if (delta === 0) return
    drag.previousX = event.clientX
    // Reversing direction at a width limit should move the divider immediately.
    drag.leftRatio = clampRatio(drag.leftRatio + delta / availableWidth.value)
    frame ??= requestAnimationFrame(flushResize)
  }

  function endResize(event: PointerEvent) {
    if (event.pointerId === drag?.pointerId) stopResize()
  }

  function resizeWithKeyboard(event: KeyboardEvent) {
    if (!availableWidth.value) return
    const step = (event.shiftKey ? 48 : 12) / availableWidth.value
    switch (event.key) {
      case 'ArrowLeft':
        setLeftRatio(leftRatio.value - step)
        break
      case 'ArrowRight':
        setLeftRatio(leftRatio.value + step)
        break
      case 'Home':
        setLeftRatio(minPaneRatio.value)
        break
      case 'End':
        setLeftRatio(1 - minPaneRatio.value)
        break
    }
  }

  watch([container, enabled], ([element, active], _, onCleanup) => {
    if (!element || !active) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    setWidth(element.getBoundingClientRect().width)
    onCleanup(() => {
      observer.disconnect()
      stopResize()
    })
  }, { flush: 'post' })
  onScopeDispose(stopResize)

  return { sourceRatio, leftRatio, minPaneRatio, resizing, startResize, moveResize, endResize, resizeWithKeyboard }
}
