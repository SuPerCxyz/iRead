import { describe, expect, it } from "vitest"

import {
  BOOK_FACT_ORDER,
  BOOK_IDENTITY_ORDER,
  BOOK_INFO_ORDER,
  bookAuthorsFor,
  bookSubtitleFor,
  detailFactRows,
} from "../src/features/library/components/book-info"
import type { BookDetail, BookSummary } from "../src/features/library/types"

const CANONICAL_ORDER = [
  "cover",
  "title",
  "subtitle",
  "authors",
  "format",
  "status",
  "progress",
  "fileSize",
  "pageCount",
  "publisher",
  "language",
  "publishedAt",
  "isbn",
  "series",
  "seriesIndex",
  "completion",
  "fileName",
]

function summary(overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    bookId: "book-1",
    title: "测试图书",
    subtitle: null,
    authors: ["作者甲"],
    format: "epub",
    byteSize: 1536,
    status: "ready",
    favorite: false,
    cover: null,
    progress: null,
    readingCapabilities: {
      canRead: true,
      unavailableReason: "",
      features: [],
    },
    createdAt: "2026-11-10T00:00:00Z",
    updatedAt: "2026-11-10T00:00:00Z",
    ...overrides,
  }
}

function detail(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    ...summary(),
    fileVersion: "a".repeat(64),
    originalFileName: "测试图书.epub",
    extension: "epub",
    metadata: {
      title: "测试图书",
      subtitle: null,
      language: "zh-CN",
      publisher: "测试出版社",
      publishedAt: "2026-01-02",
      identifier: "urn:uuid:book-1",
      authors: ["元数据作者"],
      series: "测试系列",
      seriesIndex: 2.5,
      pageCount: 128,
      coverResourceId: null,
      indexVersion: 1,
      extractionStatus: "ok",
      extractedAt: null,
    },
    indexTaskId: null,
    ...overrides,
  }
}

describe("书籍信息 canonical 顺序", () => {
  it("保留 identity 与详情字段的统一顺序", () => {
    expect(BOOK_IDENTITY_ORDER).toEqual(CANONICAL_ORDER.slice(0, 7))
    expect(BOOK_FACT_ORDER).toEqual(CANONICAL_ORDER.slice(7))
    expect(BOOK_INFO_ORDER).toEqual(CANONICAL_ORDER)
    expect(BOOK_INFO_ORDER).toHaveLength(17)
  })

  it("出版时间后显示系列与序号，然后显示文件名", () => {
    expect(BOOK_FACT_ORDER).toEqual([
      "fileSize",
      "pageCount",
      "publisher",
      "language",
      "publishedAt",
      "isbn",
      "series",
      "seriesIndex",
      "completion",
      "fileName",
    ])
  })
})

describe("书籍信息 helper", () => {
  it("副标题为空或全空白时返回 null", () => {
    expect(bookSubtitleFor(summary({ subtitle: "  " }))).toBeNull()
    expect(bookSubtitleFor(summary({ subtitle: "副标题" }))).toBe("副标题")
  })

  it("作者优先使用书籍作者，缺失时回退元数据作者", () => {
    expect(bookAuthorsFor(summary({ authors: ["甲"] }))).toEqual(["甲"])
    expect(
      bookAuthorsFor({
        authors: [],
        metadata: { authors: ["元数据作者"] },
      }),
    ).toEqual(["元数据作者"])
  })

  it("详情 facts 按 canonical 顺序生成，省略格式与标识", () => {
    const rows = detailFactRows(detail())
    expect(rows.map((row) => row.key)).toEqual(BOOK_FACT_ORDER.filter((key) => key !== "isbn" && key !== "completion"))
    expect(rows.map((row) => row.label)).toEqual([
      "文件大小",
      "页数",
      "出版社",
      "语言",
      "出版时间",
      "系列",
      "系列序号",
      "文件名",
    ])
    expect(rows.map((row) => row.value)).toEqual([
      "1.5 KB",
      "128",
      "测试出版社",
      "zh-CN",
      "2026-01-02",
      "测试系列",
      "2.5",
      "测试图书.epub",
    ])
    expect(rows.filter((row) => row.wide).map((row) => row.key)).toEqual(["fileName"])
    expect(rows.some((row) => row.label === "格式")).toBe(false)
  })

  it("缺失元数据字段时只保留有值的 facts", () => {
    const rows = detailFactRows(detail({ metadata: null }))
    expect(rows.map((row) => row.key)).toEqual(["fileSize", "fileName"])
    expect(rows.map((row) => row.label)).toEqual(["文件大小", "文件名"])
  })

  it("显示经校验的 ISBN 和可辨识的旧完成依据", () => {
    const book = detail()
    if (!book.metadata) throw new Error("图书夹具缺少元数据")
    book.metadata.identifier = "urn:isbn:978-0-306-40615-7"
    book.readingActivity = { totalSeconds: 25, lastCompletion: { at: "2025-10-10T09:00:00Z", source: "legacy" } }
    const rows = detailFactRows(book)
    expect(rows.find((row) => row.key === "isbn")?.value).toBe("9780306406157")
    expect(rows.find((row) => row.key === "completion")?.value).toContain("旧进度时间")
    book.metadata.identifier = "9780306406151"
    expect(detailFactRows(book).some((row) => row.key === "isbn")).toBe(false)
  })
})
