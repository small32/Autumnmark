import type * as CodeMirror from '@/codeMirror'

export interface SourceScrollView {
  container: HTMLElement
  editor: Pick<CodeMirror.Editor,
    'getWrapperElement' | 'getScrollInfo' | 'heightAtLine' | 'posFromIndex' | 'scrollTo' |
    'getCursor' | 'indexFromPos' | 'cursorCoords' | 'hasFocus' | 'on' | 'off'>
  virtual: boolean
  subscribeToCaretClicks?(notify: () => void): () => void
}

export interface SplitPreviewPosition {
  top: number
  spaceBefore: number
  spaceAfter: number
}

export interface SplitPreviewAnchor {
  block: HTMLElement
  top: number
}

interface InitialPreviewPosition {
  position: SplitPreviewPosition
  resolveTop?: () => number | null
}

interface ScrollAnchor {
  offset: number
  line: number
  block: HTMLElement
}

type Pane = 'source' | 'preview'

const caretBlockAttribute = 'data-split-caret-block'
const documentTop = (pane: HTMLElement) => pane.getBoundingClientRect().top + pane.clientTop - pane.scrollTop

export function isSourceCaretClick(event: MouseEvent): boolean {
  const target = event.target
  return event.button === 0 && target instanceof Element &&
    !!target.closest('.CodeMirror-lines') && !target.closest('button')
}

export function synchronizeSplitScroll(
  source: SourceScrollView,
  preview: HTMLElement,
  canSync: () => boolean,
  options: { initialPosition?: InitialPreviewPosition; onPositioned?: () => void } = {}
) {
  const panes = { source: source.container, preview }
  const sourceWrapper = source.editor.getWrapperElement()
  const observedTop = { source: panes.source.scrollTop, preview: preview.scrollTop }
  const applied: Partial<Record<Pane, number>> = {}
  let leader: Pane | 'caret' | undefined = 'source'
  let pendingCaret = false
  let followSourceEnd = false
  let frame: number | undefined
  let page: HTMLElement | undefined
  let offsets: ReadonlyArray<number | null> = []
  let sourceLines: readonly number[] | undefined
  let anchors: ScrollAnchor[] = []
  let visibleAnchors: ScrollAnchor[] = []
  let rebuildAnchors = true
  let caretChanged = true
  let activeCaretBlock: HTMLElement | undefined
  let caretSpaceBefore = 0
  let caretSpaceAfter = 0
  let initialPosition = options.initialPosition
  let onPositioned = options.onPositioned

  function movePane(pane: Pane, top: number) {
    const target = panes[pane]
    const previous = target.scrollTop
    if (Math.abs(top - previous) < 1) return
    if (pane === 'source' && source.virtual) source.editor.scrollTo(null, top)
    else target.scrollTop = top
    if (target.scrollTop !== previous) applied[pane] = target.scrollTop
  }

  function setCaretSpace(before: number, after: number) {
    if (before === caretSpaceBefore && after === caretSpaceAfter) return
    caretSpaceBefore = before
    caretSpaceAfter = after
    preview.style.setProperty('--split-preview-caret-before', `${before}px`)
    preview.style.setProperty('--split-preview-caret-after', `${after}px`)
  }

  function updateCaretBlock() {
    const caretOffset = source.editor.indexFromPos(source.editor.getCursor('head'))
    let first = 0
    let end = anchors.length
    while (first < end) {
      const middle = Math.floor((first + end) / 2)
      if (anchors[middle].offset <= caretOffset) first = middle + 1
      else end = middle
    }
    const block = anchors[first - 1]?.block
    if (block === activeCaretBlock) return
    activeCaretBlock?.removeAttribute(caretBlockAttribute)
    block?.setAttribute(caretBlockAttribute, '')
    activeCaretBlock = block
  }

  function alignCaretBlock(root: HTMLElement) {
    if (!activeCaretBlock || !source.editor.hasFocus()) return
    const caret = source.editor.getCursor('head')
    const sourceTop = panes.source.getBoundingClientRect().top + panes.source.clientTop
    const sourceHeight = source.virtual ? source.editor.getScrollInfo().clientHeight : panes.source.clientHeight
    const caretBounds = source.editor.cursorCoords(caret, 'window')
    // A source viewport moved by the preview can leave its caret on a distant line.
    if (sourceHeight <= 0 || caretBounds.bottom <= sourceTop || caretBounds.top >= sourceTop + sourceHeight) return

    const bounds = activeCaretBlock.getBoundingClientRect()
    if (bounds.height === 0) return

    const progress = Math.max(0, (caretBounds.top - sourceTop) / sourceHeight)
    const previewHeight = preview.clientHeight
    if (previewHeight <= 0) return
    const targetY = bounds.height <= previewHeight
      ? Math.min(progress * previewHeight, previewHeight - bounds.height)
      : progress * previewHeight
    const previewOrigin = documentTop(preview) + caretSpaceBefore
    const destination = bounds.top - previewOrigin - targetY
    const contentEnd = root.getBoundingClientRect().bottom - previewOrigin
    // End blocks need room beyond the document to reach the matching viewport position.
    const before = Math.max(0, Math.ceil(-destination))
    const after = destination > 0 ? Math.max(0, Math.ceil(destination + previewHeight - contentEnd)) : 0
    const previous = preview.scrollTop
    setCaretSpace(before, after)
    movePane('preview', destination + before)
    if (preview.scrollTop !== previous) applied.preview = preview.scrollTop
  }

  function sync() {
    frame = undefined
    if (!page || !canSync()) return
    if (onPositioned && preview.clientHeight <= 0) return

    if (rebuildAnchors) {
      anchors = []
      visibleAnchors = []
      offsets.forEach((offset, index) => {
        const block = page?.children[index]
        if (offset === null || !(block instanceof HTMLElement)) return
        const anchor = { offset, line: sourceLines?.[index] ?? source.editor.posFromIndex(offset).line, block }
        anchors.push(anchor)
        if (block.getClientRects().length > 0) visibleAnchors.push(anchor)
      })
      rebuildAnchors = false
      caretChanged = true
    }

    if (caretChanged) {
      caretChanged = false
      updateCaretBlock()
    }

    if (initialPosition) {
      const { position, resolveTop } = initialPosition
      initialPosition = undefined
      if (leader !== 'caret') {
        setCaretSpace(position.spaceBefore, position.spaceAfter)
        movePane('preview', resolveTop?.() ?? position.top)
        // The source viewport is restored independently. An initial resize must not override either side.
        leader = undefined
      }
    }

    if (followSourceEnd) {
      movePane('preview', preview.scrollHeight)
    } else if (leader === 'caret') {
      pendingCaret = false
      alignCaretBlock(page)
    } else if (leader) alignScroll(leader)
    const ready = onPositioned
    onPositioned = undefined
    ready?.()
  }

  function alignScroll(leader: Pane) {
    const follower = leader === 'source' ? 'preview' : 'source'
    const origin = panes[leader]
    const nativeScroll = source.virtual ? source.editor.getScrollInfo() : undefined
    const height = (pane: Pane) => pane === 'source' && nativeScroll ? nativeScroll.height : panes[pane].scrollHeight
    const visibleHeight = (pane: Pane) => pane === 'source' && nativeScroll ? nativeScroll.clientHeight : panes[pane].clientHeight
    const max = height(leader) - visibleHeight(leader)
    if (max <= 0) return

    const top = origin.scrollTop
    const targetMax = height(follower) - visibleHeight(follower)
    let destination = 0
    if (top > 0 && top >= max - 1) {
      destination = targetMax
    } else if (top > 0) {
      const sourceTop = documentTop(panes.source)
      const previewTop = documentTop(preview)
      const position = (pane: Pane, index: number) => {
        if (index < 0) return 0
        if (index >= visibleAnchors.length) return height(pane)
        const { line, block } = visibleAnchors[index]
        return pane === 'source'
          ? source.editor.heightAtLine(line, 'window') - sourceTop
          : block.getBoundingClientRect().top - previewTop
      }

      // Use block starts as shared coordinates; measure only the blocks needed for this frame.
      let before = -1
      let after = visibleAnchors.length
      while (after - before > 1) {
        const middle = Math.floor((before + after) / 2)
        if (position(leader, middle) <= top) before = middle
        else after = middle
      }
      const start = position(leader, before)
      const progress = (top - start) / (position(leader, after) - start)
      const targetStart = position(follower, before)
      destination = targetStart + progress * (position(follower, after) - targetStart)
    }

    movePane(follower, Math.min(Math.max(destination, 0), targetMax))
  }

  function schedule() {
    frame ??= requestAnimationFrame(sync)
  }

  function didScroll(pane: Pane) {
    const top = panes[pane].scrollTop
    if (top === observedTop[pane]) return
    observedTop[pane] = top
    const expected = applied[pane]
    delete applied[pane]
    // A follower's queued event should not take control back from the scrolling pane.
    if (top === expected) return
    if (pendingCaret) return
    leader = pane
    schedule()
  }

  const onSourceScroll = () => didScroll('source')
  const onPreviewScroll = () => didScroll('preview')
  const requestCaretReveal = () => {
    caretChanged = true
    if (source.editor.hasFocus()) {
      leader = 'caret'
      pendingCaret = true
    }
    schedule()
  }
  const takeScrollControl = (pane: Pane) => {
    if (leader !== 'caret' && !followSourceEnd) return
    followSourceEnd = false
    pendingCaret = false
    leader = pane
  }
  const onSourceInteraction = () => takeScrollControl('source')
  const onSourceKey = () => {
    if (followSourceEnd) takeScrollControl('source')
  }
  const onPreviewInteraction = () => takeScrollControl('preview')
  const onSourceClick = (event: MouseEvent) => {
    if (isSourceCaretClick(event)) requestCaretReveal()
  }
  // Hot updates can replace the preview before the mounted source has the subscription API.
  const unsubscribeFromCaretClicks = source.subscribeToCaretClicks?.(requestCaretReveal)
  if (!unsubscribeFromCaretClicks) sourceWrapper.addEventListener('click', onSourceClick)
  source.editor.on('cursorActivity', requestCaretReveal)
  source.editor.on('changes', requestCaretReveal)
  panes.source.addEventListener('scroll', onSourceScroll, { passive: true })
  preview.addEventListener('scroll', onPreviewScroll, { passive: true })
  sourceWrapper.addEventListener('wheel', onSourceInteraction, { passive: true })
  sourceWrapper.addEventListener('pointerdown', onSourceInteraction)
  sourceWrapper.addEventListener('keydown', onSourceKey)
  preview.addEventListener('wheel', onPreviewInteraction, { passive: true })
  preview.addEventListener('pointerdown', onPreviewInteraction)
  preview.addEventListener('keydown', onPreviewInteraction)

  const resize = new ResizeObserver(schedule)
  resize.observe(panes.source)
  resize.observe(sourceWrapper)
  resize.observe(preview)
  const mutations = new MutationObserver(records => {
    if (records.some(record => {
      if (record.type === 'childList') return record.target === page
      if (!(record.target instanceof HTMLElement) || record.target.parentNode !== page) return false
      if (record.attributeName === 'hidden') return true
      if (record.attributeName === 'style') return !!record.target.style.display || /(?:^|;)\s*display\s*:/i.test(record.oldValue ?? '')
      const classes = (value: string) => value.replace(/\bmu-layout-buffered\b/g, '').trim()
      return classes(record.oldValue ?? '') !== classes(record.target.className)
    })) {
      rebuildAnchors = true
      schedule()
    }
  })

  return {
    capturePreviewAnchor(): SplitPreviewAnchor | undefined {
      if (leader !== 'preview' || !page) return
      const top = preview.getBoundingClientRect().top + preview.clientTop
      let first = 0
      let end = visibleAnchors.length
      while (first < end) {
        const middle = Math.floor((first + end) / 2)
        if (visibleAnchors[middle].block.getBoundingClientRect().bottom <= top) first = middle + 1
        else end = middle
      }
      const block = visibleAnchors[first]?.block
      if (block && page.contains(block)) return { block, top: block.getBoundingClientRect().top }
    },
    positionFromSource(atEnd = false, immediate = false, anchor?: SplitPreviewAnchor): void {
      const retained = anchor && page?.contains(anchor.block) ? anchor : undefined
      leader = retained ? 'preview' : 'source'
      pendingCaret = false
      followSourceEnd = atEnd
      setCaretSpace(0, 0)
      // Wheel input may have moved the preview again since its follower requested this window.
      if (retained) {
        applied.source = panes.source.scrollTop
        movePane('preview', preview.scrollTop + retained.block.getBoundingClientRect().top - retained.top)
      }
      applied.preview = preview.scrollTop
      if (immediate) {
        if (frame !== undefined) cancelAnimationFrame(frame)
        sync()
      } else schedule()
    },
    capturePosition(): SplitPreviewPosition {
      return { top: preview.scrollTop, spaceBefore: caretSpaceBefore, spaceAfter: caretSpaceAfter }
    },
    setBlocks(root: HTMLElement, sourceOffsets: ReadonlyArray<number | null>, lines?: readonly number[], keepPosition = false) {
      if (page !== root) {
        if (page) resize.unobserve(page)
        mutations.disconnect()
        resize.observe(root)
        mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'hidden', 'style'] })
        page = root
      }
      offsets = sourceOffsets
      sourceLines = lines
      rebuildAnchors = true
      if (keepPosition) {
        leader = undefined
        pendingCaret = false
        followSourceEnd = false
      } else if (leader !== 'caret') leader = 'source'
      if (onPositioned && preview.clientHeight > 0) {
        if (frame !== undefined) cancelAnimationFrame(frame)
        sync()
      } else schedule()
    },
    dispose() {
      if (frame !== undefined) cancelAnimationFrame(frame)
      source.editor.off('cursorActivity', requestCaretReveal)
      source.editor.off('changes', requestCaretReveal)
      unsubscribeFromCaretClicks?.()
      sourceWrapper.removeEventListener('click', onSourceClick)
      panes.source.removeEventListener('scroll', onSourceScroll)
      preview.removeEventListener('scroll', onPreviewScroll)
      sourceWrapper.removeEventListener('wheel', onSourceInteraction)
      sourceWrapper.removeEventListener('pointerdown', onSourceInteraction)
      sourceWrapper.removeEventListener('keydown', onSourceKey)
      preview.removeEventListener('wheel', onPreviewInteraction)
      preview.removeEventListener('pointerdown', onPreviewInteraction)
      preview.removeEventListener('keydown', onPreviewInteraction)
      activeCaretBlock?.removeAttribute(caretBlockAttribute)
      preview.style.removeProperty('--split-preview-caret-before')
      preview.style.removeProperty('--split-preview-caret-after')
      resize.disconnect()
      mutations.disconnect()
    }
  }
}
