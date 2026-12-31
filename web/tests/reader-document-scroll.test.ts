import { describe, expect, it } from "vitest"

import {
  DOCUMENT_PAGE_SWIPE_PX,
  continuousDocumentScrollHeight,
  largerSwipeExtent,
  normalizePagePosition,
  pageDocumentScrollHeight,
  pageScrollTop,
  swipeDirectionFromExtent,
} from "../src/features/reader/shell/reader-document-scroll"

describe("移动浏览器文档滚动占位", () => {
  it("连续模式把正文可滚动范围一比一映射到文档根滚动", () => {
    expect(continuousDocumentScrollHeight(827, 5000, 827)).toBe(5000)
    expect(continuousDocumentScrollHeight(827, 5000, 800)).toBe(5027)
    expect(continuousDocumentScrollHeight(827, 800, 800)).toBe(827)
    expect(continuousDocumentScrollHeight(0, -1, 100)).toBe(1)
  })

  it("分页模式为每页保留一屏，并在末尾多留一屏用于边界滑动", () => {
    expect(pageDocumentScrollHeight(827, 3)).toBe(3308)
    expect(pageDocumentScrollHeight(827, 1)).toBe(1654)
    expect(pageDocumentScrollHeight(0, 0)).toBe(2)
  })

  it("页槽位置始终落在有效页范围内", () => {
    expect(normalizePagePosition(2, 4)).toEqual({ index: 2, count: 4 })
    expect(normalizePagePosition(-3, 4)).toEqual({ index: 0, count: 4 })
    expect(normalizePagePosition(99, 4)).toEqual({ index: 3, count: 4 })
    expect(normalizePagePosition(Number.NaN, 0)).toEqual({ index: 0, count: 1 })
    expect(pageScrollTop(2, 827)).toBe(1654)
    expect(pageScrollTop(-1, 827)).toBe(0)
  })

  it("纵向根滚动超过阈值才产生翻页方向，并保留最大滑动方向", () => {
    expect(swipeDirectionFromExtent(DOCUMENT_PAGE_SWIPE_PX - 1)).toBeNull()
    expect(swipeDirectionFromExtent(DOCUMENT_PAGE_SWIPE_PX)).toBe("next")
    expect(swipeDirectionFromExtent(-DOCUMENT_PAGE_SWIPE_PX - 1)).toBe("previous")
    expect(largerSwipeExtent(0, -48)).toBe(-48)
    expect(largerSwipeExtent(-48, 24)).toBe(-48)
    expect(largerSwipeExtent(-48, 96)).toBe(96)
  })
})
