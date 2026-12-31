import * as CFI from "../../../vendor/foliate-js/epubcfi.js"
import {
  View,
  type FoliateLoadDetail,
  type FoliateRelocateDetail,
} from "../../../vendor/foliate-js/view.js"

import type {
  ReaderEngineResult,
  ReaderCapabilities,
  ReaderMountOptions,
  ReaderViewportMetrics,
} from "../shell/engine"
import type {
  EpubReaderManifest,
  ReaderLocation,
  ReaderManifest,
} from "../types"

import {
  ManifestEpubBook,
  fixedLayoutReason,
} from "./book"
import {
  buildChapter,
  createErrorChapter,
  parseBuiltChapter,
  readChapterPreviewImage,
  readChapterText,
  type BuiltChapter,
} from "./chapter"
import {
  anchorForPayload,
  locationFromRelocate,
  relocateProgressFraction,
  resolvePayloadIndex,
  textQuoteFromRange,
} from "./location"
import { epubSearchWhitespace } from "./search-text"
import {
  EpubResourceClient,
  isAbortError,
} from "./resources"
import {
  READER_WHEEL_MIN_STEP,
  readerScreenScrollStep,
  readerWheelDeltaPixels,
  readerWheelScrollStep,
} from "../shell/reader-scroll"
import { buildReaderCss, computeLayout, defaultSettings, mergeSettings } from "./settings"
import {
  epubResourceKey,
  resourceKeyId,
} from "../cache/resource-key"
import type { ReaderCacheRuntime } from "../session/reader-cache-runtime"
import type { EpubSearchMatch, ReaderAnnotation, ReaderSelection, ReadingCoverageSample } from "../reading-tools"
import { epubPreviewTextMap, epubSectionLabels, epubTextMap, epubVirtualLayout, epubVirtualPage, epubVirtualPageSection, epubVirtualPageSpan } from "./text-map"
import { bindCode, noteLink } from "./semantics"
import { chapterFragment } from "./sanitize"
import { seekPageAnchor, seekTarget } from "./seek"
import { findCurrentTocEntry, findEpubTocEntryInRange, flattenToc } from "../shell/toc"
import {
  EPUB_CUSTOM_FONT_NAME,
  EpubReaderError,
  type EpubReaderEngine,
  type EpubRangePreview,
  type EpubContentInput,
  type EpubReaderEngineOptions,
  type EpubReaderSettings,
} from "./types"

const EPUB_UNAVAILABLE_FEATURES = [
  "toc",
  "bookmarks",
  "settings",
  "text-selection",
  "zoom",
] as const

const EPUB_MIN_ZOOM = 0.5
const EPUB_MAX_ZOOM = 3
/** 分页模式下滚轮/触控板连续 delta 的合并窗口，避免一次手势连翻多页。 */
const EPUB_WHEEL_LOCK_MS = 200
/** 滚动模式两次滚轮之间视为同一手势的间隔，用于累积平滑滚动目标。 */
const EPUB_WHEEL_SETTLE_MS = 180
/** 键盘翻页/滚动的最小步长，防止极小视口下退化成原地不动。 */
const EPUB_MIN_SCROLL_STEP = 48

const EPUB_SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "PageDown",
  "PageUp",
  " ",
])

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return 1
  }
  return Math.min(EPUB_MAX_ZOOM, Math.max(EPUB_MIN_ZOOM, value))
}

interface ChapterLoadState {
  abort: AbortController
  token: number
}

function defaultCapabilities(): ReaderCapabilities {
  return {
    canRender: true,
    canNavigate: true,
    canSearch: true,
    canZoom: true,
    features: [...EPUB_UNAVAILABLE_FEATURES],
    unavailableReason: "",
  }
}

function abortError(): DOMException {
  return new DOMException("操作已取消", "AbortError")
}

function describeError(error: unknown): string {
  if (error instanceof EpubReaderError) {
    return error.message
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }
  return "未知错误，请重试。"
}

// 旧导航只结束自己的等待，不能显示错误或触发新导航的成功回调。
const superseded = { ok: false, superseded: true } as const

function fail(reason: string, retryable = true): ReaderEngineResult {
  return { ok: false, reason, retryable }
}

function normalizeAnnotationQuote(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

interface AnnotationOverlayer {
  add(key: string, range: Range, draw: (rects: DOMRectList) => SVGElement): void
  remove(key: string): void
}

function isAnnotationOverlayer(value: unknown): value is AnnotationOverlayer {
  return typeof value === "object" && value !== null && "add" in value && "remove" in value
}

function drawAnnotationRects(rects: DOMRectList, color: ReaderAnnotation["color"]): SVGElement {
  const svg = "http://www.w3.org/2000/svg"
  const group = document.createElementNS(svg, "g")
  group.setAttribute("fill", `var(--iread-mark-${color ?? "yellow"}, var(--iread-reader-mark))`)
  group.setAttribute("data-color", color ?? "yellow")
  group.setAttribute("data-iread-highlight", "")
  for (const position of rects) {
    const rect = document.createElementNS(svg, "rect")
    rect.setAttribute("x", String(position.left))
    rect.setAttribute("y", String(position.top))
    rect.setAttribute("width", String(position.width))
    rect.setAttribute("height", String(position.height))
    group.append(rect)
  }
  return group
}

export class EpubEngine implements EpubReaderEngine {
  readonly format = "epub" as const
  readonly capabilities: ReaderCapabilities

  private settings: EpubReaderSettings
  private initialLocation: ReaderLocation | null
  private manifest: EpubReaderManifest | null = null
  private host: HTMLElement | null = null
  private view: View | null = null
  private book: ManifestEpubBook | null = null
  private resources: EpubResourceClient | null = null
  private mountAbort: AbortController | null = null
  private mounted = false
  private disposed = false
  private browserDocumentScroll = false
  private viewport: ReaderViewportMetrics | null = null
  private listeners = new Set<(location: ReaderLocation) => void>()
  private contentListeners = new Set<(input: EpubContentInput) => void>()
  private contentDocuments = new Map<Document, { index: number; cleanup: () => void; startScroll: () => void; refreshCode: () => void }>()
  private footnoteListeners = new Set<(origin: ReaderLocation) => void>()
  private selectionListeners = new Set<(selection: ReaderSelection | null) => void>()
  private annotations: ReaderAnnotation[] = []
  private annotationKeys = new WeakMap<object, Set<string>>()
  private coverageCache: { range: Range; index: number; sample: ReadingCoverageSample } | null = null
  private lastLocation: ReaderLocation | null = null
  private lastEmittedKey = ""
  private chapterLoads = new Map<number, ChapterLoadState>()
  private chapterTokens = new Map<number, number>()
  private builtChapters = new Map<number, BuiltChapter>()
  private chapterErrors = new Map<number, string>()
  private overlay: HTMLElement | null = null
  private zoomLayer: HTMLElement | null = null
  private zoom = 1
  private panX = 0
  private panY = 0
  private pinchActive = false
  private pinchBaseZoom = 1
  private pinchBasePanX = 0
  private pinchBasePanY = 0
  private pinchContentX = 0
  private pinchContentY = 0
  private layoutResetDepth = 0
  private pointerCount = 0
  private pan: {
    pointerId: number
    startX: number
    startY: number
    panX: number
    panY: number
  } | null = null
  private suppressClickUntil = 0
  private zoomGuardUntil = 0
  private navigationQueue: Promise<void> = Promise.resolve()
  private navigationEpoch = 0
  private navigationAbort: AbortController | null = null
  private renderingEpoch: number | null = null
  private viewportNavigation: Promise<unknown> | null = null
  private reflowTimer: number | null = null
  private reflowLocation: ReaderLocation | null = null
  private reflowGeneration = 0
  private wheelLockUntil = 0
  private wheelAccum = 0
  private wheelLastAt = 0
  private wheelTargetOffset = 0
  /** 滚动模式滚轮累积器：把触控板的细碎 delta 攒到最小步长再滚动。 */
  private scrollWheelAccum = 0
  /** 滚动模式滚轮累积器的最后事件时间，空闲后清空避免跨手势粘连。 */
  private scrollWheelLastAt = 0
  /** 平滑滚动目标所属章节；换章后必须重新采样，避免沿用到旧章节的位置。 */
  private wheelTargetIndex = -1
  private hostWheelListener: ((event: WheelEvent) => void) | null = null
  private readonly cache: ReaderCacheRuntime | null
  private readonly fetchImpl: typeof fetch
  private prefetchReady = false
  private prefetchIndex = -1
  private prefetchDirection = 1
  private prefetchKey: string | null = null
  private prefetchTimer: number | undefined
  private prefetchAbort: AbortController | null = null
  private failedInitialLocation: ReaderLocation | null = null

  constructor(options?: EpubReaderEngineOptions) {
    this.settings = defaultSettings(options?.settings)
    this.initialLocation = options?.initialLocation ?? null
    this.cache = options?.cache ?? null
    this.fetchImpl = options?.fetchImpl ?? fetch
    this.capabilities = defaultCapabilities()
  }

  subscribeContentInput(listener: (input: EpubContentInput) => void): () => void {
    this.contentListeners.add(listener)
    return () => { this.contentListeners.delete(listener) }
  }

  getZoom(): number {
    return this.zoomEnabled() ? this.zoom : 1
  }

  beginPinch(x: number, y: number): void {
    if (!this.zoomEnabled() || this.zoomLayer === null || !this.ensureMounted()) {
      return
    }
    this.cancelPan()
    this.pinchActive = true
    this.pinchBaseZoom = this.zoom
    this.pinchBasePanX = this.panX
    this.pinchBasePanY = this.panY
    const rect = this.zoomLayer.getBoundingClientRect()
    const localX = x - rect.left
    const localY = y - rect.top
    this.pinchContentX = (localX - this.panX) / this.zoom
    this.pinchContentY = (localY - this.panY) / this.zoom
    this.zoomGuardUntil = performance.now() + 1200
    this.clearContentSelection()
  }

  updatePinch(scale: number, x: number, y: number): void {
    const layer = this.zoomLayer
    if (!this.pinchActive || layer === null || !Number.isFinite(scale)) {
      return
    }
    const next = clampZoom(this.pinchBaseZoom * Math.max(0.01, scale))
    const rect = layer.getBoundingClientRect()
    const localX = x - rect.left
    const localY = y - rect.top
    this.zoom = next
    this.panX = localX - this.pinchContentX * next
    this.panY = localY - this.pinchContentY * next
    this.normalizePan()
    this.applyZoomTransform()
  }

  endPinch(commit = true): void {
    if (!this.pinchActive) {
      return
    }
    this.pinchActive = false
    this.suppressClickUntil = performance.now() + 200
    this.zoomGuardUntil = performance.now() + 300
    if (!commit) {
      this.zoom = this.pinchBaseZoom
      this.panX = this.pinchBasePanX
      this.panY = this.pinchBasePanY
      this.normalizePan()
    }
    this.applyZoomTransform()
    this.clearContentSelection()
  }

  resetZoom(): void {
    if (!this.zoomEnabled()) {
      return
    }
    this.zoom = 1
    this.panX = 0
    this.panY = 0
    this.applyZoomTransform()
    this.clearContentSelection()
  }

  private zoomEnabled(): boolean {
    return this.settings.pagination === "pagination"
  }

  private attachViewLayer(view: View): void {
    const host = this.host
    if (host === null) {
      return
    }
    const layer = document.createElement("div")
    layer.className = "iread-epub-zoom"
    layer.append(view)
    host.replaceChildren(layer)
    this.zoomLayer = layer
    this.applyZoomTransform()
    this.guardRenderer(view)
  }

  /**
   * 滚轮监听挂在阅读宿主上（不含 iframe 内部）。
   * `wheel` 会从 iframe 冒泡到父文档的宿主，因此分页/滚动两种模式
   * 都能收到；监听是 passive:false，可按模式 preventDefault。
   */
  private bindWheel(): void {
    const host = this.host
    if (host === null || this.hostWheelListener !== null) {
      return
    }
    const listener = (event: WheelEvent) => this.handleWheel(event)
    host.addEventListener("wheel", listener, { passive: false })
    this.hostWheelListener = listener
  }

  private unbindWheel(): void {
    const host = this.host
    if (host !== null && this.hostWheelListener !== null) {
      host.removeEventListener("wheel", this.hostWheelListener)
    }
    this.hostWheelListener = null
  }

  private applyZoomTransform(): void {
    const view = this.view
    const layer = this.zoomLayer
    if (view === null || layer === null) {
      return
    }
    if (!this.zoomEnabled()) {
      this.zoom = 1
      this.panX = 0
      this.panY = 0
      view.style.transform = ""
      layer.removeAttribute("data-zoom")
      return
    }
    this.normalizePan()
    view.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.zoom})`
    layer.dataset.zoom = this.zoom.toFixed(2)
  }

  private normalizePan(): void {
    const layer = this.zoomLayer
    if (layer === null) {
      this.panX = 0
      this.panY = 0
      return
    }
    const width = Math.max(1, layer.clientWidth)
    const height = Math.max(1, layer.clientHeight)
    const spanX = width * this.zoom
    const spanY = height * this.zoom
    this.panX =
      spanX <= width
        ? (width - spanX) / 2
        : Math.min(0, Math.max(width - spanX, this.panX))
    this.panY =
      spanY <= height
        ? (height - spanY) / 2
        : Math.min(0, Math.max(height - spanY, this.panY))
  }

  /**
   * paginator 的 #beforeRender 通过父文档 getBoundingClientRect 测量容器。
   * 祖先 transform 会污染测量，因此布局/翻页/换章期间临时把缩放层还原为 1，
   * 操作完成后再恢复用户缩放。只包裹真正会触发布局的 renderer 方法。
   */
  private enterLayoutReset(): void {
    this.layoutResetDepth += 1
    if (this.layoutResetDepth === 1 && this.view !== null && this.zoom !== 1) {
      this.view.style.transform = "none"
    }
  }

  private exitLayoutReset(): void {
    if (this.layoutResetDepth === 0) {
      return
    }
    this.layoutResetDepth -= 1
    if (this.layoutResetDepth === 0) {
      this.applyZoomTransform()
    }
  }

  private guardRenderer(view: View): void {
    const renderer = view.renderer
    if (renderer === undefined || renderer === null) {
      return
    }
    const target = renderer as unknown as Record<string, unknown>
    if (target.__ireadZoomGuarded === true) {
      return
    }
    target.__ireadZoomGuarded = true
    const wrap = (name: string): void => {
      const original = target[name]
      if (typeof original !== "function") {
        return
      }
      const method = original as (...args: unknown[]) => unknown
      target[name] = (...args: unknown[]): unknown => {
        this.enterLayoutReset()
        let result: unknown
        try {
          result = method.apply(renderer, args)
        } catch (error) {
          this.exitLayoutReset()
          throw error
        }
        if (
          result !== null &&
          typeof result === "object" &&
          typeof (result as Promise<unknown>).then === "function"
        ) {
          return (result as Promise<unknown>).finally(() => {
            this.exitLayoutReset()
          })
        }
        this.exitLayoutReset()
        return result
      }
    }
    wrap("render")
    wrap("goTo")
    wrap("next")
    wrap("prev")
  }

  private clearContentSelection(): void {
    for (const doc of this.contentDocuments.keys()) {
      try {
        doc.getSelection()?.removeAllRanges()
      } catch {
        // 跨 realm 取消失败不影响缩放。
      }
    }
  }

  private cancelPan(): void {
    this.pan = null
  }

  // foliate 在定位后的首轮滚动静止时可能不发 relocate。仅在同一文档
  // 上发生真实单指纵滚且原生上报缺失时，补记可见原文的 CFI。
  private observeTouchScroll(doc: Document, index: number) {
    const renderer = this.view?.renderer
    let pending: { epoch: number; location: ReaderLocation | null; from: number } | null = null
    let timer = 0
    const cancel = () => {
      window.clearTimeout(timer)
      pending = null
    }
    const settled = () => {
      const before = pending
      pending = null
      if (!before || !renderer?.scrolled || renderer !== this.view?.renderer ||
        before.epoch !== this.navigationEpoch || before.location !== this.lastLocation ||
        this.disposed || !this.mounted || this.seekRequest || this.reflowLocation ||
        doc !== this.currentContentDocument() || index !== this.currentIndex() ||
        this.hasActiveContentSelection() || this.chapterErrors.has(index) ||
        Math.abs(renderer.start - before.from) < 1) return
      const visible = this.visibleReflowLocation(true)
      if (!visible || visible === before.location) return
      const location = this.scrollPosition(visible)
      this.lastLocation = location
      this.emitLocation(location)
    }
    const schedule = () => {
      if (!pending) return
      window.clearTimeout(timer)
      // 等待分页器 250ms 防抖结束，优先使用它实际发布的位置。
      timer = window.setTimeout(settled, 350)
    }
    renderer?.addEventListener("scroll", schedule)
    return {
      start: () => {
        if (!renderer?.scrolled || this.horizontalScroll || doc !== this.currentContentDocument()) return
        pending ??= { epoch: this.navigationEpoch, location: this.lastLocation, from: renderer.start }
        schedule()
      },
      cancel,
      cleanup: () => { cancel(); renderer?.removeEventListener("scroll", schedule) },
    }
  }

  private get publisherMode() {
    return this.settings.styleMode === "simple" ? "off" : this.settings.publisherCSSMode
  }

  private bindContentDocument(doc: Document, index: number): void {
    if (this.contentDocuments.has(doc)) return
    for (const entry of [...this.contentDocuments.values()]) {
      if (entry.index === index) entry.cleanup()
    }
    const emit = (input: EpubContentInput) => {
      if (!this.mounted || this.disposed || !input.event.isTrusted) return
      for (const listener of this.contentListeners) listener(input)
    }
    const selectionChanged = () => {
      if (doc !== this.currentContentDocument()) return
      if (doc.getSelection()?.isCollapsed === false) this.cancelReflowRestore()
      const selection = this.getSelection()
      for (const listener of this.selectionListeners) listener(selection)
    }
    doc.addEventListener("selectionchange", selectionChanged)
    const keydown = (event: KeyboardEvent) => {
      if (targetElement(event)?.closest("button[data-iread-code-copy]") || scrollingTable(event)) return
      // 导航键在转发前先阻止默认行为，避免 iframe 内插入点移动；
      // 真正的翻页/滚动由 Shell 统一执行，确保一次按键只触发一次。
      this.suppressNavigationKeyDefault(event, doc)
      emit({ kind: "keydown", event, document: doc })
    }
    const scrollingTable = (event: Event) => {
      const table = targetElement(event)?.closest("table")
      return table && (table.scrollWidth > table.clientWidth + 1 || table.scrollHeight > table.clientHeight + 1)
    }
    const wheel = (event: WheelEvent) => {
      if (!scrollingTable(event)) this.handleWheel(event)
    }
    const pointer = (event: PointerEvent) => {
      if (scrollingTable(event)) return
      const frame = doc.defaultView?.frameElement
      if (frame === null || frame === undefined) return
      const rect = frame.getBoundingClientRect()
      emit({ kind: event.type as "pointerdown" | "pointermove" | "pointerup" | "pointercancel", event, document: doc,
        clientX: rect.left + event.clientX * rect.width / Math.max(1, doc.documentElement.clientWidth),
        clientY: rect.top + event.clientY * rect.height / Math.max(1, doc.documentElement.clientHeight) })
    }
    const targetElement = (event: Event): Element | null => {
      const target = event.target
      return target !== null && typeof target === "object" && "closest" in target
        ? (target as Element)
        : null
    }
    const interactiveTarget = (event: Event): boolean => {
      const target = targetElement(event)
      return (
        target?.closest(
          "a[href],button,input,textarea,select,label,[contenteditable],[role='button'],[role='slider']",
        ) != null
      )
    }
    const selectionStart = (event: Event) => {
      const target = targetElement(event)
      if (event.isTrusted && target && doc.body.contains(target) && !interactiveTarget(event)) {
        this.cancelReflowRestore()
      }
    }
    const pointerDown = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) selectionStart(event)
      this.pointerCount += 1
      const selection = doc.getSelection()
      if (
        this.pointerCount > 1 ||
        this.pinchActive ||
        this.zoom <= 1 ||
        !this.zoomEnabled() ||
        interactiveTarget(event) ||
        (selection !== null && !selection.isCollapsed)
      ) {
        this.pan = null
        return
      }
      this.pan = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        panX: this.panX,
        panY: this.panY,
      }
    }
    const pointerMove = (event: PointerEvent) => {
      const pan = this.pan
      if (
        pan === null ||
        pan.pointerId !== event.pointerId ||
        this.pinchActive
      ) {
        return
      }
      const selection = doc.getSelection()
      if (selection !== null && !selection.isCollapsed) {
        this.pan = null
        return
      }
      const dx = event.clientX - pan.startX
      const dy = event.clientY - pan.startY
      if (Math.hypot(dx, dy) > 3) {
        this.panX = pan.panX + dx
        this.panY = pan.panY + dy
        this.normalizePan()
        this.applyZoomTransform()
        event.preventDefault()
      }
    }
    const pointerEnd = () => {
      this.pointerCount = Math.max(0, this.pointerCount - 1)
      this.pan = null
    }
    this.syncNativeIndicator(doc)
    let removeCode = bindCode(doc, this.settings.styleMode)
    const refreshCode = () => {
      removeCode()
      removeCode = bindCode(doc, this.settings.styleMode)
    }
    const touchScroll = this.observeTouchScroll(doc, index)
    const touch = (event: TouchEvent) => {
      if (event.touches.length > 1 || doc.getSelection()?.isCollapsed === false) touchScroll.cancel()
      if (event.touches.length > 1) {
        // 双指期间必须阻断 foliate paginator 自己的 touch 手势/吸附；
        // 捕获阶段处理，避免它的 doc 监听器先收到多指事件。
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (doc.getSelection()?.isCollapsed === false) {
        // 继续让浏览器处理选区手柄，阻止分页器把它当成翻页手势。
        event.stopImmediatePropagation()
        return
      }
      if (scrollingTable(event)) {
        event.stopImmediatePropagation()
        return
      }
      if (this.browserDocumentScroll) {
        // 文档滚动模式下保留浏览器默认纵向滚动，只阻止 foliate 自己的触摸翻页。
        if (event.type === "touchmove" && event.isTrusted) {
          this.cancelReflowRestore()
          touchScroll.start()
        }
        event.stopImmediatePropagation()
      } else if (this.zoomEnabled()) {
        // 分页模式完全由 Shell 的 pointer 手势驱动；分页不需要原生滚动，
        // 阻断 paginator 的单指 touchmove/snap，防止捏合过程中被它误翻页。
        if (event.type === "touchmove") {
          event.preventDefault()
        }
        event.stopImmediatePropagation()
      } else if (event.type === "touchmove" && event.isTrusted) {
        this.cancelReflowRestore()
        touchScroll.start()
      }
    }
    const focusLink = (event: FocusEvent) => {
      // foliate 在 focusin 的下一帧滚回聚焦元素。指针激活链接时 click
      // 已导航到目标，此时不再锚定旧链接；键盘聚焦仍由分页器滚动到位。
      if (targetElement(event)?.matches("a[href]:not(:focus-visible), button[data-iread-code-copy]:not(:focus-visible)")) event.stopPropagation()
    }
    const click = (event: MouseEvent) => {
      if (performance.now() < this.suppressClickUntil) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const cleanup = () => {
      removeCode()
      touchScroll.cleanup()
      doc.removeEventListener("selectionchange", selectionChanged)
      doc.removeEventListener("selectstart", selectionStart, true)
      doc.removeEventListener("keydown", keydown)
      doc.removeEventListener("wheel", wheel, { capture: true })
      doc.removeEventListener("pointerdown", pointer)
      doc.removeEventListener("pointermove", pointer)
      doc.removeEventListener("pointerup", pointer)
      doc.removeEventListener("pointercancel", pointer)
      doc.removeEventListener("pointerdown", pointerDown)
      doc.removeEventListener("pointermove", pointerMove)
      doc.removeEventListener("pointerup", pointerEnd)
      doc.removeEventListener("pointercancel", pointerEnd)
      doc.removeEventListener("touchstart", touch, true)
      doc.removeEventListener("touchmove", touch, true)
      doc.removeEventListener("touchend", touch, true)
      doc.removeEventListener("focusin", focusLink, true)
      doc.removeEventListener("click", click, true)
      doc.defaultView?.removeEventListener("pagehide", cleanup)
      this.contentDocuments.delete(doc)
    }
    this.contentDocuments.set(doc, { index, cleanup, startScroll: touchScroll.start, refreshCode })
    doc.addEventListener("selectstart", selectionStart, true)
    doc.addEventListener("keydown", keydown)
    // 滚轮在 iframe 内部不冒泡到父文档，必须在内容文档里监听；
    // 非 passive 才能在分页模式阻止浏览器默认的链接式滚动。
    doc.addEventListener("wheel", wheel, { passive: false, capture: true })
    doc.addEventListener("pointerdown", pointer)
    doc.addEventListener("pointermove", pointer)
    doc.addEventListener("pointerup", pointer)
    doc.addEventListener("pointercancel", pointer)
    doc.addEventListener("pointerdown", pointerDown)
    doc.addEventListener("pointermove", pointerMove)
    doc.addEventListener("pointerup", pointerEnd)
    doc.addEventListener("pointercancel", pointerEnd)
    doc.addEventListener("touchstart", touch, {
      passive: false,
      capture: true,
    })
    doc.addEventListener("touchmove", touch, {
      passive: false,
      capture: true,
    })
    doc.addEventListener("touchend", touch, { passive: false, capture: true })
    doc.addEventListener("focusin", focusLink, true)
    doc.addEventListener("click", click, true)
    doc.defaultView?.addEventListener("pagehide", cleanup, { once: true })
    this.applyContentTouchAction(doc)
  }

  private applyContentTouchAction(doc: Document): void {
    doc.documentElement.style.touchAction =
      this.browserDocumentScroll || !this.zoomEnabled() ? "pan-y" : "none"
  }

  hasChapterError(index: number | null): boolean {
    return index !== null && this.chapterErrors.has(index)
  }

  getSettings(): EpubReaderSettings {
    return { ...this.settings }
  }

  getDocumentScrollPage(): { index: number; count: number } | null {
    const renderer = this.view?.renderer
    if (
      this.settings.pagination !== "pagination" ||
      renderer === undefined ||
      renderer === null ||
      renderer.scrolled
    ) {
      return null
    }
    const page = Math.round(Number(renderer.page))
    const pages = Math.round(Number(renderer.pages))
    if (!Number.isFinite(page) || !Number.isFinite(pages)) {
      return null
    }
    const count = Math.max(1, pages - 2)
    return {
      index: Math.max(0, Math.min(count - 1, page - 1)),
      count,
    }
  }

  setBrowserDocumentScroll(active: boolean): void {
    if (this.browserDocumentScroll === active) {
      return
    }
    this.browserDocumentScroll = active
    if (this.disposed) {
      return
    }
    for (const doc of this.contentDocuments.keys()) {
      this.syncNativeIndicator(doc)
      this.applyContentTouchAction(doc)
    }
  }

  getLocation(): ReaderLocation | null {
    return this.lastLocation
  }

  getSeekOrigin(): ReaderLocation | null {
    const visible = this.visibleReflowLocation()
    return visible ? this.scrollPosition(visible) : null
  }

  private scrollPosition(visible: ReaderLocation): ReaderLocation {
    const renderer = this.view?.renderer
    if (!renderer?.scrolled || !renderer.viewSize || visible?.locatorType !== "epub-cfi") return visible
    const index = visible.locatorPayload.spineIndex
    const fractions = this.view?.getSectionFractions() ?? []
    const start = fractions[index], end = fractions[index + 1]
    if (index !== this.currentIndex() || !(end > start)) return visible
    const chapterProgress = Math.min(1, renderer.start / renderer.viewSize)
    return { ...visible, progressPercent: (start + chapterProgress * (end - start)) * 100,
      locatorPayload: { ...visible.locatorPayload, chapterProgress } }
  }

  getVisibleTocId(): string | null {
    const location = this.lastLocation
    const doc = this.currentContentDocument()
    const range = this.view?.lastLocation?.range
    if (!this.manifest || location?.locatorType !== "epub-cfi" || !doc || !range ||
      range.startContainer.ownerDocument !== doc || !doc.body.contains(range.startContainer)) return null
    return findEpubTocEntryInRange(flattenToc(this.manifest.toc), location.locatorPayload, doc, range)
  }

  private seekRequest: { index: number; error?: string; measuring: boolean } | null = null

  async seekPercent(percent: number): Promise<ReaderEngineResult> {
    const target = this.manifest && seekTarget(this.manifest, percent)
    if (!target) return fail("当前图书没有可用的进度位置。", false)
    this.cancelReflowRestore()
    this.zoomGuardUntil = 0
    return this.enqueueNavigation(async () => {
      const renderer = this.view?.renderer
      if (!renderer || !this.ensureMounted()) return fail("阅读引擎尚未就绪。", true)
      const { index, fraction } = target
      const request: NonNullable<typeof this.seekRequest> = { index, measuring: false }
      this.seekRequest = request
      const previous = this.currentContentDocument()
      let entered = false
      try {
        await renderer.goTo({ index, anchor: doc => {
          entered = true
          if (doc !== previous) {
            // 新文档的 CSS 生效后再读取页数，避免以出版方原始字号计算位置。
            request.measuring = true
            this.applyReaderStyles()
            renderer.render()
            request.measuring = false
          }
          return renderer.scrolled ? fraction : seekPageAnchor(fraction, renderer.pages)
        } })
        if (!entered || this.currentIndex() !== index || this.chapterErrors.has(index)) {
          return fail(request.error ?? this.chapterErrors.get(index) ?? "进度跳转失败，请重试。", true)
        }
        return { ok: true }
      } catch (error) {
        return fail(describeError(error), true)
      } finally {
        this.seekRequest = null
      }
    })
  }

  getRestartPosition(): ReaderLocation | null {
    const spine = this.manifest?.formatData.spine
    const first = spine?.find(section => section.linear) ?? spine?.[0]
    const location = this.lastLocation
    if (!first || !this.view?.renderer.atStart || location?.locatorType !== "epub-cfi" || location.locatorPayload.spineIndex !== first.index) return null
    return { locatorType: "epub-anchor", progressPercent: 0, locatorPayload: {
      locatorVersion: 1, spineIndex: first.index, resourceId: first.resourceId, href: first.href,
      anchorId: null, chapterProgress: 0, textQuote: null,
    } }
  }

  applySettings(patch: Partial<EpubReaderSettings>): void {
    const previous = this.settings
    const previousPublisher = this.publisherMode
    const next = mergeSettings(previous, patch)
    const changed = (Object.keys(next) as (keyof EpubReaderSettings)[])
      .filter(key => previous[key] !== next[key])
    if (changed.length === 0) {
      return
    }
    this.settings = next
    const layoutKeys: (keyof EpubReaderSettings)[] = [
      "fontFamily",
      "customFontUrl",
      "styleMode", "latinFontFamily", "headingFontFamily", "codeFontFamily",
      "latinFontUrl", "headingFontUrl", "codeFontUrl",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "paragraphSpacing",
      "textIndent",
      "align",
      "horizontalMargin",
      "verticalMargin",
      "maxWidth",
      "pagination",
      "columns",
      "publisherCSSMode",
    ]
    const layoutChanged = layoutKeys.some(
      (key) => previous[key] !== this.settings[key],
    )
    if (previous.pagination !== this.settings.pagination) {
      this.zoom = 1
      this.panX = 0
      this.panY = 0
      this.pinchActive = false
    }
    if (layoutChanged) {
      // 改字号/排版只失效 L2 渲染对象，L1/L3 网络资源保持可复用。
      this.cache?.render.clear()
    }
    if (this.view === null) {
      return
    }
    if (this.settings.pagination === "scroll" && changed.length === 1 && changed[0] === "verticalMargin") {
      // 滚动分页器从实际可见正文保留锚点，避免再恢复到上次上报的位置。
      this.cancelReflowRestore()
      this.view.renderer.setAttribute("margin", `${this.currentLayout().margin}px`)
      return
    }
    const reflowTarget = this.visibleReflowLocation()
    this.applyViewAttributes()
    this.applyReaderStyles()
    this.applyZoomTransform()
    if (previousPublisher !== this.publisherMode) {
      const index = this.currentIndex()
      if (index >= 0) {
        void this.rebuildSection(index, reflowTarget)
      }
      return
    }
    if (changed.includes("styleMode")) {
      for (const entry of this.contentDocuments.values()) entry.refreshCode()
    }
    const fontsToLoad = [
      ["customFontUrl", EPUB_CUSTOM_FONT_NAME], ["latinFontUrl", "iReadLatin"],
      ["headingFontUrl", "iReadHeading"], ["codeFontUrl", "iReadCode"],
    ] as const
    const pendingFonts = fontsToLoad.filter(([key]) => next[key] && changed.includes(key))
    if (pendingFonts.length) {
      const view = this.view
      const index = this.currentIndex()
      const fonts = view.renderer.getContents().find(content => content.index === index)?.doc.fonts
      if (fonts !== undefined) {
        const generation = this.cancelReflowRestore()
        const settings = this.settings
        // 等字体进入正文后再恢复锚点，避免恢复在旧字体的分页上。
        void Promise.allSettled(pendingFonts.map(([, name]) => fonts.load(`1em ${name}`, "Aa中文"))).then(() => {
          if (this.reflowGeneration === generation && this.view === view &&
            this.settings === settings && this.currentIndex() === index) {
            this.scheduleReflowRestore(reflowTarget)
          }
        })
        return
      }
    }
    this.scheduleReflowRestore(reflowTarget)
  }

  async mount(
    host: HTMLElement,
    manifest: ReaderManifest,
    signal: AbortSignal,
    options?: ReaderMountOptions,
  ): Promise<void> {
    if (this.disposed) {
      throw new EpubReaderError("阅读引擎已释放，不能继续挂载。", false)
    }
    if (manifest.format !== "epub") {
      throw new EpubReaderError("当前引擎只支持 EPUB。", false)
    }
    if (signal.aborted) {
      throw abortError()
    }
    if (this.mounted) {
      this.unmount()
    }
    Object.assign(this.capabilities, defaultCapabilities())
    const fixedReason = fixedLayoutReason(manifest)
    if (fixedReason !== null) {
      this.capabilities.canRender = false
      this.capabilities.canNavigate = false
      this.capabilities.features = []
      this.capabilities.unavailableReason = fixedReason
      throw new EpubReaderError(fixedReason, false)
    }
    this.manifest = manifest
    this.host = host
    this.mounted = true
    this.lastLocation = null
    this.lastEmittedKey = ""
    this.mountAbort = new AbortController()
    const onAbort = () => {
      this.mountAbort?.abort()
      this.unmount()
    }
    signal.addEventListener("abort", onAbort, { once: true })
    try {
      this.resources = new EpubResourceClient(manifest, {
        cache: this.cache,
        fetchImpl: this.fetchImpl,
      })
      this.book = new ManifestEpubBook(manifest, {
        loadChapter: (index) => this.loadChapter(index),
        unloadChapter: (index) => this.unloadChapter(index),
        createDocument: (index) => this.createDocument(index),
      })
      const view = new View()
      this.view = view
      view.style.width = "100%"
      view.style.height = "100%"
      view.style.display = "block"
      view.style.transformOrigin = "0 0"
      view.style.willChange = "transform"
      view.addEventListener("relocate", this.handleRelocate)
      view.addEventListener("load", this.handleLoad)
      view.addEventListener("link", this.handleInternalLink)
      view.addEventListener("external-link", this.handleExternalLink)
      this.attachViewLayer(view)
      this.applyViewAttributes()
      this.bindWheel()
      await view.open(this.book)
      if (signal.aborted) {
        throw abortError()
      }
      this.guardRenderer(view)
      this.applyViewAttributes()
      this.applyReaderStyles()
      const initial = options?.initialLocation ?? this.initialLocation
      if (options?.fromStart) {
        const spine = manifest.formatData.spine
        const first = spine.find(section => section.linear) ?? spine[0]
        if (first) await view.goTo(first.index)
      } else if (initial?.locatorType === "epub-cfi" || initial?.locatorType === "epub-anchor") {
        const result = await this.restore(initial)
        if (!result.ok && !("superseded" in result)) {
          const initialEpoch = this.navigationEpoch
          this.failedInitialLocation = initial
          if (this.currentIndex() < 0 && !signal.aborted) await view.init({ showTextStart: true })
          if (!signal.aborted && initialEpoch === this.navigationEpoch) this.showOverlay(result.reason)
        }
      } else {
        await view.init({ showTextStart: true })
      }
      if (signal.aborted) {
        throw abortError()
      }
      this.applyViewAttributes()
      this.applyReaderStyles()
      this.prefetchReady = true
      this.prefetchAdjacent(this.currentIndex())
    } catch (error) {
      if (isAbortError(error) || signal.aborted) {
        this.unmount()
        return
      }
      this.unmount()
      throw error
    }
  }

  unmount(): void {
    this.mounted = false
    this.unbindWheel()
    for (const entry of [...this.contentDocuments.values()]) entry.cleanup()
    this.mountAbort?.abort()
    this.mountAbort = null
    this.viewportNavigation = null
    this.cancelReflowRestore()
    for (const state of this.chapterLoads.values()) {
      state.abort.abort()
    }
    this.chapterLoads.clear()
    this.navigationAbort?.abort()
    this.navigationAbort = null
    this.renderingEpoch = null
    const view = this.view
    this.view = null
    if (view !== null) {
      view.removeEventListener("relocate", this.handleRelocate)
      view.removeEventListener("load", this.handleLoad)
      view.removeEventListener("link", this.handleInternalLink)
      view.removeEventListener("external-link", this.handleExternalLink)
      try {
        view.close()
      } catch {
        // 未完成 open 的 view 可能没有 renderer；清理仍需继续。
      }
      view.remove()
    }
    this.hideOverlay()
    this.releaseAllChapters()
    this.resources?.clear()
    this.resources = null
    this.book = null
    this.manifest = null
    this.host = null
    this.zoomLayer?.remove()
    this.zoomLayer = null
    this.zoom = 1
    this.panX = 0
    this.panY = 0
    this.pinchActive = false
    this.pan = null
    this.pointerCount = 0
    this.layoutResetDepth = 0
    this.wheelLockUntil = 0
    this.wheelAccum = 0
    this.wheelLastAt = 0
    this.wheelTargetOffset = 0
    this.wheelTargetIndex = -1
    this.scrollWheelAccum = 0
    this.scrollWheelLastAt = 0
    this.chapterErrors.clear()
    this.coverageCache = null
    this.prefetchReady = false
    this.prefetchIndex = -1
    this.prefetchDirection = 1
    this.cancelChapterPrefetch()
    this.failedInitialLocation = null
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.unmount()
    this.disposed = true
    this.listeners.clear()
    this.footnoteListeners.clear()
    this.contentListeners.clear()
    this.selectionListeners.clear()
    this.annotations = []
  }

  async restore(location: ReaderLocation, annotationQuote?: string, requireChapterAnchor = false): Promise<ReaderEngineResult> {
    // 新的导航优先于尚未执行的重排恢复，避免迟到的 restore 覆盖新位置。
    this.cancelReflowRestore()
    this.zoomGuardUntil = 0
    return this.enqueueNavigation(async (epoch, signal) => {
      if (epoch !== this.navigationEpoch) {
        return superseded
      }
      if (!this.ensureMounted()) {
        return fail("阅读引擎尚未挂载。", true)
      }
      if (location.locatorType === "epub-cfi") {
        const book = this.book
        const view = this.view
        if (book === null || view === null) {
          return fail("阅读引擎尚未就绪。", true)
        }
        const resolved = book.resolveCFI(location.locatorPayload.cfi)
        if (annotationQuote !== undefined) {
          const { manifest, resources, mountAbort } = this
          if (!resolved || resolved.index !== location.locatorPayload.spineIndex || !manifest || !resources || !mountAbort) {
            return fail("该选区已无法定位到原文。", false)
          }
          let doc = resolved.index === this.currentIndex() && !this.chapterErrors.has(resolved.index)
            ? this.currentContentDocument() : null
          try {
            doc ??= await readChapterText({ manifest, resources, index: resolved.index,
              publisherCssMode: this.publisherMode, signal })
          } catch (error) {
            return fail(describeError(error), !isAbortError(error))
          }
          if (signal.aborted) return superseded
          try {
            if (normalizeAnnotationQuote(resolved.anchor(doc).toString()) !== normalizeAnnotationQuote(annotationQuote)) {
              return fail("该选区已无法定位到原文。", false)
            }
          } catch {
            return fail("该选区已无法定位到原文。", false)
          }
        }
        if (resolved !== null) {
          const previousDocument = this.currentContentDocument()
          const moved = await view.goTo(location.locatorPayload.cfi)
          if (epoch !== this.navigationEpoch) return superseded
          // foliate 在 load 事件里写入样式时，renderer 尚未切换 #view，
          // 样式会落到旧文档；只有章节文档真的换了才重新注入，避免
          // 同章跳转触发无谓的 expand/reflow。
          if (this.currentContentDocument() !== previousDocument) {
            this.applyReaderStyles()
          }
          if (
            moved !== undefined &&
            !this.chapterErrors.has(resolved.index)
          ) {
            return { ok: true }
          }
        }
        if (annotationQuote !== undefined) {
          const chapterError = resolved && this.chapterErrors.get(resolved.index)
          return fail(chapterError || "该选区已无法定位到原文。", Boolean(chapterError))
        }
        return this.goToAnchor({
          ...location.locatorPayload,
          anchorId: null,
        })
      }
      if (location.locatorType === "epub-anchor") {
        if (requireChapterAnchor) {
          const verified = await this.verifyChapterTarget(location, signal)
          if (!verified.ok) return verified
          if (epoch !== this.navigationEpoch) return superseded
        }
        return this.goToAnchor(location.locatorPayload)
      }
      return fail("当前引擎不接受该定位类型。", false)
    })
  }

  async navigateTo(location: ReaderLocation): Promise<ReaderEngineResult> {
    if (location.locatorType !== "epub-cfi" && location.locatorType !== "epub-anchor") {
      return fail("当前引擎不接受该定位类型。", false)
    }
    const result = await this.restore(location)
    if (result.ok && this.lastLocation === null) {
      this.emitLocation(location)
    }
    return result
  }

  navigateToAnnotation(item: ReaderAnnotation): Promise<ReaderEngineResult> {
    if (item.location.locatorType !== "epub-cfi") {
      return Promise.resolve(fail("该选区已无法定位到原文。", false))
    }
    return this.restore(item.location, item.quote)
  }

  navigateToChapter(location: ReaderLocation): Promise<ReaderEngineResult> {
    return this.restore(location, undefined, true)
  }

  async verifyChapterTarget(location: ReaderLocation, navigationSignal?: AbortSignal): Promise<ReaderEngineResult> {
    const { manifest, resources, mountAbort, book } = this
    if (!manifest || !resources || !mountAbort || !book) return fail("阅读引擎尚未就绪。", true)
    if (location.locatorType !== "epub-anchor") return fail("收藏章节已无法定位。", false)
    const index = resolvePayloadIndex(book, location.locatorPayload)
    if (index < 0) return fail("收藏章节已无法定位。", false)
    const anchor = location.locatorPayload.anchorId
    if (!anchor) return { ok: true }
    const signal = navigationSignal ?? mountAbort.signal
    try {
      const doc = (index === this.currentIndex() && !this.chapterErrors.has(index) ? this.currentContentDocument() : null) ??
        await readChapterText({ manifest, resources, index, publisherCssMode: this.publisherMode, signal })
      if (signal.aborted) return superseded
      return chapterFragment(doc, anchor) ? { ok: true } : fail("收藏章节已无法定位。", false)
    } catch (error) {
      return fail(describeError(error), !isAbortError(error))
    }
  }

  async advance(direction: "previous" | "next"): Promise<ReaderEngineResult> {
    this.cancelReflowRestore()
    this.zoomGuardUntil = 0
    if (!this.ensureMounted()) {
      return fail("阅读引擎尚未挂载。", true)
    }
    const view = this.view
    if (view === null) {
      return fail("阅读引擎尚未就绪。", true)
    }
    return this.enqueueNavigation(async () => {
      try {
        const previousDocument = this.currentContentDocument()
        await (direction === "next" ? view.next() : view.prev())
        if (this.currentContentDocument() !== previousDocument) this.applyReaderStyles()
        const index = this.getFailedChapterIndex()
        return index === null ? { ok: true } : fail(this.chapterErrors.get(index) ?? "本章节未能加载，请重试。", true)
      } catch (error) {
        return fail(isAbortError(error) ? "翻页已取消。" : describeError(error), true)
      }
    })
  }

  subscribeLocation(listener: (location: ReaderLocation) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * 滚轮/键盘统一入口：分页模式翻当前章内的一页，滚动模式按像素平滑滚动。
   * 两种模式都在本章首尾停住，绝不自动进入相邻章节；换章仍走左右键、
   * 目录或工具栏的翻页按钮（`advance`）。
   */
  async scrollBy(delta: number): Promise<ReaderEngineResult> {
    if (!Number.isFinite(delta) || delta === 0) {
      return { ok: true }
    }
    this.cancelReflowRestore()
    this.zoomGuardUntil = 0
    if (!this.ensureMounted()) {
      return fail("阅读引擎尚未挂载。", true)
    }
    const view = this.view
    const renderer = view?.renderer
    if (view === null || renderer === undefined || renderer === null) {
      return fail("阅读引擎尚未就绪。", true)
    }
    const step =
      Math.abs(delta) < EPUB_MIN_SCROLL_STEP
        ? Math.sign(delta) * EPUB_MIN_SCROLL_STEP
        : delta
    try {
      if (renderer.scrolled !== true) {
        // 分页模式没有可滚动内容：一次输入只翻一页，且不跨章。
        return await this.trackViewportNavigation(this.pageStep(step > 0 ? "next" : "previous"))
      }
      this.scrollWithinChapter(step)
      return { ok: true }
    } catch (error) {
      if (isAbortError(error)) {
        return fail("滚动已取消。", true)
      }
      return fail(describeError(error), true)
    }
  }

  /**
   * 分页模式下只翻当前章的一页。
   *
   * foliate paginator 在章节首尾各保留一张空白页，正文页范围是
   * 1..pages-2；到达边界后直接返回，绝不调用 `renderer.next/prev`，
   * 因为 paginator 的 `#turnPage` 在边界会自动 `goTo` 相邻章节。
   */
  private async pageStep(
    direction: "previous" | "next",
  ): Promise<ReaderEngineResult> {
    const renderer = this.view?.renderer
    if (renderer === undefined || renderer === null) {
      return fail("阅读引擎尚未就绪。", true)
    }
    try {
      const { page, pages } = renderer
      if (!Number.isFinite(page) || !Number.isFinite(pages) || pages <= 2) {
        return { ok: true }
      }
      if (direction === "next") {
        if (renderer.atEnd || page >= pages - 2) {
          return { ok: true }
        }
        await renderer.next()
        return { ok: true }
      }
      if (renderer.atStart || page <= 1) {
        return { ok: true }
      }
      await renderer.prev()
      return { ok: true }
    } catch (error) {
      if (isAbortError(error)) {
        return fail("翻页已取消。", true)
      }
      return fail(describeError(error), true)
    }
  }

  private get horizontalScroll(): boolean {
    const renderer = this.view?.renderer
    return renderer != null && "scrollProp" in renderer && renderer.scrollProp === "scrollLeft"
  }

  getScrollExtent(): number {
    const dimension = this.horizontalScroll ? "width" : "height"
    const container = this.paginatorContainer()
    const extent = this.horizontalScroll ? container?.clientWidth : container?.clientHeight
    return extent || this.viewport?.[dimension] || this.host?.getBoundingClientRect()[dimension] || 0
  }

  private scrollWithinChapter(step: number): void {
    const container = this.paginatorContainer()
    if (!container) return
    const horizontal = this.horizontalScroll
    const max = horizontal ? container.scrollWidth - container.clientWidth
      : container.scrollHeight - container.clientHeight
    const index = this.currentIndex()
    const now = performance.now()
    const offset = horizontal ? -container.scrollLeft : container.scrollTop
    const base = this.wheelTargetIndex === index && now - this.wheelLastAt <= EPUB_WHEEL_SETTLE_MS
      ? this.wheelTargetOffset : offset
    const target = Math.max(0, Math.min(max, base + step))
    if (Math.abs(base - target) <= 0.5) return
    this.wheelTargetIndex = index
    this.wheelTargetOffset = target
    this.wheelLastAt = now
    container.scrollTo(horizontal
      ? { left: -target, behavior: "smooth" }
      : { top: target, behavior: "smooth" })
  }

  /**
   * wheel 事件统一处理。分页模式用 200ms 锁合并一次触控板手势并翻一页；
   * 滚动模式按像素滚动当前章，到本章首尾即停，不跨章。
   */
  private readonly handleWheel = (event: WheelEvent): void => {
    if (!this.mounted || this.disposed) {
      return
    }
    // 修饰键滚动保留给浏览器（缩放/历史导航）。
    if (event.ctrlKey || event.metaKey) {
      return
    }
    const renderer = this.view?.renderer
    if (renderer === undefined || renderer === null) {
      return
    }
    const delta =
      Math.abs(event.deltaY) >= Math.abs(event.deltaX)
        ? event.deltaY
        : this.horizontalScroll && renderer.scrolled ? -event.deltaX : event.deltaX
    if (!Number.isFinite(delta) || delta === 0) {
      return
    }
    const height = this.getScrollExtent()
    if (renderer.scrolled === true) {
      const now = performance.now()
      // 滚动模式：保留滚轮/触控板原生长度，clamp 到 24–160px。
      // 触控板的细碎 delta 先攒到最小步长再滚，避免每帧都被放大成 24px。
      const pixels = readerWheelDeltaPixels(delta, event.deltaMode, height)
      if (pixels === 0) {
        return
      }
      event.preventDefault()
      if (
        Math.sign(pixels) !== Math.sign(this.scrollWheelAccum) ||
        now - this.scrollWheelLastAt > EPUB_WHEEL_SETTLE_MS
      ) {
        this.scrollWheelAccum = 0
      }
      this.scrollWheelLastAt = now
      this.scrollWheelAccum += pixels
      if (Math.abs(this.scrollWheelAccum) < READER_WHEEL_MIN_STEP) {
        return
      }
      const step = readerWheelScrollStep(this.scrollWheelAccum, 0, height)
      this.scrollWheelAccum = 0
      if (step === 0) {
        return
      }
      this.cancelReflowRestore()
      this.scrollWithinChapter(step)
      return
    }
    const scaled = readerWheelDeltaPixels(delta, event.deltaMode, height)
    if (scaled === 0) {
      return
    }
    // 分页模式必须阻止默认链式滚动，否则外层容器会跟着动。
    event.preventDefault()
    const now = performance.now()
    if (now < this.wheelLockUntil) {
      return
    }
    if (now - this.wheelLastAt > EPUB_WHEEL_LOCK_MS) {
      this.wheelAccum = 0
    }
    this.wheelLastAt = now
    this.wheelAccum += scaled
    // 一次鼠标滚轮通常远超阈值；触控板的小 delta 需要累积。
    const threshold = Math.max(24, Math.min(120, readerScreenScrollStep(height) * 0.1))
    if (Math.abs(this.wheelAccum) < threshold) {
      return
    }
    const direction = this.wheelAccum > 0 ? "next" : "previous"
    this.wheelAccum = 0
    this.wheelLockUntil = now + EPUB_WHEEL_LOCK_MS
    this.cancelReflowRestore()
    void this.pageStep(direction)
  }

  private syncNativeIndicator(doc: Document) {
    const container = doc.defaultView?.frameElement?.parentElement?.parentElement
    if (container) {
      // 分页器在封闭的 shadow root 内，应用样式无法直接选中此节点。
      container.style.scrollbarWidth = this.settings.pagination === "scroll" &&
        this.host?.closest("[data-reader-mobile]") && !this.horizontalScroll ? "none" : ""
      if (this.browserDocumentScroll &&
        this.settings.pagination === "scroll" && !this.horizontalScroll) {
        container.style.overflow = "hidden"
      } else if (container.style.overflow === "hidden") {
        container.style.overflow = ""
      }
    }
  }

  verticalScrollTarget(): HTMLElement | null {
    return this.view?.renderer?.scrolled && !this.horizontalScroll ? this.paginatorContainer() : null
  }

  seekVerticalOffset(top: number) {
    const container = this.verticalScrollTarget()
    const doc = this.currentContentDocument()
    if (!container || !doc || this.hasActiveContentSelection()) return
    this.cancelReflowRestore()
    this.contentDocuments.get(doc)?.startScroll()
    this.wheelTargetIndex = -1
    container.scrollTop = top
  }

  /** iframe → #view → paginator 的 #container（closed shadow root 内）。 */
  private paginatorContainer(): HTMLElement | null {
    const frame = this.currentContentDocument()?.defaultView?.frameElement
    const container = frame?.parentElement?.parentElement
    return container instanceof HTMLElement ? container : null
  }

  /**
   * 内容区导航键在转发给 Shell 前先阻止默认行为（iframe 内插入点/原生滚动），
   * 但不在引擎里执行翻页：Shell 是唯一翻页入口，避免按键触发两次。
   */
  private suppressNavigationKeyDefault(
    event: KeyboardEvent,
    doc: Document,
  ): void {
    if (event.defaultPrevented || event.isComposing) {
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    // Shift+方向键是键盘扩选，必须保留浏览器默认行为；
    // Shift+Space 是“上一页”，仍要阻止默认的向上滚动。
    if (event.shiftKey && event.key !== " ") {
      return
    }
    if (
      !EPUB_SCROLL_KEYS.has(event.key) &&
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight"
    ) {
      return
    }
    const target = event.target
    const element =
      target !== null && typeof target === "object" && "closest" in target
        ? (target as Element)
        : null
    if (
      element?.closest(
        "a[href],button,input,textarea,select,label,[contenteditable],[role='button'],[role='slider']",
      ) != null
    ) {
      return
    }
    const selection = doc.getSelection()
    if (selection !== null && !selection.isCollapsed) {
      // 键盘扩选期间保留浏览器默认的选区扩展。
      return
    }
    // 只阻止默认：Shell 收到转发的 keydown 后决定翻页或滚动。
    event.preventDefault()
  }

  handleViewportChange(metrics: ReaderViewportMetrics): void {
    this.viewport = metrics
    if (this.view === null) {
      return
    }
    const reflowTarget = this.visibleReflowLocation()
    this.applyViewAttributes()
    this.applyZoomTransform()
    const generation = this.cancelReflowRestore()
    const schedule = (target: ReaderLocation | null) => {
      if (this.reflowGeneration !== generation || this.hasActiveContentSelection()) return
      this.reflowTimer = window.setTimeout(() => {
        this.reflowTimer = null
        const view = this.view
        if (view === null || this.hasActiveContentSelection()) return
        try {
          view.renderer.render()
        } catch {
          // renderer 尚未完成首章加载时没有可重排内容。
        }
        this.scheduleReflowRestore(target)
      }, 120)
    }
    if (this.viewportNavigation === null) {
      schedule(reflowTarget)
    } else {
      // 正在跳章时等待真实位置，避免视口重排将旧章节重新排进导航队列。
      const scheduleAfterNavigation = () => schedule(this.lastLocation)
      void this.viewportNavigation.then(scheduleAfterNavigation, scheduleAfterNavigation)
    }
  }

  async retrySection(index?: number): Promise<ReaderEngineResult> {
    const target = index ?? this.currentIndex()
    if (target < 0) {
      return fail("没有可重试的章节。", true)
    }
    return this.enqueueNavigation(async (epoch) => {
      if (epoch !== this.navigationEpoch) {
        return superseded
      }
      if (!this.ensureMounted()) {
        return fail("阅读引擎尚未挂载。", true)
      }
      await this.rebuildSection(target)
      return this.chapterErrors.has(target)
        ? fail(this.chapterErrors.get(target) ?? "章节仍未能加载。", true)
        : { ok: true }
    })
  }

  private ensureMounted(): boolean {
    return this.mounted && this.view !== null && this.book !== null
  }

  private trackViewportNavigation<T>(task: Promise<T>): Promise<T> {
    this.viewportNavigation = task
    const finish = () => {
      if (this.viewportNavigation === task) this.viewportNavigation = null
    }
    void task.then(finish, finish)
    return task
  }

  private enqueueNavigation(
    operation: (epoch: number, signal: AbortSignal) => Promise<ReaderEngineResult>,
  ): Promise<ReaderEngineResult> {
    const epoch = ++this.navigationEpoch
    this.navigationAbort?.abort()
    const controller = new AbortController()
    this.navigationAbort = controller
    for (const index of this.chapterLoads.keys()) this.abortChapter(index)
    const run = Promise.allSettled([this.navigationQueue, this.viewportNavigation])
      .then(async () => {
        if (controller.signal.aborted) return superseded
        this.renderingEpoch = epoch
        try {
          const result = await operation(epoch, controller.signal)
          return controller.signal.aborted ? superseded : result
        } catch (error) {
          if (controller.signal.aborted) return superseded
          throw error
        } finally {
          this.renderingEpoch = null
          if (this.navigationAbort === controller) this.navigationAbort = null
        }
      })
    this.navigationQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return this.trackViewportNavigation(run)
  }

  private async goToAnchor(
    payload: {
      spineIndex: number
      resourceId: string
      href: string
      anchorId: string | null
      textQuote: { exact: string; prefix: string; suffix: string } | null
      chapterProgress: number
    },
  ): Promise<ReaderEngineResult> {
    const book = this.book
    const view = this.view
    if (book === null || view === null) {
      return fail("阅读引擎尚未就绪。", true)
    }
    const index = resolvePayloadIndex(book, payload)
    if (index < 0) {
      return fail("定位指向的章节不在当前清单中。", false)
    }
    try {
      const previousDocument = this.currentContentDocument()
      await view.renderer.goTo({
        index,
        anchor: anchorForPayload(payload),
      })
      // 同 restore：跨章节 goTo 后 renderer 的当前文档已经切换，
      // 需要重新注入阅读样式（字号/字重/颜色）。
      if (this.currentContentDocument() !== previousDocument) {
        this.applyReaderStyles()
      }
      if (this.chapterErrors.has(index)) {
        return fail(this.chapterErrors.get(index) ?? "章节加载失败。", true)
      }
      return { ok: true }
    } catch (error) {
      return fail(describeError(error), true)
    }
  }

  subscribeSelection(listener: (selection: ReaderSelection | null) => void): () => void {
    this.selectionListeners.add(listener)
    return () => this.selectionListeners.delete(listener)
  }

  getSelection(): ReaderSelection | null {
    const doc = this.currentContentDocument()
    const index = this.currentIndex()
    const frame = doc?.defaultView?.frameElement
    const selection = doc?.getSelection()
    if (!doc || !frame || !selection?.rangeCount || selection.isCollapsed || this.chapterErrors.has(index)) return null
    const original = selection.getRangeAt(0)
    if (!doc.body.contains(original.startContainer) || !doc.body.contains(original.endContainer)) return null
    const map = epubTextMap(doc)
    const range = map.range(map.offset(original.startContainer, original.startOffset), map.offset(original.endContainer, original.endOffset))
    if (range === null) return null
    const quote = range.toString()
    if (!quote.trim()) return null
    const location = this.locationForRange(index, range)
    if (location?.locatorType !== "epub-cfi") return null
    const rects = range.getClientRects()
    const outer = frame.getBoundingClientRect()
    const scaleX = outer.width / Math.max(1, doc.documentElement.clientWidth)
    const scaleY = outer.height / Math.max(1, doc.documentElement.clientHeight)
    // 分页后原生选区仍可延伸到另一栏。只移动操作浮层，不截断原文或更改 CFI。
    const page = this.view?.renderer.scrolled === false ? this.host?.getBoundingClientRect() : null
    const bounds = page ? Array.from(rects).find(box =>
      outer.left + box.left * scaleX < page.right && outer.left + box.right * scaleX > page.left &&
      outer.top + box.top * scaleY < page.bottom && outer.top + box.bottom * scaleY > page.top
    ) : rects[0]
    if (!bounds) return null
    const manifest = this.manifest
    const entries = manifest ? flattenToc(manifest.toc) : []
    const start = range.cloneRange()
    start.collapse(true)
    const tocId = findEpubTocEntryInRange(entries, location.locatorPayload, doc, start)
    const fallback = manifest ? findCurrentTocEntry(manifest, entries, location, true) : null
    const sectionId = tocId ?? (fallback?.item.fragment === "" ? fallback.id : null)
    return {
      location, quote, rects: [],
      sectionPath: sectionId !== null ? sectionId.split(".").map(Number) : undefined,
      left: outer.left + bounds.left * scaleX,
      top: outer.top + bounds.top * scaleY,
    }
  }

  private locationForRange(index: number, range: Range): ReaderLocation | null {
    const section = this.manifest?.formatData.spine[index]
    const view = this.view
    if (!section || !view) return null
    const fractions = view.getSectionFractions()
    return locationFromRelocate({
      index, range, cfi: view.getCFI(index, range), reason: "anchor",
      fraction: fractions[index],
    }, section, fractions)
  }

  async * searchText(query: string, signal: AbortSignal): AsyncGenerator<{
    matches: EpubSearchMatch[]; found: number; completed: number; total: number; failed: boolean
  }> {
    const manifest = this.manifest
    const resources = this.resources
    if (!manifest || !resources) return
    const spine = manifest.formatData.spine
    const lowerASCII = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase())
    const needle = lowerASCII(epubSearchWhitespace(query))
    if (!needle) return
    let count = 0
    const limit = 1000
    for (const [index, section] of spine.entries()) {
      signal.throwIfAborted()
      if (manifest !== this.manifest) return
      const matches: EpubSearchMatch[] = []
      let found = 0
      let failed = false
      try {
        const doc = index === this.currentIndex() && !this.chapterErrors.has(index)
          ? this.currentContentDocument()
          : null
        const textDoc = doc ?? await readChapterText({
          manifest, resources, index, publisherCssMode: this.publisherMode, signal,
        })
        signal.throwIfAborted()
        if (manifest !== this.manifest) return
        const map = epubTextMap(textDoc)
        const indexText = map.searchIndex()
        const haystack = lowerASCII(indexText.text)
        const chapter = epubSectionLabels(manifest, index, textDoc)[0]?.titles.join(" / ") || `第 ${section.index + 1} 章`
        for (let offset = haystack.indexOf(needle); offset >= 0;
          offset = haystack.indexOf(needle, offset + needle.length)) {
          found++
          if (count >= limit) continue
          const [start, end] = indexText.rawRange(offset, offset + needle.length)
          const range = map.range(start, end)
          const location = range && this.locationForRange(index, range)
          if (!location) continue
          // 给 CFI 恢复失败的情形保留正文引文与稳定章内比例。
          if (location.locatorType === "epub-cfi") {
            location.locatorPayload.textQuote = textQuoteFromRange(range ?? undefined)
            location.locatorPayload.chapterProgress = start / Math.max(1, map.text.length)
          }
          matches.push({
            location,
            chapter,
            snippet: [
              offset > 40 ? "…" : "",
              epubSearchWhitespace(indexText.text.slice(Math.max(0, offset - 40), offset + needle.length + 64)),
              offset + needle.length + 64 < indexText.text.length ? "…" : "",
            ].join(""),
          })
          count++
        }
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw error
        failed = true
      }
      yield { matches, found, completed: index + 1, total: spine.length, failed }
    }
  }

  async previewRangePage(page: number, signal: AbortSignal): Promise<EpubRangePreview> {
    const { manifest, resources } = this
    if (!manifest || !resources) throw new Error("章节尚未就绪。")
    const section = epubVirtualPageSection(epubVirtualLayout(manifest), page)
    if (!section) throw new Error("逻辑页超出正文。")
    const { index, offset, count } = section
    const doc = await readChapterText({ manifest, resources, index, signal, capturePreviewImages: true,
      publisherCssMode: this.publisherMode })
    const map = epubPreviewTextMap(doc)
    let [start, end] = epubVirtualPageSpan(map.text.length, offset, count)
    const text = map.text.slice(Math.max(0, start), end).trim()
    if (text) {
      // 保留代理对，避免把辅助平面的字符截成两半。
      if (/[\uDC00-\uDFFF]/.test(map.text[start] ?? "")) start--
      if (/[\uDC00-\uDFFF]/.test(map.text[end] ?? "")) end++
      let previewEnd = Math.min(end, start + 4000)
      if (/[\uDC00-\uDFFF]/.test(map.text[previewEnd] ?? "")) previewEnd--
      const range = map.range(start, previewEnd)
      const location = range && this.locationForRange(index, range)
      if (!range || !location) throw new Error("无法定位这段正文。")
      if (location.locatorType === "epub-cfi") {
        location.locatorPayload.textQuote = textQuoteFromRange(range)
        location.locatorPayload.chapterProgress = start / map.text.length
      }
      return { kind: "text", text: map.text.slice(start, previewEnd), clipped: previewEnd < end, location }
    }
    const images = [...doc.body.querySelectorAll("img, svg")].filter(element => !element.parentElement?.closest("svg"))
    const [imageIndex] = epubVirtualPageSpan(images.length, offset, count)
    const image = images[imageIndex]
    if (!image) throw new Error("这处正文没有可预览内容。")
    const range = doc.createRange()
    range.setStart(image, 0)
    range.collapse(true)
    const location = this.locationForRange(index, range)
    if (location?.locatorType !== "epub-cfi") throw new Error("无法定位这张图。")
    // 含子元素时以 /0 定位到整幅图，分页器会用图片外框。
    if (image.childElementCount > 0) {
      const cfi = location.locatorPayload.cfi
      location.locatorPayload.cfi = `${cfi.slice(0, -1)}/0)`
    }
    const blob = await readChapterPreviewImage(image, resources, signal)
    return { kind: "image", blob, location }
  }

  setReadingAnnotations(items: ReaderAnnotation[]): void {
    this.annotations = items
    this.paintAnnotations()
  }

  private paintAnnotations(): void {
    const view = this.view
    if (!view) return
    for (const { doc, index, overlayer } of view.renderer.getContents()) {
      if (!isAnnotationOverlayer(overlayer)) continue
      const previous = this.annotationKeys.get(overlayer) ?? new Set<string>()
      for (const key of previous) overlayer.remove(key)
      const current = new Set<string>()
      if (this.chapterErrors.has(index)) continue
      for (const item of this.annotations) {
        if (!item.available || !item.highlighted || item.location.locatorType !== "epub-cfi" ||
          item.location.locatorPayload.spineIndex !== index) continue
        const key = `iread-${item.id}`
        try {
          const resolved = this.book?.resolveCFI(item.location.locatorPayload.cfi)
          const range = resolved?.anchor(doc)
          if (!range || normalizeAnnotationQuote(range.toString()) !== normalizeAnnotationQuote(item.quote)) continue
          overlayer.add(key, range, rects => drawAnnotationRects(rects, item.color))
          current.add(key)
        } catch {
          // 无法解析的范围仍可在列表查看。
        }
      }
      this.annotationKeys.set(overlayer, current)
    }
  }

  getReadingCoverageSample(): ReadingCoverageSample | null {
    const manifest = this.manifest
    const range = this.view?.lastLocation?.range
    const index = this.currentIndex()
    const doc = this.currentContentDocument()
    if (!manifest || !range || !doc || this.pinchActive || this.chapterErrors.has(index) ||
      range.startContainer.ownerDocument !== doc || !doc.body.contains(range.startContainer)) return null
    if (this.coverageCache?.range === range && this.coverageCache.index === index) return this.coverageCache.sample
    const map = epubTextMap(doc)
    const start = map.offset(range.startContainer, range.startOffset)
    const end = map.offset(range.endContainer, range.endOffset)
    const layout = epubVirtualLayout(manifest)
    const hasText = map.text.trim().length > 0
    if (end <= start || !hasText) {
      const outer = doc.defaultView?.frameElement?.getBoundingClientRect()
      const viewport = this.paginatorContainer()?.getBoundingClientRect()
      if (!outer || !viewport) return null
      const scaleX = outer.width / Math.max(1, doc.documentElement.clientWidth)
      const scaleY = outer.height / Math.max(1, doc.documentElement.clientHeight)
      const ranges: ReadingCoverageSample["ranges"] = []
      for (const [position, image] of Array.from(doc.images).entries()) {
        if (!image.complete || !image.naturalWidth) continue
        const bounds = image.getBoundingClientRect()
        if (!bounds.width || !bounds.height ||
          outer.left + bounds.right * scaleX <= viewport.left || outer.left + bounds.left * scaleX >= viewport.right ||
          outer.top + bounds.bottom * scaleY <= viewport.top || outer.top + bounds.top * scaleY >= viewport.bottom) continue
        const page = hasText
          ? epubVirtualPage(layout, index, start, map.text.length)
          : epubVirtualPage(layout, index, position, doc.images.length)
        ranges.push([page, page])
      }
      return ranges.length ? { total: layout.total, ranges, sections: epubSectionLabels(manifest, index, doc) } : null
    }
    const sample: ReadingCoverageSample = {
      total: layout.total,
      ranges: [[epubVirtualPage(layout, index, start, map.text.length),
        epubVirtualPage(layout, index, end - 1, map.text.length)]],
      sections: epubSectionLabels(manifest, index, doc),
    }
    this.coverageCache = { range, index, sample }
    return sample
  }

  private currentContentDocument(): Document | null {
    const contents = this.view?.renderer?.getContents?.() ?? []
    return contents[0]?.doc ?? null
  }

  private currentIndex(): number {
    const contents = this.view?.renderer?.getContents?.() ?? []
    const index = contents[0]?.index
    if (typeof index === "number" && index >= 0) {
      return index
    }
    const location = this.lastLocation
    if (
      location !== null &&
      (location.locatorType === "epub-cfi" ||
        location.locatorType === "epub-anchor")
    ) {
      return location.locatorPayload.spineIndex
    }
    return -1
  }

  private async loadChapter(index: number): Promise<string> {
    const manifest = this.manifest
    const resources = this.resources
    if (manifest === null || resources === null) {
      const fallback = createErrorChapter("阅读引擎尚未挂载。")
      return fallback.objectUrl
    }
    if (this.prefetchReady && index !== this.prefetchIndex) {
      const section = manifest.formatData.spine[index]
      const entry = section && resources.bySpineItem(section)
      const key = entry ? resourceKeyId(epubResourceKey(manifest.bookId, manifest.fileVersion, entry.resourceId, entry.href)) : null
      if (key !== this.prefetchKey) this.cancelChapterPrefetch()
    }
    const token = (this.chapterTokens.get(index) ?? 0) + 1
    this.chapterTokens.set(index, token)
    this.abortChapter(index)
    const controller = new AbortController()
    this.chapterLoads.set(index, { abort: controller, token })
    for (const [otherIndex, state] of this.chapterLoads) {
      if (otherIndex !== index) {
        state.abort.abort()
        this.chapterLoads.delete(otherIndex)
      }
    }
    let onAbort: () => void = () => undefined
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError())
      controller.signal.addEventListener("abort", onAbort, { once: true })
    })
    try {
      const building = buildChapter({
        manifest,
        resources,
        index,
        publisherCssMode: this.publisherMode,
        signal: controller.signal,
      }).then(built => {
        if (controller.signal.aborted) {
          this.releaseBuilt(built)
          throw abortError()
        }
        return built
      })
      const built = await Promise.race([building, cancelled])
      if (
        controller.signal.aborted ||
        token !== this.chapterTokens.get(index)
      ) {
        this.releaseBuilt(built)
        throw abortError()
      }
      const previous = this.builtChapters.get(index)
      if (previous !== undefined) {
        this.releaseBuilt(previous)
      }
      this.builtChapters.set(index, built)
      this.chapterErrors.delete(index)
      if (this.currentIndex() === index) {
        this.hideOverlay()
      }
      return built.objectUrl
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        throw abortError()
      }
      const message = describeError(error)
      if (this.seekRequest?.index === index) {
        // Foliate 对取消会保留旧文档。把真实失败交给进度控件，允许重试。
        this.seekRequest.error = message
        throw abortError()
      }
      this.chapterErrors.set(index, message)
      this.showOverlay(message, index)
      const previous = this.builtChapters.get(index)
      if (previous !== undefined) {
        this.releaseBuilt(previous)
      }
      const fallback = createErrorChapter(message)
      this.builtChapters.set(index, fallback)
      return fallback.objectUrl
    } finally {
      controller.signal.removeEventListener("abort", onAbort)
      const state = this.chapterLoads.get(index)
      if (state?.token === token) {
        this.chapterLoads.delete(index)
      }
    }
  }

  private abortChapter(index: number): void {
    const state = this.chapterLoads.get(index)
    if (state !== undefined) {
      state.abort.abort()
      this.chapterLoads.delete(index)
    }
  }

  private unloadChapter(index: number): void {
    for (const entry of [...this.contentDocuments.values()]) { if (entry.index === index) entry.cleanup() }
    this.chapterTokens.set(index, (this.chapterTokens.get(index) ?? 0) + 1)
    this.abortChapter(index)
    const built = this.builtChapters.get(index)
    if (built !== undefined) {
      this.releaseBuilt(built)
      this.builtChapters.delete(index)
    }
    this.chapterErrors.delete(index)
  }

  private releaseBuilt(built: BuiltChapter): void {
    for (const url of built.urls) {
      URL.revokeObjectURL(url)
    }
  }

  private prefetchAdjacent(index: number): void {
    const cache = this.cache
    const manifest = this.manifest
    const resources = this.resources
    if (!this.prefetchReady || !cache || !manifest || !resources || index < 0) return
    if (this.prefetchIndex >= 0 && index !== this.prefetchIndex) this.prefetchDirection = Math.sign(index - this.prefetchIndex)
    this.prefetchIndex = index
    const spine = manifest.formatData.spine
    let target = index + this.prefetchDirection
    while (spine[target] && !spine[target].linear) target += this.prefetchDirection
    const entry = spine[target] && resources.bySpineItem(spine[target])
    const key = entry ? resourceKeyId(epubResourceKey(manifest.bookId, manifest.fileVersion, entry.resourceId, entry.href)) : null
    if (key === this.prefetchKey) return
    this.cancelChapterPrefetch()
    this.prefetchKey = key
    if (entry && !this.chapterErrors.has(index)) {
      const controller = new AbortController()
      this.prefetchAbort = controller
      this.prefetchTimer = window.setTimeout(() => void resources.prefetch(entry, controller.signal), 120)
    }
  }

  private cancelChapterPrefetch(): void {
    window.clearTimeout(this.prefetchTimer)
    this.prefetchTimer = undefined
    this.prefetchAbort?.abort()
    this.prefetchAbort = null
    this.prefetchKey = null
  }

  private releaseAllChapters(): void {
    for (const built of this.builtChapters.values()) {
      this.releaseBuilt(built)
    }
    this.builtChapters.clear()
    this.chapterTokens.clear()
  }

  private createDocument(index: number): Promise<Document> {
    const built = this.builtChapters.get(index)
    if (built !== undefined) {
      return parseBuiltChapter(built)
    }
    return Promise.reject(new Error("章节尚未加载"))
  }

  private async rebuildSection(index: number, reflowTarget = this.lastLocation): Promise<void> {
    const failed = this.chapterErrors.has(index)
    this.unloadChapter(index)
    this.hideOverlay()
    if (this.view === null) {
      return
    }
    const target = this.failedInitialLocation
    const location = target && (target.locatorType === "epub-cfi" || target.locatorType === "epub-anchor") && target.locatorPayload.spineIndex === index
      ? target : failed ? this.anchorLocation(index) : reflowTarget ?? this.anchorLocation(index)
    try {
      await this.reopenView(location)
      if (location === target && !this.chapterErrors.has(index)) this.failedInitialLocation = null
    } catch (error) {
      this.showOverlay(describeError(error), index)
    }
  }

  private anchorLocation(index: number): ReaderLocation | null {
    const section = this.manifest?.formatData.spine[index]
    if (section === undefined) {
      return null
    }
    return {
      locatorType: "epub-anchor",
      progressPercent: 0,
      locatorPayload: {
        locatorVersion: 1,
        spineIndex: index,
        resourceId: section.resourceId,
        href: section.href,
        anchorId: null,
        chapterProgress: 0,
        textQuote: null,
      },
    }
  }

  private async reopenView(location: ReaderLocation | null): Promise<void> {
    const view = this.view
    const book = this.book
    const host = this.host
    if (view === null || book === null || host === null) {
      return
    }
    this.cancelReflowRestore()
    view.removeEventListener("relocate", this.handleRelocate)
    view.removeEventListener("load", this.handleLoad)
    view.removeEventListener("link", this.handleInternalLink)
    view.removeEventListener("external-link", this.handleExternalLink)
    try {
      view.close()
    } catch {
      // 损坏的 renderer 仍需重建。
    }
    view.remove()
    const next = new View()
    this.view = next
    next.style.width = "100%"
    next.style.height = "100%"
    next.style.display = "block"
    next.style.transformOrigin = "0 0"
    next.style.willChange = "transform"
    next.addEventListener("relocate", this.handleRelocate)
    next.addEventListener("load", this.handleLoad)
    next.addEventListener("link", this.handleInternalLink)
    next.addEventListener("external-link", this.handleExternalLink)
    this.attachViewLayer(next)
    this.applyViewAttributes()
    this.bindWheel()
    await next.open(book)
    this.guardRenderer(next)
    this.applyViewAttributes()
    this.applyReaderStyles()
    if (location?.locatorType === "epub-anchor") {
      await this.goToAnchor(location.locatorPayload)
    } else if (location?.locatorType === "epub-cfi" && book.resolveCFI(location.locatorPayload.cfi)) {
      await next.goTo(location.locatorPayload.cfi)
    } else if (location?.locatorType === "epub-cfi") {
      await this.goToAnchor({ ...location.locatorPayload, anchorId: null })
    } else {
      await next.init({ showTextStart: true })
    }
    // init 完成后 renderer 才持有新 iframe；此时再注入一次样式。
    this.applyReaderStyles()
  }

  // 滚动位置的 relocate 会延迟上报。设置变化前从首行取一个文字锚点，
  // 连续拖动期间复用首次锚点，避免从中间布局再次取样而逐步偏离。
  private visibleReflowLocation(scan = false): ReaderLocation | null {
    const current = this.currentIndex()
    const fallback = this.reflowLocation ?? this.lastLocation
    // 章节链接由 foliate 自行导航。新 iframe 刚替换时，异步位置上报可能还属于上一章。
    const local = fallback && (fallback.locatorType === "epub-cfi" || fallback.locatorType === "epub-anchor")
      && fallback.locatorPayload.spineIndex !== current ? this.anchorLocation(current) : fallback
    if (this.reflowLocation) return local
    const renderer = this.view?.renderer
    if (!renderer?.scrolled || this.horizontalScroll) return local
    const content = renderer.getContents()[0]
    if (!content) return local
    const { doc, index } = content
    // 章首可能是封面或空白，必须保留 0，不能跳到首个字或上一次上报的中段。
    if (renderer.start <= 0) return this.anchorLocation(index)
    const body = doc.body.getBoundingClientRect()
    const x = body.left + body.width / 2
    for (const delta of scan ? [1, 10, 22, 38, 64] : [1]) {
      const y = renderer.start + delta
      const point = doc.caretPositionFromPoint?.(x, y)
      const range = point ? doc.createRange() : doc.caretRangeFromPoint?.(x, y)
      if (!range) continue
      if (point) range.setStart(point.offsetNode, point.offset)
      if (range.startContainer.nodeType !== Node.TEXT_NODE || !doc.body.contains(range.startContainer)) continue
      range.collapse(true)
      return this.locationForRange(index, range) ?? local
    }
    return local
  }

  private cancelReflowRestore(): number {
    this.reflowLocation = null
    if (this.reflowTimer !== null) {
      window.clearTimeout(this.reflowTimer)
      this.reflowTimer = null
    }
    // 等待字体的恢复尚未创建计时器，也必须在新操作开始时失效。
    return ++this.reflowGeneration
  }

  private hasActiveContentSelection(): boolean {
    return this.currentContentDocument()?.getSelection()?.isCollapsed === false
  }

  private scheduleReflowRestore(target?: ReaderLocation | null): void {
    this.cancelReflowRestore()
    if (this.hasActiveContentSelection()) return
    const location = target === undefined ? this.lastLocation : target
    this.reflowLocation = location
    this.reflowTimer = window.setTimeout(() => {
      this.reflowTimer = null
      this.reflowLocation = null
      const view = this.view
      if (view === null || this.hasActiveContentSelection()) {
        return
      }
      try {
        view.renderer.render()
      } catch {
        return
      }
      if (location === null || this.viewportNavigation !== null || this.hasActiveContentSelection()) {
        return
      }
      if ((location.locatorType === "epub-cfi" || location.locatorType === "epub-anchor") &&
        location.locatorPayload.spineIndex !== this.currentIndex()) return
      void this.restore(location)
    }, 160)
  }

  private currentLayout(): ReturnType<typeof computeLayout> {
    const hostWidth =
      this.host?.getBoundingClientRect().width ?? this.viewport?.width ?? 0
    const hostHeight =
      this.host?.getBoundingClientRect().height ?? this.viewport?.height ?? 0
    return computeLayout(
      this.settings,
      hostWidth > 0 ? hostWidth : 720,
      hostHeight > 0 ? hostHeight : 960,
      !!this.host?.closest('[data-reader-mobile]'),
    )
  }

  private applyViewAttributes(): void {
    const view = this.view
    if (view === null) {
      return
    }
    const renderer = view.renderer
    if (renderer === undefined) {
      return
    }
    const layout = this.currentLayout()
    view.setAttribute(
      "flow",
      this.settings.pagination === "scroll" ? "scrolled" : "paginated",
    )
    // 翻页动画由 Paginator 读取，View 不转发该属性。
    const animated = this.settings.animation === "light" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    view.toggleAttribute("animated", animated)
    renderer.toggleAttribute("animated", animated)
    renderer.style.width = `calc(100% + ${layout.outerPadding * 2}px)`
    renderer.style.marginInline = `${-layout.outerPadding}px`
    renderer.setAttribute("flow", this.settings.pagination === "scroll" ? "scrolled" : "paginated")
    renderer.setAttribute("margin", `${layout.margin}px`)
    if (layout.maxBlockSize !== null) {
      renderer.setAttribute("max-block-size", `${layout.maxBlockSize}px`)
    } else {
      renderer.removeAttribute("max-block-size")
    }
    renderer.setAttribute("max-column-count", String(layout.columns))
    renderer.setAttribute("gap", `${layout.gapPercent}%`)
    // 此属性会让 foliate 立即测量布局，应在栏数、间隙和边距全部就位后写入。
    renderer.setAttribute("max-inline-size", `${layout.maxInlineSize}px`)
    for (const doc of this.contentDocuments.keys()) {
      this.syncNativeIndicator(doc)
      this.applyContentTouchAction(doc)
    }
  }

  private applyReaderStyles(): void {
    const renderer = this.view?.renderer
    if (renderer === undefined) {
      return
    }
    renderer.setStyles(["", buildReaderCss(this.settings)])
  }

  private readonly handleRelocate = (event: Event): void => {
    if (this.seekRequest?.measuring) return
    if (this.renderingEpoch !== null && this.renderingEpoch !== this.navigationEpoch) return
    const detail = (event as CustomEvent<FoliateRelocateDetail>).detail
    const manifest = this.manifest
    const index =
      typeof detail.index === "number"
        ? detail.index
        : detail.section?.current
    if (manifest === null || typeof index !== "number") {
      return
    }
    const section = manifest.formatData.spine[index]
    if (section === undefined || this.chapterErrors.has(index)) {
      return
    }
    const fractions = this.view?.getSectionFractions() ?? []
    const renderer = this.view?.renderer
    // foliate 的 detail.fraction 是当前页终点；进度必须用页起点，否则末页会
    // 虚高到章节 100%，重排改变页数后同一段落还会回退。
    const visibleFraction =
      renderer === undefined
        ? null
        : relocateProgressFraction({
            index,
            fraction: detail.fraction,
            sectionFractions: fractions,
            scrolled: renderer.scrolled,
            page: renderer.page,
            pages: renderer.pages,
            atEnd: renderer.atEnd && (!renderer.scrolled || renderer.end >= renderer.viewSize - 1),
          })
    const relocateDetail =
      visibleFraction === null
        ? { ...detail, index }
        : { ...detail, index, fraction: visibleFraction }
    const location = locationFromRelocate(
      relocateDetail,
      {
        index: section.index,
        resourceId: section.resourceId,
        href: section.href,
        cfiBase: section.cfiBase,
      },
      fractions,
    )
    if (performance.now() < this.zoomGuardUntil) {
      // 缩放期间 paginator 的 page/pages 会因祖先 transform 漂移，scroll 事件
      // 可能算出错误的 fraction 和内部锚点；此时不发布位置，保留旧 CFI。
      return
    }
    const previous = this.lastLocation
    if (index === this.prefetchIndex && previous && (detail.reason === "page" || detail.reason === "scroll")) {
      const direction = Math.sign(location.progressPercent - previous.progressPercent)
      if (direction) this.prefetchDirection = direction
    }
    this.lastLocation = location
    this.emitLocation(location)
    this.prefetchAdjacent(index)
  }

  private readonly handleLoad = (event: Event): void => {
    const detail = (event as CustomEvent<FoliateLoadDetail>).detail
    // 旧章尺寸变化（包括跨章加载期间的最后一次 ResizeObserver）不能延迟把读者拉回上一章。
    this.cancelReflowRestore()
    this.applyReaderStyles()
    if (detail.doc.querySelector("script, iframe, object, embed, base, form") !== null) {
      this.showOverlay("章节包含未清理的活动内容，已停止显示。", detail.index)
      return
    }
    this.bindContentDocument(detail.doc, detail.index)
    for (const listener of this.selectionListeners) listener(null)
    window.requestAnimationFrame(() => {
      if (detail.doc === this.currentContentDocument()) this.paintAnnotations()
    })
    if (this.chapterErrors.has(detail.index)) {
      this.showOverlay(
        this.chapterErrors.get(detail.index) ?? "章节加载失败。",
        detail.index,
      )
    } else {
      this.hideOverlay()
    }
  }

  private readonly handleExternalLink = (event: Event): void => {
    event.preventDefault()
  }

  subscribeFootnote(listener: (origin: ReaderLocation) => void): () => void {
    this.footnoteListeners.add(listener)
    return () => this.footnoteListeners.delete(listener)
  }

  private readonly handleInternalLink = (event: Event): void => {
    this.cancelReflowRestore()
    this.currentContentDocument()?.getSelection()?.removeAllRanges()
    const anchor = (event as CustomEvent<{ a?: Element }>).detail?.a
    if (!anchor || !noteLink(anchor)) return
    const origin = this.getSeekOrigin()
    if (origin) for (const notify of this.footnoteListeners) notify(origin)
  }

  private emitLocation(location: ReaderLocation): void {
    let key: string
    if (location.locatorType === "epub-cfi") {
      key = `${location.locatorPayload.spineIndex}:${location.locatorPayload.cfi}:${Math.round(location.progressPercent * 10)}`
    } else if (location.locatorType === "epub-anchor") {
      key = `${location.locatorPayload.spineIndex}:${location.locatorPayload.chapterProgress}:${Math.round(location.progressPercent * 10)}`
    } else {
      key = `${location.locatorType}:${Math.round(location.progressPercent * 10)}`
    }
    if (key === this.lastEmittedKey) {
      return
    }
    this.lastEmittedKey = key
    if (this.host !== null) {
      if (location.locatorType === "epub-cfi") {
        this.host.dataset.epubCfi = location.locatorPayload.cfi
      } else {
        delete this.host.dataset.epubCfi
      }
      this.host.dataset.epubProgress = location.progressPercent.toFixed(3)
    }
    for (const listener of this.listeners) {
      try {
        listener(location)
      } catch {
        // 订阅方错误不得中断阅读引擎。
      }
    }
  }

  private showOverlay(message: string, index?: number): void {
    const host = this.host
    if (host === null) {
      return
    }
    this.hideOverlay()
    const overlay = document.createElement("div")
    overlay.setAttribute("role", "alert")
    const target = index ?? this.currentIndex()
    if (target >= 0) overlay.dataset.chapterIndex = String(target)
    overlay.style.position = "absolute"
    overlay.style.inset = "0"
    overlay.style.display = "flex"
    overlay.style.flexDirection = "column"
    overlay.style.alignItems = "center"
    overlay.style.justifyContent = "center"
    overlay.style.gap = "0.75rem"
    overlay.style.padding = "1.5rem"
    overlay.style.textAlign = "center"
    overlay.style.background = "var(--background, Canvas)"
    overlay.style.color = "var(--foreground, CanvasText)"
    overlay.style.zIndex = "5"
    if (getComputedStyle(host).position === "static") {
      host.style.position = "relative"
    }
    const title = document.createElement("p")
    title.textContent = "本章节未能加载"
    title.style.margin = "0"
    title.style.fontWeight = "600"
    const description = document.createElement("p")
    description.textContent = message
    description.style.margin = "0"
    description.style.maxWidth = "32rem"
    const retry = document.createElement("button")
    retry.type = "button"
    retry.textContent = "重试"
    retry.style.border = "1px solid var(--border, currentColor)"
    retry.style.borderRadius = "0.5rem"
    retry.style.padding = "0.4rem 0.9rem"
    retry.style.background = "var(--card, transparent)"
    retry.style.color = "inherit"
    retry.style.cursor = "pointer"
    retry.addEventListener("click", () => {
      if (target >= 0) {
        void this.retrySection(target)
      }
    })
    overlay.append(title, description, retry)
    host.append(overlay)
    this.overlay = overlay
  }

  getFailedChapterIndex(): number | null {
    const index = Number(this.overlay?.dataset.chapterIndex)
    return Number.isInteger(index) && index >= 0 ? index : null
  }

  private hideOverlay(): void {
    this.overlay?.remove()
    this.overlay = null
  }
}

export function createEpubReaderEngine(
  options?: EpubReaderEngineOptions,
): EpubReaderEngine {
  return new EpubEngine(options)
}

/** 供集成方在渲染前判断固定布局；不触发任何网络请求。 */
export function isEpubFixedLayout(manifest: EpubReaderManifest): boolean {
  return fixedLayoutReason(manifest) !== null
}

export function epubCfiIsValid(cfi: string): boolean {
  if (!CFI.isCFI.test(cfi)) {
    return false
  }
  try {
    CFI.parse(cfi)
    return true
  } catch {
    return false
  }
}
