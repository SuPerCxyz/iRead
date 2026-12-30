import { describe, expect, it } from "vitest"
import { seekPageAnchor, seekTarget } from "../src/features/reader/epub/seek"
import { getChapterNavigation, getProgressPreview } from "../src/features/reader/shell/reader-progress-model"
import { readerEstimate } from "../src/features/reader/shell/use-reader-estimate"
import { withReaderMargins } from "../src/features/reader/shell/use-reader-settings-draft"
import type { EpubReaderManifest, ReaderLocation, ReaderManifest, ReaderTocItem } from "../src/features/reader/types"

const entry = (index: number, fragment = ""): ReaderTocItem => ({
  title: "章节" + index + fragment, level: 0, href: index + ".xhtml", resourceId: "c" + index, fragment, children: [],
})
function ebook(toc: ReaderTocItem[] = []): EpubReaderManifest {
  const spine = [1000, 20, 0, 80].map((size, index) => ({ ...entry(index), size, index, linear: index !== 0 }))
  return { format: "epub", formatData: { spine }, toc } as unknown as EpubReaderManifest
}

describe("移动阅读进度", () => {
  it("仅使用线性资源实际大小，精确章界进入下一章", () => {
    const manifest = ebook()
    expect(seekTarget(manifest, -1)).toBeNull()
    expect(seekTarget(manifest, 0)).toEqual({ index: 1, fraction: 0 })
    expect(seekTarget(manifest, 20)).toEqual({ index: 3, fraction: 0 })
    expect(seekTarget(manifest, 60)).toEqual({ index: 3, fraction: 0.5 })
    expect(seekTarget(manifest, 100)).toEqual({ index: 3, fraction: 1 })
    expect(getProgressPreview(manifest, 60, null)).toMatchObject({ page: null, chapter: "第 4 节", chapterEnd: 100 })
    expect(seekPageAnchor(.52, 12)).toBeCloseTo(5 / 9)
    expect(seekPageAnchor(1, 3)).toBe(0)
    expect(seekPageAnchor(1, 6)).toBe(1)
  })
  it("不从未知偏移伪造标题和刻度，仅从当前已解析的目录锚点前后跳转", () => {
    const manifest = ebook([entry(99), entry(1), entry(3, "a"), entry(3, "b"), entry(3, "b")])
    const first = getChapterNavigation(manifest, null, null)
    expect(first.ticks).toEqual([])
    expect(first.next?.locatorPayload).toMatchObject({ spineIndex: 1 })
    expect(getProgressPreview(manifest, 20, null)).toMatchObject({ chapter: "第 4 节", chapterEnd: null })
    const anchor = getChapterNavigation(manifest, first.next, null).next
    const current = getChapterNavigation(manifest, anchor, null, undefined, "2")
    expect(current.title).toBe("章节3a")
    expect(current.previous?.locatorPayload).toMatchObject({ spineIndex: 1 })
    expect(current.next?.locatorPayload).toMatchObject({ anchorId: "b" })
    expect(getChapterNavigation(manifest, anchor, null, undefined, "3").next).toBeNull()
  })
  it("PDF 跳过外部链接和失效页，保存目标坐标；单页漫画仅显示页码", () => {
    const manifest = { format: "pdf", toc: [], formatData: { pageCount: 11 } } as unknown as ReaderManifest
    const outline = [1, 2, 12, 6].map(page => ({
      title: "PDF " + page, page, children: [], level: 0, destination: { page, top: 10 }, url: page === 2 ? "external" : null,
    }))
    const position = { locatorType: "pdf-page", locatorPayload: { page: 4 } } as ReaderLocation
    const nav = getChapterNavigation(manifest, position, 11, outline)
    expect(nav).toMatchObject({ ticks: [50], title: "PDF 1", previous: null, nextDestination: { page: 6, top: 10 } })
    expect(getProgressPreview(manifest, 50, null, outline)).toMatchObject({ page: 6, chapter: "PDF 6", chapterEnd: 100 })
    expect(getProgressPreview({ ...manifest, format: "cbr" } as ReaderManifest, 100, 1)).toMatchObject({ page: 1, chapter: null })
  })
  it("使用真实快照估时，缺少章界或有效样本时不推算", () => {
    expect(readerEstimate(120, 20, 30, 50)).toBe("本章余约 2 分钟 · 全书余约 7 分钟")
    expect(readerEstimate(120, 20, 40, null)).toBe("全书余约 6 分钟")
    expect(readerEstimate(59, 20, 50, 60)).toBeNull()
    expect(readerEstimate(120, 0, 50, 60)).toBeNull()
    expect(readerEstimate(120, 10, 100, 100)).toBeNull()
  })
  it("只替换手机独立窗口内置上下留白，保留显式 0 和 4，且不污染保存对象", () => {
    const values = { reflow: { verticalMargin: 4, fontSize: 20 } }
    const builtIn = { reflow: { verticalMargin: "built-in" } }
    expect(withReaderMargins(values, builtIn, true)).toEqual({ reflow: { verticalMargin: 2, fontSize: 20 } })
    expect(withReaderMargins(values, builtIn, false)).toBe(values)
    expect(values.reflow.verticalMargin).toBe(4)
    expect(withReaderMargins(values, { "reflow.verticalMargin": "global" }, true)).toBe(values)
    expect(withReaderMargins({ "reflow.verticalMargin": 0 }, undefined, true)).toEqual({ "reflow.verticalMargin": 0 })
    expect(withReaderMargins({}, undefined, true)).toEqual({ reflow: { verticalMargin: 2 } })
  })
})
