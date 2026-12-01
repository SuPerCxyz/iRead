import { afterEach, describe, expect, it, vi } from "vitest"

import { epubVirtualPage, epubVirtualPageSection, epubVirtualPageSpan } from "../src/features/reader/epub/text-map"
import { readReadingRange, validReadingRange, writeReadingRange } from "../src/features/reader/shell/reading-range"
import { sourceLineExcerpt, sourceLineOffsets } from "../src/features/reader/shell/text-source-lines"

afterEach(() => vi.unstubAllGlobals())

describe("目录范围", () => {
  it("按书、版本和实际单位存取，旧版本清除时保留当前范围", () => {
    const values = new Map<string, string>()
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    } })
    expect(writeReadingRange("a", "before", "page", { start: 9, end: 15 })).toBe(true)
    expect(readReadingRange("a", "after", "page")).toBeNull()
    expect(readReadingRange("b", "before", "page")).toBeNull()
    expect(readReadingRange("a", "before", "line")).toBeNull()
    expect(writeReadingRange("a", "after", "page", { start: 1, end: 3 })).toBe(true)
    expect(writeReadingRange("a", "before", "page", null)).toBe(true)
    expect(readReadingRange("a", "before", "page")).toBeNull()
    expect(readReadingRange("a", "after", "page")).toEqual({ start: 1, end: 3 })
  })

  it("含首尾校验整数、逆序以及超出内容，并能处理不能写的本机存储", () => {
    expect(validReadingRange({ start: 2, end: 2 }, 2)).toBe(true)
    expect(validReadingRange({ start: 3, end: 2 }, 7)).toBe(false)
    expect(validReadingRange({ start: 0, end: 2 }, 7)).toBe(false)
    expect(validReadingRange({ start: 1.5, end: 2 }, 7)).toBe(false)
    expect(validReadingRange({ start: 1, end: 7 }, 6)).toBe(false)
    vi.stubGlobal("window", { get localStorage() { throw new Error("storage disabled") } })
    expect(readReadingRange("a", "v", "page")).toBeNull()
    expect(writeReadingRange("a", "v", "page", { start: 1, end: 2 })).toBe(false)
  })

  it("EPUB 逻辑页能回到同一长章节内的真实字符区间", () => {
    const layout = { starts: [1, 6], sizes: [5, 2], total: 7 }
    const target = epubVirtualPageSection(layout, 4)
    expect(target).toEqual({ index: 0, offset: 3, count: 5 })
    expect(epubVirtualPageSection(layout, 8)).toBeNull()
    const [start, end] = epubVirtualPageSpan(1_007, target!.offset, target!.count)
    expect(epubVirtualPage(layout, 0, start, 1_007)).toBe(4)
    expect(epubVirtualPage(layout, 0, end - 1, 1_007)).toBe(4)
    expect(epubVirtualPageSpan(1, 4, 5)).toEqual([0, 1])
  })

  it("保留原始换行与空行，截断很长的预览时保留 Unicode 字符", () => {
    const source = "甲\r\n\r乙\n"
    const offsets = sourceLineOffsets(source)
    expect([...offsets]).toEqual([0, 3, 4, 6])
    expect(sourceLineExcerpt(source, offsets, 2)).toEqual({ text: "", clipped: false })
    expect(sourceLineExcerpt(source, offsets, 3)).toEqual({ text: "乙", clipped: false })
    expect(sourceLineOffsets("")).toHaveLength(0)
    const long = `${"中".repeat(3999)}🌊文`
    expect(sourceLineExcerpt(long, sourceLineOffsets(long), 1)).toEqual({ text: "中".repeat(3999), clipped: true })
  })
})
