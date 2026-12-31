import type { BookFormat } from "@/features/library/types"

import type { ComicReaderEngineContract, ComicReaderEngineOptions } from "../comic"
import type { EpubReaderEngine } from "../epub"
import type { PdfReaderEngine, PdfMountOptions, PdfReaderEngineOptions } from "../pdf"
import type { ReaderSelection, ReadingCoverageSample } from "../reading-tools"
import type { ReaderFormat, ReaderLocation, ReaderManifest } from "../types"

/**
 * 格式引擎适配器接口。共享 Shell 只依赖这些方法，
 * 不把 EPUB/PDF/漫画的正文、缓存或 worker 细节写进 Shell。
 */
export interface ReaderCapabilities {
  canRender: boolean
  canNavigate: boolean
  canSearch: boolean
  canZoom: boolean
  features: string[]
  unavailableReason: string
}

export interface ReaderViewportMetrics {
  width: number
  height: number
  visualWidth: number
  visualHeight: number
  offsetTop: number
  offsetLeft: number
  scale: number
  devicePixelRatio: number
}

export type ReaderEngineResult =
  | { ok: true }
  | { ok: false; superseded: true }
  | { ok: false; reason: string; retryable: boolean }

export interface ReaderMountOptions extends PdfMountOptions {
  fromStart?: boolean
  initialLocation?: ReaderLocation
}

export interface ReaderEngine {
  readonly format: BookFormat
  readonly capabilities: ReaderCapabilities
  mount(
    host: HTMLElement,
    manifest: ReaderManifest,
    signal: AbortSignal,
    options?: ReaderMountOptions,
  ): Promise<void>
  unmount(): void
  restore(location: ReaderLocation): Promise<ReaderEngineResult>
  navigateTo(location: ReaderLocation): Promise<ReaderEngineResult>
  advance(direction: "previous" | "next"): Promise<ReaderEngineResult>
  getLocation?(): ReaderLocation | null
  getSelection?(): ReaderSelection | null
  /** 分页模式用于映射文档滚动页槽；连续模式返回 null。 */
  getDocumentScrollPage?(): { index: number; count: number } | null
  getReadingCoverageSample?(): ReadingCoverageSample | null
  subscribeLocation(listener: (location: ReaderLocation) => void): () => void
  handleViewportChange(metrics: ReaderViewportMetrics): void
  dispose(): void
  /** 双指整体缩放；未实现的引擎可以省略，Shell 会退化为普通点击/翻页。 */
  getZoom?(): number
  beginPinch?(x: number, y: number): void
  updatePinch?(scale: number, x: number, y: number): void
  endPinch?(commit?: boolean): void
  resetZoom?(): void
  /**
   * 按视口滚动正文：正数向下、负数向上。
   * 分页模式折算为翻页，滚动模式按像素滚动；未实现该能力的格式
   * （PDF/漫画）保持浏览器默认行为，Shell 不猜测格式细节。
   */
  scrollBy?(delta: number): Promise<ReaderEngineResult>
}

const UNAVAILABLE_REASONS: Record<ReaderFormat, string> = {
  epub: "EPUB 阅读引擎当前不可用。",
  pdf: "PDF 阅读引擎当前不可用。",
  cbz: "漫画阅读引擎当前不可用。",
  cbr: "漫画阅读引擎当前不可用。",
}

export type ReaderEngineOptions = PdfReaderEngineOptions & ComicReaderEngineOptions
type Factory = (options: ReaderEngineOptions) => ReaderEngine
const factories = new Map<ReaderFormat, Promise<Factory>>()

async function loadFactory(format: ReaderFormat): Promise<Factory> {
  if (format === "epub") return (await import("../epub")).createEpubReaderEngine
  if (format === "pdf") return (await import("../pdf")).createPdfReaderEngine
  const { createComicReaderEngine } = await import("../comic")
  return options => createComicReaderEngine({ ...options, format })
}

// Suspense 重试渲染时必须复用同一个 Promise。引擎实例仍由当前阅读会话独占。
export function readerEngineFactory(format: ReaderFormat): Promise<Factory> {
  const existing = factories.get(format)
  if (existing) return existing
  const factory = loadFactory(format)
  factories.set(format, factory)
  return factory
}

export function isEpubReaderEngine(
  engine: ReaderEngine | null,
): engine is EpubReaderEngine {
  return engine !== null && engine.format === "epub"
}

export function isPdfReaderEngine(
  engine: ReaderEngine | null,
): engine is PdfReaderEngine {
  return engine?.format === "pdf"
}

export function isComicReaderEngine(
  engine: ReaderEngine | null,
): engine is ComicReaderEngineContract {
  return engine?.format === "cbr" || engine?.format === "cbz"
}

export function readerEngineUnavailableMessage(format: ReaderFormat): string {
  return UNAVAILABLE_REASONS[format]
}
