/**
 * 移动浏览器文档滚动的纯计算。
 *
 * 固定阅读外壳覆盖视口，文档流中的占位层负责提供真实的根滚动距离。
 * 连续模式把占位高度映射到正文可滚动范围，分页模式按屏建立页槽。
 */

export type ReaderDocumentScrollMode = "continuous" | "page"

export interface ReaderDocumentPagePosition {
  index: number
  count: number
}

/** 分页模式判定纵向滑动的最小根滚动距离。 */
export const DOCUMENT_PAGE_SWIPE_PX = 40
/** 根滚动停止后等待翻页的毫秒数。 */
export const DOCUMENT_PAGE_SETTLE_MS = 160

function positiveInteger(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback
  }
  return Math.max(1, Math.round(value))
}

export function continuousDocumentScrollHeight(
  viewportHeight: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  const viewport = positiveInteger(viewportHeight, 1)
  const range = Number.isFinite(scrollHeight) && Number.isFinite(clientHeight)
    ? Math.max(0, Math.ceil(scrollHeight) - Math.floor(clientHeight))
    : 0
  return viewport + range
}

/**
 * 每个页面占一屏，并在末尾额外保留一屏用于末页滑动和边界反馈。
 * 这样单页章节也能产生真实的根滚动，不会因没有可滚动空间而无法收起工具栏。
 */
export function pageDocumentScrollHeight(
  viewportHeight: number,
  pageCount: number,
): number {
  const viewport = positiveInteger(viewportHeight, 1)
  const count = positiveInteger(pageCount, 1)
  return (count + 1) * viewport
}

export function normalizePagePosition(
  index: number,
  count: number,
): ReaderDocumentPagePosition {
  const safeCount = positiveInteger(count, 1)
  const safeIndex = Number.isFinite(index)
    ? Math.min(safeCount - 1, Math.max(0, Math.floor(index)))
    : 0
  return { index: safeIndex, count: safeCount }
}

export function pageScrollTop(index: number, pageHeight: number): number {
  return Math.max(0, Math.floor(Number.isFinite(index) ? index : 0)) *
    positiveInteger(pageHeight, 1)
}

export function swipeDirectionFromExtent(
  extent: number,
  threshold = DOCUMENT_PAGE_SWIPE_PX,
): "previous" | "next" | null {
  if (!Number.isFinite(extent) || Math.abs(extent) < threshold) {
    return null
  }
  return extent > 0 ? "next" : "previous"
}

export function largerSwipeExtent(current: number, next: number): number {
  if (!Number.isFinite(next)) {
    return current
  }
  return Math.abs(next) > Math.abs(current) ? next : current
}
