interface TabPress {
  paneId: string
  id: string
  work: AbortController
  listeners: AbortController
}

// A mouse press is speculative until the browser dispatches click. The selected
// document then owns the work, independently of subsequent pointer gestures.
let press: TabPress | undefined
let canceledTab: string | undefined

export const hasTabPress = (paneId: string, id?: string): boolean =>
  press?.paneId === paneId && (id === undefined || press.id === id)

export const shouldIgnoreTabClick = (event: MouseEvent, id: string): boolean => canceledTab === id && event.detail > 0

export function claimTabPress(): void {
  press?.listeners.abort()
  press = undefined
}

export function cancelTabPress(): void {
  if (!press) return
  const { work } = press
  canceledTab = press.id
  claimTabPress()
  work.abort()
}

export function startTabPress(
  event: PointerEvent, paneId: string, id: string, prepare: (signal: AbortSignal) => void
): void {
  cancelTabPress()
  canceledTab = undefined
  if (event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0 ||
    (event.target instanceof Element && event.target.closest('button'))) return

  const current = { paneId, id, work: new AbortController(), listeners: new AbortController() }
  press = current
  const options = { capture: true, signal: current.listeners.signal }
  window.addEventListener('pointerup', up => {
    if (up.pointerId !== event.pointerId) return
    // Releasing outside the original tab can leave us without a click.
    setTimeout(() => {
      if (press === current) cancelTabPress()
    }, 0)
  }, options)
  window.addEventListener('pointercancel', cancel => {
    if (cancel.pointerId === event.pointerId) cancelTabPress()
  }, options)
  window.addEventListener('keydown', key => {
    if (key.key === 'Escape') cancelTabPress()
  }, options)
  window.addEventListener('blur', cancelTabPress, { signal: current.listeners.signal })
  prepare(current.work.signal)
}
