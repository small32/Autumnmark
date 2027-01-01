import {
  loadedPrismLanguages,
  loadPrismLanguage,
  type IDocumentContext,
  type IIdleDocumentPrewarm,
  type IPrewarmDocumentOptions,
  type ISerializedHistory,
  type Muya
} from '@muyajs/core'
import { getMarkdownToStateOptions, type IParsedMarkdown } from '@muyajs/core/state/markdownToState'
import type { IFileState } from '@shared/types/files'
import { isCodePath } from '@shared/sourceView'
import { MarkdownParserWorker } from './markdownParserWorker'
import { cancelTabPress } from './tabPress'
import { markTabPrewarmed } from './tabSwitchPerf'

const IDLE_QUIET_WINDOW_MS = 300
const HOVER_DEBOUNCE_MS = 30
const PREWARM_SLICE_MS = 8
export const LARGE_TAB_MARKDOWN_CHARS = 30_000
const DIAGRAM_FENCE_TYPES = new Set(['mermaid', 'vega-lite', 'flowchart', 'sequence', 'plantuml'])
const FENCE_RE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*([^\s`~{]+)/gm

let isTabDragging = false
const hoverHandlers = new Set<(tabId: string) => void>()
let hoverTimer: ReturnType<typeof setTimeout> | null = null

export function onTabHover(handler: (tabId: string) => void): () => void {
  hoverHandlers.add(handler)
  return () => { hoverHandlers.delete(handler) }
}

export const setTabDragging = (dragging: boolean): void => {
  isTabDragging = dragging
  if (dragging) {
    cancelTabHover()
    cancelTabPress()
  }
}

export const notifyTabHover = (tabId: string): void => {
  if (isTabDragging || !hoverHandlers.size) return
  if (hoverTimer !== null) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }
  hoverTimer = setTimeout(() => {
    hoverTimer = null
    if (!isTabDragging) for (const handler of hoverHandlers) handler(tabId)
  }, HOVER_DEBOUNCE_MS)
}

export const cancelTabHover = (): void => {
  if (hoverTimer !== null) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }
}

function scanNextTargetLanguages(markdown: string): Set<string> {
  const prismLangs = new Set<string>()
  FENCE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FENCE_RE.exec(markdown)) !== null) {
    const lang = match[1]?.trim().toLowerCase() ?? ''
    if (!lang) continue
    if (!DIAGRAM_FENCE_TYPES.has(lang) && !loadedPrismLanguages.has(lang)) {
      prismLangs.add(lang)
    }
  }
  return prismLangs
}

export interface TabPrewarmHost {
  getPaneId?: () => string
  getMuya: () => Muya | null
  getTabs: () => readonly IFileState[]
  getActiveTabId: () => string | null
  isTabPending?: () => boolean
  isSuspended: (file?: IFileState) => boolean
  isSourceMode: (file?: IFileState) => boolean
  isPoolEnabled: () => boolean
  contextFor: (tab: IFileState) => IDocumentContext
  onEvict?: (id: string, history: ISerializedHistory) => void
  preview?: {
    saveSourceOffsets: (id: string, parsed: IParsedMarkdown, offsets: Array<number | null>) => void
  }
}

/**
 * Idle, hover and press share one detached page per editor. Diagram chunks need
 * a visible preview consumer.
 */
export class TabPrewarmScheduler {
  private readonly _parser = new MarkdownParserWorker()
  private _interactionEpoch = 0
  private _quietTimer: ReturnType<typeof setTimeout> | null = null
  private _cancelPrewarmCallback: (() => void) | null = null
  private _prewarmGeneration = 0
  private _prewarmPass: 'startup' | 'idle' | 'hover' | 'press' | null = null
  private _preparingDocument: { options: IPrewarmDocumentOptions; task: IIdleDocumentPrewarm } | null = null
  private _idleHandle: number | null = null
  private _idleFallbackTimer: ReturnType<typeof setTimeout> | null = null
  private _inFlightId: string | null = null
  // A refused or state-only neighbor must yield the next idle slice to the other side.
  private readonly _idleAttempts = new Set<string>()
  private _disposed = false
  private readonly _onInteract: (event: Event) => void
  private readonly _onHover = (id: string) => this.prioritizeHover(id)

  constructor(private readonly _host: TabPrewarmHost) {
    this._onInteract = (event) => {
      cancelTabHover()
      const tab = event.type === 'pointerdown' && event.target instanceof Element
        ? event.target.closest<HTMLElement>('.editor-tabs li[data-id], .opened-file[data-id]')
        : null
      const paneId = tab?.closest<HTMLElement>('[data-pane-id]')?.dataset.paneId
      if (paneId && this._host.getPaneId && paneId !== this._host.getPaneId()) return
      this._interactionEpoch++
      this._cancelScheduled(!!tab && tab.dataset.id === this._preparingDocument?.options.id)
      this.scheduleAfterQuiet()
    }
    for (const eventName of ['pointerdown', 'keydown', 'beforeinput', 'wheel'] as const) {
      document.addEventListener(eventName, this._onInteract, { capture: true, passive: true })
    }
    hoverHandlers.add(this._onHover)
  }

  scheduleAfterPaint({ startup = false } = {}): void {
    if (this._disposed) return
    this._cancelScheduled()
    if (typeof requestAnimationFrame !== 'function') {
      this.scheduleAfterQuiet()
      return
    }
    const epoch = this._interactionEpoch
    const generation = this._prewarmGeneration
    requestAnimationFrame(() => {
      if (this._disposed || this._interactionEpoch !== epoch || this._prewarmGeneration !== generation) return
      requestAnimationFrame(() => {
        if (this._disposed || this._interactionEpoch !== epoch || this._prewarmGeneration !== generation) return
        this.scheduleAfterQuiet()
        if (startup) this._scheduleStartupPrewarm(epoch)
      })
    })
  }

  scheduleAfterQuiet(): void {
    if (this._disposed) return
    if (this._quietTimer !== null) clearTimeout(this._quietTimer)
    const epoch = this._interactionEpoch
    this._quietTimer = setTimeout(() => {
      this._quietTimer = null
      if (this._disposed || this._interactionEpoch !== epoch) return
      if (this._prewarmPass !== 'idle') this._cancelIdlePrewarm()
      this._enqueueIdleRun()
    }, IDLE_QUIET_WINDOW_MS)
  }

  prioritizeHover(tabId: string): void {
    this._prioritize(tabId)
  }

  prioritizePress(tabId: string, signal: AbortSignal): void {
    if (signal.aborted) return
    this._prioritize(tabId, signal)
  }

  private _prioritize(tabId: string, signal?: AbortSignal): void {
    const epoch = this._interactionEpoch
    const tab = this._host.getTabs().find(tab => tab.id === tabId)
    const muya = this._host.getMuya()
    if (!tab || !muya || !this._canPrewarm(tabId, epoch, tab) || !this._isCandidate(tab, muya)) return

    const options = this._optionsFor(tab)
    const previous = this._preparingDocument?.options
    const keepPreparation = previous?.id === tabId && previous.markdown === options.markdown &&
      previous.readOnly === options.readOnly && previous.context.pathname === options.context.pathname &&
      previous.context.dirname === options.context.dirname
    if (!signal && keepPreparation && this._prewarmPass === 'hover') return
    this._cancelScheduled(keepPreparation)
    this._prewarmPass = signal ? 'press' : 'hover'
    const generation = this._prewarmGeneration
    if (signal) {
      options.keepOversizedForActivation = true
      signal.addEventListener('abort', () => {
        if (generation !== this._prewarmGeneration) return
        this._cancelScheduled()
        this.scheduleAfterQuiet()
      }, { once: true })
    }
    this._schedulePrewarm(muya, options, epoch, generation)
    // Grammar imports can overlap detached DOM preparation during the short hover window.
    if (this._inFlightId === null) {
      void this._loadLanguages(tabId, scanNextTargetLanguages(tab.markdown), epoch, generation)
    }
  }

  async prepareForActivation(file: IFileState, isPending: () => boolean): Promise<void> {
    if (file.markdown.length < LARGE_TAB_MARKDOWN_CHARS ||
      !this._supportsTab(file) ||
      this._disposed || this._host.isSuspended(file) || this._host.isSourceMode(file) || !this._host.isPoolEnabled()) return
    const muya = this._host.getMuya()
    if (!muya) return
    const options = this._optionsFor(file)
    const { id, markdown, context } = options
    if (muya.hasRetainedDocument(id, markdown, context.pathname, context.dirname)) return

    // The selected tab owns this work now. Pointer and hover events only cancel speculative preparation.
    this._cancelScheduled(this._preparingDocument?.options.id === id)
    this._preparingDocument = null
    const isCurrent = () => isPending() && !this._disposed && !this._host.isSuspended(file) &&
      !this._host.isSourceMode(file) && this._matchesTab(options)
    const parsing = this._parseInWorker(muya, options)
    if (parsing) {
      const parsed = await parsing
      if (!isCurrent()) return
      this._acceptParsed(options, parsed)
      if (!parsed && this._host.preview) return
    }
    if (!isCurrent()) return
    let sliceEnd = performance.now() + PREWARM_SLICE_MS
    const task = muya.prepareDocumentActivation(options)
    if (!task) return

    while (isCurrent()) {
      const finished = task.advance(() => sliceEnd - performance.now())
      if (finished) return
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      sliceEnd = performance.now() + PREWARM_SLICE_MS
    }
    task.cancel()
  }

  private _cancelScheduled(keepForActivation = false): void {
    this._idleAttempts.clear()
    this._cancelIdlePrewarm(keepForActivation)
    if (this._quietTimer !== null) {
      clearTimeout(this._quietTimer)
      this._quietTimer = null
    }
    if (this._idleHandle !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(this._idleHandle)
      this._idleHandle = null
    }
    if (this._idleFallbackTimer !== null) {
      clearTimeout(this._idleFallbackTimer)
      this._idleFallbackTimer = null
    }
  }

  private _cancelIdlePrewarm(keepForActivation = false): void {
    this._prewarmGeneration++
    this._prewarmPass = null
    this._cancelPrewarmCallback?.()
    this._cancelPrewarmCallback = null
    if (!keepForActivation) {
      this._preparingDocument?.task.cancel()
      this._preparingDocument = null
    }
  }

  private _scheduleStartupPrewarm(epoch: number): void {
    if (this._prewarmPass !== null || typeof requestIdleCallback !== 'function' || typeof cancelIdleCallback !== 'function') return
    this._prewarmPass = 'startup'
    const generation = this._prewarmGeneration
    this._requestPrewarmIdle(epoch, generation, deadline => {
      const tab = this._pickNextCandidate()
      const muya = this._host.getMuya()
      if (!muya || !tab || tab.markdown.length >= LARGE_TAB_MARKDOWN_CHARS) {
        this._cancelIdlePrewarm()
        return
      }
      const options = this._optionsFor(tab)
      const step = this._prewarmStep(options, epoch, generation)
      const prepare = (budget: IdleDeadline) => {
        if (this._host.preview) this._schedulePrewarm(muya, options, epoch, generation)
        else step(budget)
      }
      const languages = scanNextTargetLanguages(tab.markdown)
      if (!languages.size) {
        prepare(deadline)
        return
      }

      void this._loadLanguages(tab.id, languages, epoch, generation).then(() => {
        this._requestPrewarmIdle(epoch, generation, prepare)
      })
    })
  }

  private _prewarmStep(options: IPrewarmDocumentOptions, epoch: number, generation: number): IdleRequestCallback {
    const { id, markdown, context } = options
    const finish = () => {
      const pass = this._prewarmPass
      this._cancelIdlePrewarm()
      if (pass === 'idle') this._enqueueIdleRun()
      if (pass === 'hover' || pass === 'press') this.scheduleAfterQuiet()
    }
    const step: IdleRequestCallback = deadline => {
      const muya = this._host.getMuya()
      if (!muya || !this._canPrewarm(id, epoch) || !this._matchesTab(options)) {
        finish()
        return
      }
      const sliceEnd = performance.now() + PREWARM_SLICE_MS
      const timeRemaining = () => {
        const idleBudget = deadline.didTimeout ? PREWARM_SLICE_MS : deadline.timeRemaining()
        return Math.min(idleBudget, sliceEnd - performance.now())
      }
      if (timeRemaining() >= 2) {
        if (!this._preparingDocument) {
          const task = muya.createIdleDocumentPrewarm(options)
          if (!task) {
            finish()
            return
          }
          this._preparingDocument = { options, task }
        }
        const finished = this._preparingDocument.task.advance(timeRemaining)
        if (finished) {
          const retained = muya.hasRetainedDocument(id, markdown, context.pathname, context.dirname)
          if (!retained && this._prewarmPass === 'press' && muya.canActivateRetainedDocument(options)) {
            // A page above the pool limit belongs only to this press until click or cancellation.
            markTabPrewarmed(id)
            return
          }
          this._preparingDocument = null
          if (retained) markTabPrewarmed(id)
          finish()
          return
        }
      }
      // Request the next slice after rendering, even when the current idle period is too short.
      if (this._prewarmPass === 'press') this._requestPrewarmIdle(epoch, generation, step)
      else requestAnimationFrame(() => this._requestPrewarmIdle(epoch, generation, step))
    }
    return step
  }

  private _parseInWorker(muya: Muya, options: IPrewarmDocumentOptions) {
    const projection = this._host.preview ? 'preview' : undefined
    if (!projection && options.markdown.length < LARGE_TAB_MARKDOWN_CHARS) return null
    if (!muya.requiresDocumentParsing(options)) return null
    const ready = this._parser.start()
    if (!ready) return projection ? Promise.resolve(null) : null
    return this._parser.parse(options.markdown, getMarkdownToStateOptions(muya.options), projection)
  }

  private _acceptParsed(options: IPrewarmDocumentOptions, parsed: (IParsedMarkdown & { offsets?: Array<number | null> }) | null): void {
    if (!parsed) return
    options.parsedMarkdown = parsed
    if (parsed.offsets) this._host.preview?.saveSourceOffsets(options.id, parsed, parsed.offsets)
  }

  private _schedulePrewarm(muya: Muya, options: IPrewarmDocumentOptions, epoch: number, generation: number): void {
    const step = this._prewarmStep(options, epoch, generation)
    const parsing = this._parseInWorker(muya, options)
    if (parsing) {
      void parsing.then(parsed => {
        if (generation !== this._prewarmGeneration) return
        if (!this._canPrewarm(options.id, epoch) || !this._matchesTab(options) || (!parsed && this._host.preview)) {
          const idle = this._prewarmPass === 'idle'
          this._cancelIdlePrewarm()
          if (idle) this._enqueueIdleRun()
          return
        }
        this._acceptParsed(options, parsed)
        this._requestPrewarmIdle(epoch, generation, step)
      })
    } else {
      this._requestPrewarmIdle(epoch, generation, step)
    }
  }

  private _requestPrewarmIdle(epoch: number, generation: number, run: IdleRequestCallback): void {
    const pass = this._prewarmPass
    if (!pass || this._disposed || this._interactionEpoch !== epoch || this._prewarmGeneration !== generation ||
      (pass === 'startup' && this._quietTimer === null)) return
    const callback: IdleRequestCallback = deadline => {
      if (generation !== this._prewarmGeneration) return
      this._cancelPrewarmCallback = null
      if (this._disposed || this._interactionEpoch !== epoch || isTabDragging ||
        (pass !== 'hover' && pass !== 'press' && this._inFlightId !== null)) {
        this._cancelIdlePrewarm()
        return
      }
      try {
        run(deadline)
      } catch {
        this._cancelIdlePrewarm()
      }
    }
    if (pass !== 'press' && typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      const handle = requestIdleCallback(callback, pass === 'idle' ? { timeout: 1000 } : undefined)
      this._cancelPrewarmCallback = () => cancelIdleCallback(handle)
      return
    }
    const frame = requestAnimationFrame(() => {
      const sliceEnd = performance.now() + PREWARM_SLICE_MS
      callback({ didTimeout: false, timeRemaining: () => sliceEnd - performance.now() })
    })
    this._cancelPrewarmCallback = () => cancelAnimationFrame(frame)
  }

  private _enqueueIdleRun(): void {
    if (this._disposed || this._inFlightId !== null || this._prewarmPass !== null || this._host.isTabPending?.()) return
    if (this._idleHandle !== null || this._idleFallbackTimer !== null) return
    const run = () => {
      this._idleHandle = null
      this._idleFallbackTimer = null
      void this._runNext()
    }
    if (typeof requestIdleCallback === 'function') {
      this._idleHandle = requestIdleCallback(run, { timeout: 1000 })
    } else {
      this._idleFallbackTimer = setTimeout(run, 16)
    }
  }

  private _pickNextCandidate(): IFileState | null {
    const muya = this._host.getMuya()
    if (!muya || this._host.isSuspended() || this._host.isSourceMode() || !this._host.isPoolEnabled()) {
      return null
    }
    const tabs = this._host.getTabs()
    const activeId = this._host.getActiveTabId()
    const activeIndex = tabs.findIndex(tab => tab.id === activeId)
    if (activeIndex < 0) return null
    return [tabs[activeIndex + 1], tabs[activeIndex - 1]]
      .find((tab): tab is IFileState => !!tab && !this._idleAttempts.has(tab.id) && this._isCandidate(tab, muya)) ?? null
  }

  private _isCandidate(tab: IFileState, muya: Muya): boolean {
    if (!this._supportsTab(tab) || typeof tab.markdown !== 'string') return false
    const { pathname, dirname } = this._host.contextFor(tab)
    return !muya.hasRetainedDocument(tab.id, tab.markdown, pathname, dirname)
  }

  private _supportsTab(tab: IFileState): boolean {
    return !isCodePath(tab.pathname) && (!this._host.preview || (!tab.readOnly && !tab.modeChanging))
  }

  private _matchesTab(options: IPrewarmDocumentOptions): boolean {
    const tab = this._host.getTabs().find(tab => tab.id === options.id)
    return !!tab && this._supportsTab(tab) && tab.markdown === options.markdown &&
      (!!this._host.preview || !!tab.readOnly) === options.readOnly &&
      (tab.pathname || undefined) === options.context.pathname
  }

  private _optionsFor(tab: IFileState): IPrewarmDocumentOptions {
    return {
      id: tab.id,
      markdown: tab.markdown,
      context: this._host.contextFor(tab),
      readOnly: !!this._host.preview || !!tab.readOnly,
      onEvict: this._host.onEvict
    }
  }

  private async _runNext(): Promise<void> {
    if (this._disposed || isTabDragging || this._inFlightId !== null) return
    const target = this._pickNextCandidate()
    if (!target) return

    const epoch = this._interactionEpoch
    const generation = this._prewarmGeneration
    const { id, markdown } = target
    this._idleAttempts.add(id)
    await this._loadLanguages(id, scanNextTargetLanguages(markdown), epoch, generation)
    if (!this._canPrewarm(id, epoch) || this._prewarmGeneration !== generation) return
    if (this._host.preview || (markdown.length >= LARGE_TAB_MARKDOWN_CHARS &&
      typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function')) {
      const muya = this._host.getMuya()
      if (!muya) return
      this._prewarmPass = 'idle'
      const options = this._optionsFor(target)
      this._schedulePrewarm(muya, options, epoch, generation)
      return
    }
    this._prewarmTab(id, markdown, epoch)
    this._enqueueIdleRun()
  }

  private _canPrewarm(id: string, epoch: number, file?: IFileState): boolean {
    const target = file ?? (this._prewarmPass === 'press' ? this._host.getTabs().find(tab => tab.id === id) : undefined)
    return !this._disposed && this._interactionEpoch === epoch && !isTabDragging
      && !this._host.isTabPending?.()
      && !this._host.isSuspended(target) && !this._host.isSourceMode(target) && this._host.isPoolEnabled()
      && this._host.getActiveTabId() !== id
  }

  private async _loadLanguages(id: string, languages: Set<string>, epoch: number, generation: number): Promise<void> {
    this._inFlightId = id
    try {
      for (const lang of languages) {
        if (!this._canPrewarm(id, epoch) || this._prewarmGeneration !== generation) return
        await loadPrismLanguage(lang).catch(() => {})
      }
    } finally {
      this._inFlightId = null
    }
  }

  private _prewarmTab(id: string, markdown: string, epoch: number): void {
    if (!this._canPrewarm(id, epoch)) return
    const liveTab = this._host.getTabs().find(tab => tab.id === id)
    const muya = this._host.getMuya()
    if (!liveTab || !muya || liveTab.markdown !== markdown) return
    const context = this._host.contextFor(liveTab)
    const retained = () => muya.hasRetainedDocument(id, markdown, context.pathname, context.dirname)
    if (retained()) return

    const didPrewarm = muya.prewarmDocument({
      id,
      markdown,
      context,
      readOnly: !!liveTab.readOnly,
      onEvict: this._host.onEvict
    })
    if (didPrewarm && retained()) markTabPrewarmed(id)
  }

  dispose(): void {
    this._disposed = true
    this._cancelScheduled()
    this._parser.dispose()
    cancelTabHover()
    hoverHandlers.delete(this._onHover)
    for (const eventName of ['pointerdown', 'keydown', 'beforeinput', 'wheel'] as const) {
      document.removeEventListener(eventName, this._onInteract, true)
    }
  }
}
