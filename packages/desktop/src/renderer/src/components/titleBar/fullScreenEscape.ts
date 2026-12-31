const hasOpenOverlay = (): boolean => {
  const overlays = document.querySelectorAll(
    'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], :popover-open, ' +
    '.application-menubar [aria-expanded="true"], .search-bar:not(.search-bar-slide-leave-active), .mu-float-wrapper'
  )
  return Array.from(overlays).some(element => {
    // Muya parks closed tools offscreen. Other panels can be offscreen while opening.
    if (element.classList.contains('mu-float-wrapper')) return element.getBoundingClientRect().bottom > 0
    return element.checkVisibility({ visibilityProperty: true })
  })
}

export const listenForFullScreenEscape = (exit: () => void): (() => void) => {
  // Some overlays disappear during keydown, while document search waits for keyup.
  // Check before either can close and let the focused control consume the key first.
  let reserved = false
  const capture = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    reserved = event.repeat || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      (event.target instanceof Element && !!event.target.closest('.tree-wrapper input')) ||
      hasOpenOverlay()
  }
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || reserved || event.defaultPrevented) return
    event.preventDefault()
    exit()
  }
  window.addEventListener('keydown', capture, true)
  window.addEventListener('keydown', onKeydown)
  return () => {
    window.removeEventListener('keydown', capture, true)
    window.removeEventListener('keydown', onKeydown)
  }
}
