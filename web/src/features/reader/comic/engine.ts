import { displayOffset, measureMargins, originalOffset, type Margins } from "./margins"
import type { ReadingCoverageSample } from "../reading-tools"
import type {
  ReaderCapabilities,
  ReaderEngineResult,
  ReaderMountOptions,
  ReaderViewportMetrics,
} from "../shell/engine"
import type { BookFormat } from "@/features/library/types"
import type {
  ComicPage,
  ComicReaderManifest,
  ReaderLocation,
  ReaderManifest,
} from "../types"

import { ComicManifestIndex, comicManifestIndex } from "./manifest"
import {
  adjacentPage,
  clampPage,
  comicLocation,
  computeComicBox,
  originalAvailable,
  preloadCandidates,
  visiblePages,
  visualSpread,
} from "./pagination"
import { ComicPageLoader, type LoadedComicPage } from "./resources"
import { comicPageKey, renderKeyId } from "../cache/resource-key"
import {
  COMIC_GAP_PIXELS,
  ComicReaderError,
  ComicPageError,
  isAbortError,
  normalizeComicSettings,
  type ComicReaderEngine as ComicReaderEngineContract,
  type ComicReaderEngineOptions,
  type ComicReaderSettings,
  type ComicVariant,
} from "./types"

const CAPABILITIES: ReaderCapabilities = {
  canRender: true,
  canNavigate: true,
  canSearch: false,
  canZoom: true,
  features: ["bookmarks", "settings", "page-navigation", "zoom"],
  unavailableReason: "",
}

const VIEWPORT_FRAME_DELAY = 90
const COMIC_MIN_ZOOM = 0.5
const COMIC_MAX_ZOOM = 3

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return 1
  }
  return Math.min(COMIC_MAX_ZOOM, Math.max(COMIC_MIN_ZOOM, value))
}

function fail(reason: string, retryable = false): ReaderEngineResult {
  return { ok: false, reason, retryable }
}

function describeError(error: unknown): string {
  if (error instanceof ComicReaderError || error instanceof ComicPageError) {
    return error.message
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }
  return "未知错误，请重试。"
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  element.className = className
  if (text !== undefined) {
    element.textContent = text
  }
  return element
}

interface PageSlot {
  element: HTMLElement
  page: number
  pending: HTMLElement | null
  error: HTMLElement | null
  image: HTMLImageElement | null
  variant: ComicVariant | null
  load: { variant: ComicVariant; promise: Promise<void> } | null
  renderKey: string | null
}

interface PointerCandidate {
  pointerId: number
  x: number
  y: number
  startedAt: number
}

export class ComicReaderEngine implements ComicReaderEngineContract {
  private formatValue: "cbz" | "cbr"
  readonly capabilities: ReaderCapabilities = { ...CAPABILITIES }
  private settings: ComicReaderSettings
  private readonly options: ComicReaderEngineOptions
  private initialLocation: ReaderLocation | null
  private index: ComicManifestIndex | null = null
  private loader: ComicPageLoader | null = null
  private host: HTMLElement | null = null
  private root: HTMLElement | null = null
  private viewport: HTMLElement | null = null
  private status: HTMLElement | null = null
  private slots = new Map<number, PageSlot>()
  private offsets: number[] = []
  private windowStart = 0
  private windowEnd = 0
  private page = 1
  private travelDirection: 1 | -1 = 1
  private lastLocation: ReaderLocation | null = null
  private lastEmittedKey = ""
  private listeners = new Set<(location: ReaderLocation) => void>()
  private metrics: ReaderViewportMetrics | null = null
  private mounted = false
  private disposed = false
  private mountAbort: AbortController | null = null
  private mountSignal: AbortSignal | null = null
  private renderGeneration = 0
  private margins = new Map<number, Margins | null>()
  private get continuous() {
    return this.settings.mode === "continuous" || this.settings.mode === "webtoon"
  }
  private get gap() {
    return this.settings.mode === "webtoon" ? 0 : COMIC_GAP_PIXELS[this.settings.gap]
  }
  private trimmed(page: ComicPage) {
    const m = this.settings.trimMargins && this.margins.get(page.page)
    return m ? { ...page, width: page.width * (1 - m.left - m.right), height: page.height * (1 - m.top - m.bottom) } : page
  }
  private continuousRendered = false
  private scrollObserver: IntersectionObserver | null = null
  private viewportTimer: number | null = null
  private mobileQuery: MediaQueryList | null = null
  private pointer: PointerCandidate | null = null
  private suppressScrollUntil = 0
  private programmaticTop = 0
  private pageOffset = 0
  private zoom = 1
  private pinchActive = false
  private pinchBaseZoom = 1
  private pinchPreview = 1
  private pinchContent: HTMLElement | null = null
  private pinchAnchor: {
    page: number
    ratioX: number
    ratioY: number
    clientX: number
    clientY: number
  } | null = null
  private readonly onSignalAbort = (): void => {
    this.unmount()
  }

  constructor(options: ComicReaderEngineOptions | "cbz" | "cbr" = {}) {
    this.options = typeof options === "string" ? { format: options } : options
    this.formatValue = this.options.format ?? "cbz"
    this.settings = normalizeComicSettings(this.options.settings ?? null)
    this.initialLocation = this.options.initialLocation ?? null
  }

  get format(): BookFormat {
    return this.formatValue
  }

  getSettings(): ComicReaderSettings {
    return { ...this.settings }
  }

  getLocation(): ReaderLocation | null {
    return this.lastLocation
  }

  getDocumentScrollPage(): { index: number; count: number } | null {
    if (this.continuous || this.index === null) {
      return null
    }
    return {
      index: clampPage(this.page, this.index.pageCount) - 1,
      count: this.index.pageCount,
    }
  }

  getReadingCoverageSample(): ReadingCoverageSample | null {
    if (!this.root || !this.index || !this.mounted || this.pinchActive) return null
    const viewport = this.root.getBoundingClientRect()
    const ranges: ReadingCoverageSample["ranges"] = []
    for (const [page, slot] of this.slots) {
      const image = slot.image
      if (!image?.isConnected || !image.complete || !image.naturalWidth) continue
      const rect = image.getBoundingClientRect()
      if (rect.right > viewport.left && rect.left < viewport.right &&
        rect.bottom > viewport.top && rect.top < viewport.bottom) ranges.push([page, page])
    }
    return ranges.length ? { total: this.index.pageCount, ranges } : null
  }

  getZoom(): number {
    const preview = this.pinchActive ? this.zoom * this.pinchPreview : this.zoom
    return clampZoom(preview)
  }

  beginPinch(x: number, y: number): void {
    if (!this.mounted || this.root === null) {
      return
    }
    const content = this.pinchContentElement()
    if (content === null) {
      return
    }
    this.pinchActive = true
    this.pinchBaseZoom = this.zoom
    this.pinchPreview = 1
    this.pinchContent = content
    const rect = content.getBoundingClientRect()
    content.style.transformOrigin = `${x - rect.left}px ${y - rect.top}px`
    content.style.transform = "scale(1)"
    this.root.setAttribute("data-pinching", "")
    this.pinchAnchor = this.anchorAtPoint(x, y)
  }

  updatePinch(scale: number): void {
    const content = this.pinchContent
    if (
      !this.pinchActive ||
      content === null ||
      !Number.isFinite(scale)
    ) {
      return
    }
    const next = clampZoom(this.pinchBaseZoom * Math.max(0.01, scale))
    this.pinchPreview = next / this.pinchBaseZoom
    content.style.transform = `scale(${this.pinchPreview})`
    if (this.root !== null) {
      this.root.setAttribute("data-zoom", next.toFixed(2))
    }
  }

  endPinch(commit = true): void {
    if (!this.pinchActive) {
      return
    }
    const next = clampZoom(this.pinchBaseZoom * this.pinchPreview)
    const content = this.pinchContent
    this.pinchActive = false
    this.pinchPreview = 1
    this.pinchContent = null
    if (content !== null) {
      content.style.transform = ""
      content.style.transformOrigin = ""
    }
    this.root?.removeAttribute("data-pinching")
    if (commit) {
      this.zoom = next
    }
    this.updateAttributes()
    if (this.mounted) {
      this.applyViewportLayout()
      this.suppressScrollUntil = performance.now() + 500
      this.restorePinchAnchor()
      if (this.settings.mode === "webtoon") this.programmaticTop = this.root?.scrollTop ?? 0
    }
    this.pinchAnchor = null
  }

  resetZoom(): void {
    this.cancelPinchPreview()
    if (this.zoom === 1) {
      return
    }
    this.zoom = 1
    this.updateAttributes()
    if (this.mounted) {
      this.applyViewportLayout()
      this.scrollToPage(this.page)
    }
  }

  private cancelPinchPreview(): void {
    if (!this.pinchActive) {
      return
    }
    this.pinchActive = false
    this.pinchPreview = 1
    this.zoom = this.pinchBaseZoom
    const content = this.pinchContent
    this.pinchContent = null
    if (content !== null) {
      content.style.transform = ""
      content.style.transformOrigin = ""
    }
    this.root?.removeAttribute("data-pinching")
    this.updateAttributes()
  }

  private pinchContentElement(): HTMLElement | null {
    const viewport = this.viewport
    if (viewport === null) {
      return null
    }
    return (
      viewport.querySelector<HTMLElement>(
        ".iread-comic-reader__spread, .iread-comic-reader__continuous",
      ) ?? (viewport.firstElementChild as HTMLElement | null)
    )
  }

  private anchorAtPoint(
    clientX: number,
    clientY: number,
  ): {
    page: number
    ratioX: number
    ratioY: number
    clientX: number
    clientY: number
  } | null {
    let page = this.page
    if (this.settings.mode === "double" && this.index) {
      for (const candidate of visualSpread(this.page, this.index.pageCount, this.settings.direction)) {
        const bounds = this.slots.get(candidate)?.element.getBoundingClientRect()
        if (bounds && clientX >= bounds.left && clientX <= bounds.right &&
            clientY >= bounds.top && clientY <= bounds.bottom) {
          page = candidate
          break
        }
      }
    }
    const rect = this.slots.get(page)?.element.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return null
    const x = Math.max(rect.left, Math.min(rect.right, clientX))
    const y = Math.max(rect.top, Math.min(rect.bottom, clientY))
    return {
      page,
      ratioX: (x - rect.left) / rect.width,
      ratioY: (y - rect.top) / rect.height,
      clientX: x,
      clientY: y,
    }
  }

  private restorePinchAnchor(): void {
    const anchor = this.pinchAnchor
    const root = this.root
    if (anchor === null || root === null) {
      return
    }
    const slot = this.slots.get(anchor.page)
    if (slot === undefined) {
      this.scrollToPage(this.page)
      return
    }
    const rootRect = root.getBoundingClientRect()
    const rect = slot.element.getBoundingClientRect()
    const deltaX =
      rect.left + rect.width * anchor.ratioX - anchor.clientX
    const deltaY =
      rect.top + rect.height * anchor.ratioY - anchor.clientY
    const maxLeft = Math.max(0, root.scrollWidth - root.clientWidth)
    const maxTop = Math.max(0, root.scrollHeight - root.clientHeight)
    root.scrollLeft = Math.min(maxLeft, Math.max(0, root.scrollLeft + deltaX))
    root.scrollTop = Math.min(maxTop, Math.max(0, root.scrollTop + deltaY))
    if (anchor.clientX < rootRect.left || anchor.clientX > rootRect.right) {
      this.scrollToPage(anchor.page)
    }
  }

  async mount(
    host: HTMLElement,
    manifest: ReaderManifest,
    signal: AbortSignal,
    options?: ReaderMountOptions,
  ): Promise<void> {
    if (this.disposed) {
      throw new ComicReaderError("阅读引擎已释放，不能继续挂载。", false)
    }
    if (signal.aborted) {
      throw new DOMException("挂载已取消", "AbortError")
    }
    if (manifest.format !== "cbz" && manifest.format !== "cbr") {
      throw new ComicReaderError("当前引擎只支持 CBZ/CBR 漫画。", false)
    }
    if (this.mounted) {
      this.unmount()
    }
    const index = comicManifestIndex(manifest)
    this.index = index
    this.formatValue = manifest.format
    this.host = host
    this.mounted = true
    this.mountAbort = new AbortController()
    this.mountSignal = signal
    signal.addEventListener("abort", this.onSignalAbort, { once: true })
    this.loader = new ComicPageLoader(index, {
      fetchImpl: this.options.fetchImpl ?? fetch,
      cache: this.options.cache ?? null,
    })
    this.buildDom()
    const initial = options?.fromStart ? null : options?.initialLocation ?? this.initialLocation
    this.page = this.initialPage(manifest, initial)
    this.pageOffset = initial?.locatorType === "comic-page" && this.settings.mode === "webtoon" ? initial.locatorPayload.pageOffset : 0
    this.travelDirection = 1
    this.initialLocation = null
    this.lastLocation = null
    this.lastEmittedKey = ""
    this.updateAttributes()
    this.attachInteraction()
    await this.renderCurrent()
    if (!this.mounted || signal.aborted) {
      this.unmount()
      return
    }
    this.emitLocation()
  }

  unmount(): void {
    if (!this.mounted && this.root === null) {
      return
    }
    this.mounted = false
    this.mountAbort?.abort()
    this.mountAbort = null
    this.mountSignal?.removeEventListener("abort", this.onSignalAbort)
    this.mountSignal = null
    if (this.viewportTimer !== null) {
      window.clearTimeout(this.viewportTimer)
      this.viewportTimer = null
    }
    this.scrollObserver?.disconnect()
    this.scrollObserver = null
    this.root?.removeEventListener("keydown", this.handleKeyDown)
    this.root?.removeEventListener("pointerdown", this.handlePointerDown)
    this.root?.removeEventListener("pointerup", this.handlePointerUp)
    this.root?.removeEventListener("pointercancel", this.handlePointerCancel)
    window.removeEventListener("scroll", this.handleScroll, true)
    this.pointer = null
    this.pinchActive = false
    this.pinchPreview = 1
    this.pinchContent = null
    this.pinchAnchor = null
    this.zoom = 1
    this.loader?.dispose()
    this.loader = null
    for (const slot of this.slots.values()) {
      this.clearSlot(slot)
    }
    this.root?.remove()
    this.root = null
    this.viewport = null
    this.status = null
    this.slots.clear()
    this.offsets = []
    this.host = null
    this.index = null
    this.continuousRendered = false
    this.margins.clear()
    this.renderGeneration += 1
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.unmount()
    this.disposed = true
    this.listeners.clear()
  }

  async restore(location: ReaderLocation): Promise<ReaderEngineResult> {
    return this.navigateTo(location)
  }

  async navigateTo(location: ReaderLocation): Promise<ReaderEngineResult> {
    if (!this.ensureMounted()) {
      return fail("阅读引擎尚未挂载。", true)
    }
    if (location.locatorType !== "comic-page") {
      return fail("当前引擎不接受该定位类型。", false)
    }
    const index = this.index
    if (index === null) {
      return fail("阅读引擎尚未就绪。", true)
    }
    const page = Math.floor(location.locatorPayload.page)
    if (!Number.isInteger(page) || page < 1 || page > index.pageCount) {
      return fail(
        `目标页码超出范围（1–${index.pageCount}）。`,
        false,
      )
    }
    this.initialLocation = null
    this.pageOffset = this.settings.mode === "webtoon" ? location.locatorPayload.pageOffset : 0
    if (this.continuous && this.continuousRendered) {
      this.scrollToPage(page)
      this.setCurrentPage(page)
      this.emitLocation()
      return { ok: true }
    }
    this.travelDirection = page < this.page ? -1 : 1
    this.page = page
    await this.renderCurrent()
    return { ok: true }
  }

  async advance(direction: "previous" | "next"): Promise<ReaderEngineResult> {
    if (!this.ensureMounted()) {
      return fail("阅读引擎尚未挂载。", true)
    }
    const index = this.index
    if (index === null) {
      return fail("阅读引擎尚未就绪。", true)
    }
    const target = adjacentPage(
      this.page,
      index.pageCount,
      this.settings.mode,
      direction === "next" ? 1 : -1,
    )
    if (target === this.page) {
      return fail(
        direction === "next" ? "已经是最后一页。" : "已经是第一页。",
        false,
      )
    }
    if (this.continuous && this.continuousRendered) {
      this.pageOffset = 0
      this.scrollToPage(target)
      this.setCurrentPage(target)
      return { ok: true }
    }
    this.travelDirection = direction === "next" ? 1 : -1
    this.page = target
    await this.renderCurrent()
    return { ok: true }
  }

  subscribeLocation(listener: (location: ReaderLocation) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  handleViewportChange(metrics: ReaderViewportMetrics): void {
    const previous = this.metrics
    this.metrics = { ...metrics }
    if (!this.mounted || this.root === null) {
      return
    }
    if (this.viewportTimer !== null) {
      window.clearTimeout(this.viewportTimer)
    }
    this.viewportTimer = window.setTimeout(() => {
      this.viewportTimer = null
      if (!this.mounted) {
        return
      }
      const sizeChanged =
        previous === null ||
        previous.width !== metrics.width ||
        previous.height !== metrics.height
      this.applyViewportLayout()
      if (this.continuous && sizeChanged) {
        this.scrollToPage(this.page)
      }
    }, VIEWPORT_FRAME_DELAY)
  }

  applySettings(
    patch: Partial<ComicReaderSettings>,
  ): ComicReaderSettings {
    const previous = this.settings
    const merged: ComicReaderSettings = {
      direction:
        patch.direction === "ltr" || patch.direction === "rtl"
          ? patch.direction
          : previous.direction,
      mode:
        patch.mode === "single" ||
        patch.mode === "double" ||
        patch.mode === "continuous" || patch.mode === "webtoon"
          ? patch.mode
          : previous.mode,
      fit:
        patch.fit === "screen" ||
        patch.fit === "width" ||
        patch.fit === "original"
          ? patch.fit
          : previous.fit,
      trimMargins: patch.trimMargins ?? previous.trimMargins,
      gap:
        patch.gap === "compact" ||
        patch.gap === "standard" ||
        patch.gap === "relaxed"
          ? patch.gap
          : previous.gap,
      background:
        patch.background === "inherit" ||
        patch.background === "paper" ||
        patch.background === "white" ||
        patch.background === "gray" ||
        patch.background === "midnight"
          ? patch.background
          : previous.background,
    }
    const changed = (Object.keys(merged) as (keyof ComicReaderSettings)[]).some(
      (key) => merged[key] !== previous[key],
    )
    if (!changed) {
      return this.getSettings()
    }
    const zoomReset =
      previous.mode !== merged.mode || previous.fit !== merged.fit
    if (zoomReset) {
      this.pinchActive = false
      this.pinchPreview = 1
      if (this.pinchContent !== null) {
        this.pinchContent.style.transform = ""
        this.pinchContent.style.transformOrigin = ""
      }
      this.pinchContent = null
      this.pinchAnchor = null
      this.zoom = 1
    }
    if (previous.mode === "webtoon" && merged.mode !== "webtoon") this.pageOffset = 0
    this.settings = merged
    this.updateAttributes()
    if (this.mounted) {
      const modeChanged = previous.mode !== merged.mode
      const directionChanged = previous.direction !== merged.direction
      const fitChanged = previous.fit !== merged.fit
      const gapChanged = previous.gap !== merged.gap
      if (
        modeChanged ||
        directionChanged ||
        fitChanged ||
        gapChanged || previous.trimMargins !== merged.trimMargins ||
        this.continuous
      ) {
        void this.renderCurrent()
      } else {
        this.applyViewportLayout()
      }
      this.emitLocation()
    }
    return this.getSettings()
  }

  async retry(page?: number): Promise<ReaderEngineResult> {
    if (!this.ensureMounted()) {
      return fail("阅读引擎尚未挂载。", true)
    }
    const target = clampPage(page ?? this.page, this.index?.pageCount ?? 1)
    this.loader?.releasePage(target)
    const slot = this.slots.get(target)
    if (this.continuous && slot !== undefined) {
      slot.load = null
      this.clearSlot(slot)
      await this.loadSlot(slot, this.renderGeneration)
      return { ok: true }
    }
    this.page = target
    await this.renderCurrent()
    return { ok: true }
  }

  private ensureMounted(): boolean {
    return (
      this.mounted &&
      this.root !== null &&
      this.viewport !== null &&
      this.index !== null &&
      this.loader !== null
    )
  }

  private initialPage(manifest: ComicReaderManifest, initial: ReaderLocation | null): number {
    if (
      initial !== null &&
      initial.locatorType === "comic-page" &&
      Number.isFinite(initial.locatorPayload.page)
    ) {
      return clampPage(initial.locatorPayload.page, manifest.formatData.pageCount)
    }
    return 1
  }

  private buildDom(): void {
    const host = this.host
    if (host === null) {
      return
    }
    const root = createElement("div", "iread-comic-reader")
    root.tabIndex = 0
    root.setAttribute("role", "region")
    root.setAttribute("aria-label", "漫画阅读")
    const viewport = createElement("div", "iread-comic-reader__viewport")
    viewport.setAttribute("data-reader-comic-viewport", "")
    root.append(viewport)
    host.replaceChildren(root)
    this.root = root
    this.viewport = viewport
  }

  private updateAttributes(): void {
    const root = this.root
    if (root === null) {
      return
    }
    root.setAttribute("data-direction", this.settings.direction)
    root.setAttribute("data-mode", this.settings.mode)
    root.setAttribute("data-fit", this.settings.fit)
    root.setAttribute("data-gap", this.settings.gap)
    root.setAttribute("data-background", this.settings.background)
    root.setAttribute("data-current-page", String(this.page))
    root.setAttribute("data-page-count", String(this.index?.pageCount ?? 0))
    root.setAttribute("data-mobile", this.isMobile() ? "true" : "false")
    root.setAttribute("data-zoom", this.zoom.toFixed(2))
    this.updateZoomOverflow()
  }

  private updateZoomOverflow(): void {
    const root = this.root
    if (root === null) {
      return
    }
    const viewportWidth = Math.max(1, this.viewportSize().width)
    let overflow = false
    for (const slot of this.slots.values()) {
      if (slot.image !== null && Number(slot.image.dataset.renderedWidth ?? slot.image.width) > viewportWidth + 1) {
        overflow = true
        break
      }
    }
    if (overflow) {
      root.setAttribute("data-zoom-overflow", "true")
    } else {
      root.removeAttribute("data-zoom-overflow")
    }
  }

  private isMobile(): boolean {
    if (this.mobileQuery === null) {
      this.mobileQuery = window.matchMedia("(pointer: coarse)")
    }
    return this.mobileQuery.matches || navigator.maxTouchPoints > 0
  }

  private viewportSize(): { width: number; height: number } {
    const metrics = this.metrics
    const rect = this.host?.getBoundingClientRect()
    const width =
      metrics !== null && metrics.width > 0
        ? metrics.width
        : rect !== undefined && rect.width > 0
          ? rect.width
          : window.innerWidth
    const height =
      metrics !== null && metrics.height > 0
        ? metrics.height
        : rect !== undefined && rect.height > 0
          ? rect.height
          : window.innerHeight
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    }
  }

  private async renderCurrent(): Promise<void> {
    if (!this.ensureMounted()) {
      return
    }
    const generation = ++this.renderGeneration
    this.updateAttributes()
    this.setStatus(null)
    this.maybeOriginalNotice()
    if (this.continuous) {
      await this.renderContinuous(generation)
    } else {
      await this.renderStatic(generation)
    }
    if (generation === this.renderGeneration) {
      this.releaseFarPages()
      this.emitLocation()
    }
  }

  private async renderStatic(generation: number): Promise<void> {
    const index = this.index
    const viewport = this.viewport
    if (index === null || viewport === null) {
      return
    }
    this.scrollObserver?.disconnect()
    this.scrollObserver = null
    this.continuousRendered = false
    const pages =
      this.settings.mode === "double"
        ? visualSpread(this.page, index.pageCount, this.settings.direction)
        : [this.page]
    const spread = createElement("div", "iread-comic-reader__spread")
    spread.setAttribute("data-spread-start", String(Math.min(...pages)))
    spread.setAttribute("data-spread-end", String(Math.max(...pages)))
    for (const slot of this.slots.values()) {
      this.clearSlot(slot)
    }
    this.slots.clear()
    for (const page of pages) {
      const slot = this.createSlot(page, generation)
      spread.append(slot.element)
      this.slots.set(page, slot)
    }
    viewport.replaceChildren(spread)
    this.cancelFarInFlight()
    const primary = this.slots.get(this.page)
    if (primary) await this.loadSlot(primary, generation)
    if (generation !== this.renderGeneration) return
    await Promise.all(pages.flatMap(page => {
      const slot = page !== this.page ? this.slots.get(page) : undefined
      return slot ? [this.loadSlot(slot, generation)] : []
    }))
    if (generation === this.renderGeneration && primary?.image && primary.image.naturalWidth > 0) this.prefetchNeighbors()
  }

  private async renderContinuous(generation: number): Promise<void> {
    const index = this.index
    const viewport = this.viewport
    if (index === null || viewport === null) {
      return
    }
    this.scrollObserver?.disconnect()
    for (const slot of this.slots.values()) {
      this.clearSlot(slot)
    }
    this.slots.clear()
    const container = createElement("div", "iread-comic-reader__continuous")
    this.scrollObserver = null
    viewport.replaceChildren(container)
    this.layoutContinuousPages()
    this.syncPageSlots(this.page)
    this.continuousRendered = true
    this.updateCurrentMarker()
    if (this.page > 1 || this.settings.mode === "webtoon") {
      this.scrollToPage(this.page)
    }
    const opening = this.loadContinuousWindow(generation)
    this.observeContinuous(container, generation)
    await opening
  }

  // 只保存页高前缀和，远跳和滚动条拖动通过二分定位，不创建全书 DOM。
  private layoutContinuousPages(): void {
    const index = this.index
    if (!index) return
    const { width, height } = this.viewportSize()
    const gap = this.gap
    const settings = { ...this.settings, fit: this.fitForVariant("screen") }
    this.offsets = [0]
    for (let page = 1; page <= index.pageCount; page++) {
      const item = index.pageAt(page)
      const size = item ? computeComicBox(this.trimmed(item), settings, width, height, gap).height : height
      this.offsets.push(this.offsets[page - 1] + Math.max(1, Math.round(size * this.zoom)) + gap)
    }
    this.windowStart = this.windowEnd = 0
  }

  private pageAtOffset(offset: number): number {
    let low = 1
    let high = this.offsets.length - 1
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (offset < this.offsets[mid]) high = mid
      else low = mid + 1
    }
    return low
  }

  private syncPageSlots(target: number): void {
    const container = this.viewport?.firstElementChild
    if (!container || !this.index || !this.offsets.length) return
    const total = this.index.pageCount
    const height = this.root?.clientHeight || window.innerHeight
    const start = total <= 16 ? 1 : Math.max(1, this.pageAtOffset(this.offsets[target - 1] - height) - 2)
    const end = total <= 16 ? total : Math.min(total, this.pageAtOffset(this.offsets[target - 1] + 2 * height) + 2)
    if (start === this.windowStart && end === this.windowEnd) return
    // 创建占位时会测量视口，须在移除旧的总高度占位前完成，避免中途重排让滚动条归零。
    const additions = new Map<number, PageSlot>()
    for (let page = start; page <= end; page++) {
      if (!this.slots.has(page)) additions.set(page, this.createSlot(page, this.renderGeneration))
    }
    this.windowStart = start
    this.windowEnd = end
    for (const [page, slot] of this.slots) {
      if (page >= start && page <= end) continue
      this.scrollObserver?.unobserve(slot.element)
      this.clearSlot(slot)
      slot.element.remove()
      this.slots.delete(page)
    }
    for (const spacer of container.querySelectorAll("[data-comic-spacer]")) spacer.remove()
    let next: HTMLElement | null = null
    for (let page = end; page >= start; page--) {
      let slot = this.slots.get(page)
      if (!slot) {
        slot = additions.get(page)!
        this.slots.set(page, slot)
        container.insertBefore(slot.element, next)
        this.scrollObserver?.observe(slot.element)
      }
      next = slot.element
    }
    const gap = this.gap
    const spacer = (size: number) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
      svg.setAttribute("data-comic-spacer", "")
      svg.setAttribute("aria-hidden", "true")
      svg.setAttribute("width", "1")
      svg.setAttribute("height", String(size - gap))
      return svg
    }
    if (start > 1) container.prepend(spacer(this.offsets[start - 1]))
    if (end < total) container.append(spacer(this.offsets[total] - this.offsets[end]))
    container.toggleAttribute("data-windowed", start > 1 || end < total)
  }

  private observeContinuous(container: HTMLElement, generation: number): void {
    if (typeof IntersectionObserver === "undefined") {
      return
    }
    const viewport = this.viewport
    if (viewport === null) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (generation !== this.renderGeneration || !this.root) {
          return
        }
        const viewport = this.root.getBoundingClientRect()
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page)
          const slot = this.slots.get(page)
          if (slot !== undefined && slot.element === entry.target) {
            const rect = slot.element.getBoundingClientRect()
            const near = entry.isIntersecting && rect.bottom > viewport.top && rect.top < viewport.bottom
            slot.element.setAttribute(
              "data-nearby",
              near ? "true" : "false",
            )
            if (near && slot.image === null) {
              void this.loadSlot(slot, generation)
            }
          }
        }
        this.releaseFarPages()
      },
      { root: this.root },
    )
    this.scrollObserver = observer
    for (const slot of this.slots.values()) {
      observer.observe(slot.element)
    }
    container.setAttribute("data-observer", "on")
  }

  private async loadContinuousWindow(
    generation: number,
  ): Promise<void> {
    const slot = this.slots.get(this.page)
    if (!slot) return
    this.cancelFarInFlight()
    await this.loadSlot(slot, generation)
    if (generation === this.renderGeneration && slot.page === this.page && slot.image && slot.image.naturalWidth > 0) this.prefetchNeighbors()
  }

  private createSlot(page: number, generation: number): PageSlot {
    const element = createElement("div", "iread-comic-reader__page")
    element.setAttribute("data-page", String(page))
    element.setAttribute("data-state", "pending")
    element.setAttribute("data-generation", String(generation))
    const pending = this.createPendingElement(page)
    element.append(pending)
    return {
      element,
      page,
      pending,
      error: null,
      image: null,
      variant: null,
      load: null,
      renderKey: null,
    }
  }

  private createPendingElement(page: number): HTMLElement {
    const pending = createElement(
      "div",
      "iread-comic-reader__page-pending",
      `正在加载第 ${page} 页…`,
    )
    pending.setAttribute("role", "status")
    const spacer = this.createPlaceholderSpacer(page)
    if (spacer !== null) {
      pending.append(spacer)
    }
    return pending
  }

  private resetSlotToPending(slot: PageSlot): void {
    slot.load = null
    this.clearSlot(slot)
    slot.variant = null
    slot.element.removeAttribute("data-variant")
    slot.element.setAttribute("data-state", "pending")
    const pending = this.createPendingElement(slot.page)
    slot.pending = pending
    slot.element.append(pending)
  }

  /**
   * 连续模式的未加载页必须有真实高度，否则 IntersectionObserver 会把
   * 全部占位视为首屏可见并预取整本。这里用无网络、无样式的空 SVG
   * 只预留布局高度，不伪造页面内容。
   */
  private createPlaceholderSpacer(page: number): SVGSVGElement | null {
    const manifestPage = this.index?.pageAt(page) ?? null
    if (manifestPage === null) {
      return null
    }
    const size = this.viewportSize()
    const box = computeComicBox(
      this.trimmed(manifestPage),
      {
        ...this.settings,
        fit: this.fitForVariant(this.variantForPage(manifestPage)),
      },
      size.width,
      size.height,
      this.gap,
    )
    const spacer = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    )
    spacer.setAttribute("class", "iread-comic-reader__page-placeholder")
    spacer.setAttribute("aria-hidden", "true")
    spacer.setAttribute("focusable", "false")
    spacer.setAttribute("width", "1")
    spacer.setAttribute("height", String(Math.round(box.height * this.zoom)))
    spacer.setAttribute(
      "data-placeholder-height",
      String(Math.round(box.height * this.zoom)),
    )
    return spacer
  }

  private async loadSlot(slot: PageSlot, generation: number): Promise<void> {
    const index = this.index
    const loader = this.loader
    if (index === null || loader === null) {
      return
    }
    if (generation !== this.renderGeneration) {
      return
    }
    const manifestPage = index.pageAt(slot.page)
    if (manifestPage === null) {
      this.showSlotError(
        slot,
        `漫画清单缺少第 ${slot.page} 页。`,
        false,
      )
      return
    }
    const variant = this.variantForPage(manifestPage)
    if (slot.load?.variant === variant) return slot.load.promise
    if (slot.image !== null && slot.variant === variant && slot.image.naturalWidth > 0) {
      slot.load = null
      const cache = this.options.cache
      cache?.scheduler.recordCacheHit(comicPageKey(cache.bookId, cache.fileVersion, String(slot.page), variant), "L2")
      return
    }
    const isCurrent = () => generation === this.renderGeneration &&
      this.loader === loader &&
      this.slots.get(slot.page) === slot &&
      slot.load?.promise === task &&
      slot.element.dataset.generation === String(generation) &&
      slot.element.isConnected &&
      this.variantForPage(manifestPage) === variant &&
      this.keepPages().has(slot.page)
    const task: Promise<void> = Promise.resolve().then(async () => {
      if (!isCurrent()) return
      const priority = slot.page === this.page ? "critical" : "visible"
      let loaded: LoadedComicPage
      try {
        try {
          loaded = await loader.load(slot.page, variant, priority)
        } catch (error) {
          if (!isCurrent()) return
          if (variant !== "original" || !(error instanceof ComicPageError) || error.code !== "variant_unavailable") throw error
          loaded = await loader.load(slot.page, "screen", priority)
        }
      } catch (error) {
        if (!isAbortError(error) && isCurrent()) {
          this.showSlotError(slot, describeError(error), error instanceof ComicPageError ? error.retryable : true)
        }
        return
      }
      if (!isCurrent()) return
      const image = this.createPageImage(slot.page, loaded)
      try {
        await image.decode()
      } catch {
        if (isCurrent()) {
          loader.releaseLoadedPage(loaded)
          this.showSlotError(slot, `第 ${slot.page} 页图片解码失败。`, true)
        }
        return
      }
      if (!isCurrent()) return
      this.applyLoadedPage(slot, image, loaded.variant, manifestPage)
      if (loaded.variant !== variant) this.setStatus(`第 ${slot.page} 页不提供原始尺寸，已使用适屏图片。`)
    }).finally(() => {
      if (slot.load?.promise === task) slot.load = null
    })
    slot.load = { variant, promise: task }
    return task
  }

  private variantForPage(page: ComicPage): ComicVariant {
    if (
      this.settings.mode !== "webtoon" && this.settings.fit === "original" &&
      page.page === this.page &&
      originalAvailable(page)
    ) {
      return "original"
    }
    return "screen"
  }

  private fitForVariant(variant: ComicVariant): ComicReaderSettings["fit"] {
    if (this.settings.mode === "webtoon") return "width"
    if (variant === "original") {
      return "original"
    }
    return this.settings.fit === "original" ? "screen" : this.settings.fit
  }

  private createPageImage(page: number, loaded: LoadedComicPage): HTMLImageElement {
    const image = document.createElement("img")
    image.className = "iread-comic-reader__image"
    image.alt = `第 ${page} 页`
    image.draggable = false
    image.decoding = "async"
    image.loading = "eager"
    image.setAttribute("data-variant", loaded.variant)
    image.src = loaded.url
    return image
  }

  private applyLoadedPage(slot: PageSlot, image: HTMLImageElement, variant: ComicVariant, manifestPage: ComicPage): void {
    if (this.settings.trimMargins && !this.margins.has(slot.page)) {
      const margins = measureMargins(image)
      this.margins.set(slot.page, margins)
      if (margins && this.continuous && this.root) {
        // 裁边只改变本页高度，保留其他页的测量结果和当前页锚点。
        const { width, height } = this.viewportSize()
        const box = computeComicBox(this.trimmed(manifestPage), { ...this.settings, fit: this.fitForVariant(variant) }, width, height, this.gap)
        const delta = Math.max(1, Math.round(box.height * this.zoom)) + this.gap - (this.offsets[slot.page] - this.offsets[slot.page - 1])
        if (delta) {
          for (let i = slot.page; i < this.offsets.length; ++i) this.offsets[i] += delta
          this.windowStart = this.windowEnd = 0
          this.syncPageSlots(this.page)
          if (slot.page < this.page) this.root.scrollTop += delta
        }
        if (this.slots.get(slot.page) !== slot) return
      }
    }
    this.applyImageBox(image, manifestPage, variant)
    this.clearSlot(slot)
    slot.image = image
    slot.variant = variant
    slot.element.setAttribute("data-state", "ready")
    slot.element.setAttribute("data-variant", variant)
    slot.element.append(image)
    if (this.settings.mode === "webtoon" && this.settings.trimMargins && slot.page === this.page) {
      this.scrollToPage(this.page)
    }
    this.registerRenderedPage(
      slot,
      image,
      Math.max(1, image.width * image.height * 4),
    )
    this.updateZoomOverflow()
    this.updateCurrentMarker()
  }

  /**
   * 把当前可见/邻页已解码的 <img> 注册进 L2。释放时移除 src 与元素，
   * 让浏览器尽早回收解码位图；object URL 仍由 ComicPageLoader 管理。
   */
  private registerRenderedPage(
    slot: PageSlot,
    image: HTMLImageElement,
    bytes: number,
  ): void {
    const cache = this.options.cache
    if (cache === null || cache === undefined) {
      return
    }
    const variant = slot.variant ?? "screen"
    const key = renderKeyId({
      resource: comicPageKey(
        cache.bookId,
        cache.fileVersion,
        String(slot.page),
        variant,
      ),
      styleRevision: `${this.settings.mode}:${this.settings.direction}:${this.settings.fit}`,
      viewport: {
        width: this.metrics?.width ?? this.host?.clientWidth ?? 0,
        height: this.metrics?.height ?? this.host?.clientHeight ?? 0,
      },
      zoom: 1,
    })
    slot.renderKey = key
    cache.render.register(
      key,
      { page: slot.page },
      {
        bytes,
        kind: "comic-page",
        protectMs: cache.budget.departureProtectionMs,
        release: () => {
          if (slot.image !== image) {
            return
          }
          slot.image = null
          image.removeAttribute("src")
          image.remove()
        },
      },
    )
  }

  private applyImageBox(
    image: HTMLImageElement,
    page: ComicPage,
    variant: ComicVariant,
  ): void {
    const size = this.viewportSize()
    const box = computeComicBox(
      this.trimmed(page),
      { ...this.settings, fit: this.fitForVariant(variant) },
      size.width,
      size.height,
      this.gap,
    )
    const width = Math.max(1, Math.round(box.width * this.zoom))
    const height = Math.max(1, Math.round(box.height * this.zoom))
    const m = this.settings.trimMargins && this.margins.get(page.page)
    image.toggleAttribute("data-trimmed", !!m)
    if (m) {
      const fullWidth = Math.round(width / (1 - m.left - m.right))
      const fullHeight = Math.round(height / (1 - m.top - m.bottom))
      const left = Math.round(m.left * fullWidth), top = Math.round(m.top * fullHeight)
      const cuts = [top, fullWidth - width - left, fullHeight - height - top, left]
      image.style.clipPath = "inset(" + cuts.map(n => n + "px").join(" ") + ")"
      image.style.margin = cuts.map(n => -n + "px").join(" ")
      image.width = fullWidth
      image.height = fullHeight
      image.style.height = fullHeight + "px"
    } else {
      image.style.clipPath = image.style.margin = image.style.height = ""
      image.width = width
      image.height = height
    }
    image.setAttribute("data-rendered-width", String(width))
    image.setAttribute("data-rendered-height", String(height))
  }

  private clearSlot(slot: PageSlot): void {
    if (slot.renderKey !== null) {
      const key = slot.renderKey
      slot.renderKey = null
      const cache = this.options.cache
      cache?.render.release(key)
    }
    slot.pending?.remove()
    slot.pending = null
    slot.error?.remove()
    slot.error = null
    slot.image?.remove()
    slot.image = null
  }

  private showSlotError(
    slot: PageSlot,
    message: string,
    retryable: boolean,
  ): void {
    this.clearSlot(slot)
    const error = createElement("div", "iread-comic-reader__page-error")
    error.setAttribute("role", "alert")
    error.setAttribute("data-page", String(slot.page))
    const text = createElement("p", "iread-comic-reader__page-error-text", message)
    error.append(text)
    if (retryable) {
      const retry = createElement("button", "iread-comic-reader__retry", "重试")
      retry.type = "button"
      retry.setAttribute("data-page", String(slot.page))
      retry.addEventListener("click", () => {
        void this.retry(slot.page)
      })
      error.append(retry)
    }
    slot.error = error
    slot.element.removeAttribute("data-variant")
    slot.element.setAttribute("data-state", "error")
    slot.element.append(error)
  }

  private updateCurrentMarker(): void {
    for (const [page, slot] of this.slots) {
      if (page === this.page) {
        slot.element.setAttribute("data-current", "true")
        slot.element.setAttribute("aria-current", "page")
      } else {
        slot.element.removeAttribute("data-current")
        slot.element.removeAttribute("aria-current")
      }
    }
    this.root?.setAttribute("data-current-page", String(this.page))
    const current = this.slots.get(this.page)
    if (current?.variant !== null && current?.variant !== undefined) {
      this.root?.setAttribute("data-variant", current.variant)
    } else {
      this.root?.removeAttribute("data-variant")
    }
  }

  private applyViewportLayout(): void {
    const index = this.index
    if (index === null) {
      return
    }
    if (this.continuous) {
      this.layoutContinuousPages()
      this.syncPageSlots(this.page)
    }
    for (const slot of this.slots.values()) {
      const page = index.pageAt(slot.page)
      if (page === null) {
        continue
      }
      if (slot.image !== null) {
        this.applyImageBox(slot.image, page, slot.variant ?? "screen")
      } else {
        const spacer = slot.element.querySelector(
          ".iread-comic-reader__page-placeholder",
        )
        if (spacer !== null) {
          const size = this.viewportSize()
          const box = computeComicBox(
            this.trimmed(page),
            {
              ...this.settings,
              fit: this.fitForVariant(this.variantForPage(page)),
            },
            size.width,
            size.height,
            this.gap,
          )
          spacer.setAttribute("height", String(Math.round(box.height * this.zoom)))
          spacer.setAttribute(
            "data-placeholder-height",
            String(Math.round(box.height * this.zoom)),
          )
        }
      }
    }
    this.updateZoomOverflow()
    this.updateCurrentMarker()
  }

  private releaseFarPages(): void {
    const index = this.index
    const loader = this.loader
    if (index === null || loader === null) {
      return
    }
    const keep = this.keepPages()
    if (this.continuous) {
      for (const [page, slot] of this.slots) {
        if (page !== this.page && slot.image !== null && !keep.has(page)) {
          this.resetSlotToPending(slot)
        }
      }
    }
    const keepOriginal = (page: number): boolean => page === this.page
    loader.releaseOutside((page, variant) =>
      variant === "screen" ? keep.has(page) : keepOriginal(page),
    )
    this.cancelFarInFlight(keep)
  }

  private cancelFarInFlight(keep = this.keepPages()): void {
    const loader = this.loader
    if (loader === null) return
    const required = (page: number, variant: ComicVariant) => variant === "screen" ? keep.has(page) : page === this.page
    for (const slot of this.slots.values()) {
      if (slot.load && !required(slot.page, slot.load.variant)) slot.load = null
    }
    loader.cancelOutside(required)
  }

  /** 屏幕内页 + 前后预取窗口 + 上一页；original 变体只保留当前页。 */
  private keepPages(): Set<number> {
    const index = this.index
    if (index === null) {
      return new Set()
    }
    const keep = new Set(
      preloadCandidates(
        this.page,
        index.pageCount,
        this.settings,
        !this.isMobile(),
        this.travelDirection,
      ),
    )
    keep.add(this.page)
    const previous = adjacentPage(
      this.page,
      index.pageCount,
      this.settings.mode,
      -1,
    )
    if (previous !== this.page) {
      for (const page of visiblePages(
        previous,
        index.pageCount,
        this.settings.mode,
        this.settings.direction,
      )) {
        keep.add(page)
      }
    }
    if (this.continuous) {
      for (const slot of this.slots.values()) {
        if (slot.element.dataset.nearby === "true" || slot.element.dataset.visible === "true") {
          keep.add(slot.page)
        }
      }
    }
    return keep
  }

  private prefetchNeighbors(): void {
    const index = this.index
    const loader = this.loader
    if (index === null || loader === null) {
      return
    }
    const visible = new Set(
      visiblePages(
        this.page,
        index.pageCount,
        this.settings.mode,
        this.settings.direction,
      ),
    )
    for (const page of preloadCandidates(
      this.page,
      index.pageCount,
      this.settings,
      !this.isMobile(),
      this.travelDirection,
    )) {
      if (visible.has(page) || index.pageAt(page) === null) {
        continue
      }
      void loader.load(page, "screen", "prefetch").catch(() => {
        // 预取失败不改变当前页显示；用户翻到该页时会得到局部重试。
      })
    }
  }

  private maybeOriginalNotice(): void {
    if (this.settings.mode === "webtoon" || this.settings.fit !== "original") {
      return
    }
    const page = this.index?.pageAt(this.page) ?? null
    if (page !== null && !originalAvailable(page)) {
      this.setStatus(
        `第 ${this.page} 页超过原始尺寸限制，已使用适屏图片。`,
      )
    }
  }

  private setStatus(message: string | null): void {
    if (this.status !== null) {
      this.status.remove()
      this.status = null
    }
    const root = this.root
    if (message === null || root === null) {
      root?.removeAttribute("data-status")
      return
    }
    const status = createElement("p", "iread-comic-reader__status", message)
    status.setAttribute("role", "status")
    root.prepend(status)
    root.setAttribute("data-status", "notice")
    this.status = status
  }

  private scrollToPage(page: number): void {
    if (this.continuous) this.syncPageSlots(page)
    const slot = this.slots.get(page)
    if (slot === undefined) {
      return
    }
    if (this.continuous) {
      for (const previous of this.slots.values()) {
        previous.element.removeAttribute("data-nearby")
        previous.element.removeAttribute("data-visible")
      }
    }
    // 程序化滚动期间的异步 scroll 事件可能带着旧布局；先让目标页稳定下来，
    // 避免把用户刚跳到的页又“读”回中间页。
    this.suppressScrollUntil = performance.now() + 500
    if (this.settings.mode === "webtoon" && this.root) {
      const rect = slot.element.getBoundingClientRect()
      const offset = displayOffset(this.pageOffset, this.settings.trimMargins ? this.margins.get(page) : null)
      this.root.scrollTop += rect.top - this.root.getBoundingClientRect().top + rect.height * offset
      this.programmaticTop = this.root.scrollTop
      return
    }
    let node = slot.element.parentElement
    let scrolled = false
    while (node !== null) {
      const overflowY = window.getComputedStyle(node).overflowY
      if (overflowY === "auto" || overflowY === "scroll") {
        const current = slot.element.getBoundingClientRect()
        const container = node.getBoundingClientRect()
        node.scrollTop += current.top - container.top
        scrolled = true
      }
      node = node.parentElement
    }
    if (!scrolled) {
      slot.element.scrollIntoView({ block: "start", inline: "nearest" })
    }
  }

  private emitLocation(): void {
    const index = this.index
    if (index === null) {
      return
    }
    const location = comicLocation(this.page, index.pageCount, this.settings, this.pageOffset)
    this.lastLocation = location
    if (location.locatorType !== "comic-page") {
      return
    }
    const payload = location.locatorPayload
    const key = [
      payload.pageOffset.toFixed(4),
      payload.page,
      payload.direction,
      payload.mode,
      payload.fit,
      location.progressPercent.toFixed(3),
    ].join(":")
    if (key === this.lastEmittedKey) {
      return
    }
    this.lastEmittedKey = key
    for (const listener of this.listeners) {
      try {
        listener(location)
      } catch {
        // 订阅方错误不得中断阅读引擎。
      }
    }
  }

  private setCurrentPage(page: number): void {
    const index = this.index
    if (index === null) {
      return
    }
    const normalized = clampPage(page, index.pageCount)
    if (normalized === this.page) {
      this.updateCurrentMarker()
      return
    }
    const previous = this.page
    this.page = normalized
    this.travelDirection = normalized < previous ? -1 : 1
    this.updateCurrentMarker()
    this.emitLocation()
    if (this.continuous) {
      this.setStatus(null)
      this.maybeOriginalNotice()
      if (this.settings.mode !== "webtoon" && this.settings.fit === "original") {
        this.refreshOriginalForPageChange(previous)
      }
      void this.loadContinuousWindow(this.renderGeneration)
      this.releaseFarPages()
    }
  }

  private refreshOriginalForPageChange(previous: number): void {
    const previousSlot = this.slots.get(previous)
    if (!previousSlot) return
    const requestedOriginal = previousSlot.load?.variant === "original"
    if (requestedOriginal) previousSlot.load = null
    if ((requestedOriginal || previousSlot.variant === "original") && this.keepPages().has(previous)) {
      void this.loadSlot(previousSlot, this.renderGeneration)
    }
  }

  private handleScrolled(): void {
    if (
      !this.continuous ||
      this.slots.size === 0 ||
      this.pinchActive ||
      (performance.now() < this.suppressScrollUntil &&
        (this.settings.mode !== "webtoon" || Math.abs(this.programmaticTop - (this.root?.scrollTop ?? 0)) < 1))
    ) {
      return
    }
    const host = this.root
    if (host === null) {
      return
    }
    const hostRect = host.getBoundingClientRect()
    const webtoon = this.settings.mode === "webtoon"
    const visibleTop = hostRect.top + (webtoon ? 0 : Math.min(80, hostRect.height * 0.2))
    const container = this.viewport?.firstElementChild
    if (container) this.syncPageSlots(this.pageAtOffset(visibleTop - container.getBoundingClientRect().top))
    let bestPage = this.page
    let bestDistance = Number.POSITIVE_INFINITY
    for (const [page, slot] of this.slots) {
      const rect = slot.element.getBoundingClientRect()
      const visible =
        rect.bottom > hostRect.top && rect.top < hostRect.bottom
      slot.element.setAttribute("data-visible", visible ? "true" : "false")
      const distance = webtoon && rect.top <= visibleTop && rect.bottom > visibleTop ? -1 : Math.abs(rect.top - visibleTop)
      if (visible && distance < bestDistance) {
        bestDistance = distance
        bestPage = page
      }
    }
    if (webtoon) {
      const rect = this.slots.get(bestPage)?.element.getBoundingClientRect()
      if (rect && rect.height > 0) {
        const offset = (visibleTop - rect.top) / rect.height
        this.pageOffset = offset <= 0 ? 0 : originalOffset(offset, this.settings.trimMargins ? this.margins.get(bestPage) : null)
      }
    }
    if (bestPage !== this.page) this.setCurrentPage(bestPage)
    else if (webtoon) this.emitLocation()
  }

  private readonly handleScroll = (): void => {
    this.handleScrolled()
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (
      this.options.keyboardNavigation === false ||
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return
    }
    const target = event.target
    if (
      target instanceof Element &&
      target.closest("input, textarea, select, button, a[href], [contenteditable='true']") !== null
    ) {
      return
    }
    const rtl = this.settings.direction === "rtl"
    let direction: "previous" | "next"
    switch (event.key) {
      case "ArrowLeft":
        direction = rtl ? "next" : "previous"
        break
      case "ArrowRight":
        direction = rtl ? "previous" : "next"
        break
      case "ArrowDown":
      case "PageDown":
        direction = "next"
        break
      case "ArrowUp":
      case "PageUp":
        direction = "previous"
        break
      case " ":
        direction = event.shiftKey ? "previous" : "next"
        break
      case "Home":
        this.pageOffset = 0
        this.page = 1
        void this.renderCurrent()
        event.preventDefault()
        return
      case "End":
        this.pageOffset = 0
        this.page = this.index?.pageCount ?? 1
        void this.renderCurrent()
        event.preventDefault()
        return
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
    this.requestNavigate(direction)
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (
      this.options.tapNavigation !== true ||
      event.pointerType === "mouse" && event.button !== 0
    ) {
      return
    }
    this.pointer = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startedAt: Date.now(),
    }
  }

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const candidate = this.pointer
    this.pointer = null
    if (candidate === null || candidate.pointerId !== event.pointerId) {
      return
    }
    if (Date.now() - candidate.startedAt > 600) {
      return
    }
    if (
      Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) > 12
    ) {
      return
    }
    const target = event.target
    if (
      target instanceof Element &&
      target.closest("button, a[href], input, textarea, select, [role='button']") !== null
    ) {
      return
    }
    const rect = this.root?.getBoundingClientRect()
    if (rect === undefined || rect.width <= 0) {
      return
    }
    const ratio = (event.clientX - rect.left) / rect.width
    if (ratio < 0.3) {
      this.requestNavigate(
        this.settings.direction === "rtl" ? "next" : "previous",
      )
    } else if (ratio > 0.7) {
      this.requestNavigate(
        this.settings.direction === "rtl" ? "previous" : "next",
      )
    } else {
      this.options.onToggleToolbarsRequest?.()
    }
  }

  private readonly handlePointerCancel = (): void => {
    this.pointer = null
  }

  private attachInteraction(): void {
    const root = this.root
    if (root === null) {
      return
    }
    root.addEventListener("keydown", this.handleKeyDown)
    root.addEventListener("pointerdown", this.handlePointerDown)
    root.addEventListener("pointerup", this.handlePointerUp)
    root.addEventListener("pointercancel", this.handlePointerCancel)
    window.addEventListener("scroll", this.handleScroll, true)
  }

  private requestNavigate(direction: "previous" | "next"): void {
    if (this.options.onNavigateRequest !== undefined) {
      this.options.onNavigateRequest(direction)
      return
    }
    void this.advance(direction)
  }
}

export function createComicReaderEngine(
  options?: ComicReaderEngineOptions | "cbz" | "cbr",
): ComicReaderEngineContract {
  return new ComicReaderEngine(options)
}
