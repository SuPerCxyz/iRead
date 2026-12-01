import { describe, expect, it } from "vitest"

import {
  buildLibrarySearchParams,
  hasActiveFilters,
  libraryFilterSummary,
  parseLibraryFilters,
} from "../src/features/library/filters"
import {
  collectionDiff,
  collectionNameError,
  normalizeCollectionName,
  parseShelfParam,
  sameShelf,
  shelfCount,
  shelfDisplayCount,
  shelfParamValue,
  shelfTitle,
  visibleSeries,
} from "../src/features/library/shelves/shelf"
import {
  parseShelfGroupState,
  serializeShelfGroupState,
} from "../src/features/library/shelves/hooks"
import {
  parseBookCollections,
  parseCollection,
  parseShelves,
} from "../src/features/library/shelves/types"

const COLLECTION_ID = "0123456789abcdef0123456789abcdef"

function collection(overrides: Record<string, unknown> = {}) {
  return {
    collectionId: COLLECTION_ID,
    name: "科幻",
    description: null,
    icon: "star",
    color: "blue",
    sortOrder: 2,
    bookCount: 3,
    createdAt: "2026-11-10T00:00:00Z",
    updatedAt: "2026-11-10T00:00:00Z",
    ...overrides,
  }
}

const shells = parseShelves({
  system: [
    { key: "reading", label: "在读", count: 4 },
    { key: "unread", label: "未读", count: 6 },
    { key: "finished", label: "已读完", count: 2 },
    { key: "recent", label: "最近添加", count: 9 },
    { key: "quick", label: "快速读完", count: 1 },
    { key: "metadata_missing", label: "元数据待完善", count: 0 },
  ],
  collections: [collection()],
  series: [{ name: "银河帝国", count: 3 }],
})

describe("shelf URL contract", () => {
  it("parses the four library shelf kinds", () => {
    expect(parseShelfParam("system:reading")).toEqual({
      kind: "system",
      key: "reading",
    })
    expect(parseShelfParam(`collection:${COLLECTION_ID}`)).toEqual({
      kind: "collection",
      collectionId: COLLECTION_ID,
    })
    expect(parseShelfParam("series:银河帝国")).toEqual({
      kind: "series",
      name: "银河帝国",
    })
    expect(parseShelfParam("favorites")).toEqual({ kind: "favorites" })
    expect(shelfParamValue({ kind: "favorites" })).toBe("favorites")
  })

  it("keeps colons inside series names and rejects unknown shelves", () => {
    expect(parseShelfParam("series:三体: 地球往事")).toEqual({
      kind: "series",
      name: "三体: 地球往事",
    })
    expect(parseShelfParam("system:unknown")).toBeNull()
    expect(parseShelfParam("collection:not-an-id")).toBeNull()
    expect(parseShelfParam("series:")).toBeNull()
    expect(parseShelfParam("")).toBeNull()
    expect(parseShelfParam(null)).toBeNull()
  })

  it("serializes and compares shelves without losing special characters", () => {
    expect(shelfParamValue({ kind: "system", key: "finished" })).toBe(
      "system:finished",
    )
    expect(
      shelfParamValue({ kind: "series", name: "A&B = C?D" }),
    ).toBe("series:A&B = C?D")
    const parsed = parseShelfParam(
      shelfParamValue({ kind: "series", name: "A&B = C?D" }),
    )
    expect(parsed).toEqual({ kind: "series", name: "A&B = C?D" })
    expect(
      sameShelf(
        { kind: "system", key: "reading" },
        { kind: "system", key: "reading" },
      ),
    ).toBe(true)
    expect(
      sameShelf(
        { kind: "system", key: "reading" },
        { kind: "system", key: "unread" },
      ),
    ).toBe(false)
    expect(sameShelf(null, null)).toBe(true)
    expect(sameShelf(null, { kind: "system", key: "reading" })).toBe(false)
  })

  it("reads shelf from URL and preserves other filters", () => {
    const filters = parseLibraryFilters(
      new URLSearchParams(
        `shelf=collection:${COLLECTION_ID}&format=pdf&q=基地&sort=title&cursor=abc`,
      ),
    )
    expect(filters.shelf).toEqual({
      kind: "collection",
      collectionId: COLLECTION_ID,
    })
    expect(filters.format).toBe("pdf")
    expect(filters.q).toBe("基地")
    expect(filters.sort).toBe("title")
    expect(filters.cursor).toBe("abc")

    // 切换书架时由页面清 cursor，这里验证序列化保留其余筛选。
    const params = buildLibrarySearchParams({ ...filters, cursor: null })
    expect(params.get("shelf")).toBe(`collection:${COLLECTION_ID}`)
    expect(params.get("format")).toBe("pdf")
    expect(params.get("q")).toBe("基地")
    expect(params.get("sort")).toBe("title")
    expect(params.has("cursor")).toBe(false)
  })

  it("round-trips encoded series names through URLSearchParams", () => {
    const seriesName = "三体 / 地球往事 & 黑暗森林"
    const filters = parseLibraryFilters(
      new URLSearchParams(buildLibrarySearchParams({
        q: "",
        format: null,
        readingState: null,
        sort: "recent-added",
        shelf: { kind: "series", name: seriesName },
        cursor: null,
        limit: 24,
      })),
    )
    expect(filters.shelf).toEqual({ kind: "series", name: seriesName })
  })

  it("accepts the legacy scope/collection/series parameters", () => {
    expect(
      parseLibraryFilters(new URLSearchParams("scope=reading")).shelf,
    ).toEqual({ kind: "system", key: "reading" })
    expect(
      parseLibraryFilters(new URLSearchParams(`collection=${COLLECTION_ID}`))
        .shelf,
    ).toEqual({ kind: "collection", collectionId: COLLECTION_ID })
    expect(
      parseLibraryFilters(new URLSearchParams("series=银河帝国")).shelf,
    ).toEqual({ kind: "series", name: "银河帝国" })
  })

  it("keeps shelf out of the filter summary but in the page header", () => {
    const filters = parseLibraryFilters(
      new URLSearchParams(`shelf=system:reading`),
    )
    // 书架由页面标题与「返回全部图书」承担，不重复出现在筛选条。
    expect(hasActiveFilters(filters)).toBe(false)
    expect(libraryFilterSummary(filters)).toEqual([])
  })
})

describe("collection names", () => {
  it("trims and accepts 1–100 characters", () => {
    expect(normalizeCollectionName("  科幻  ")).toBe("科幻")
    expect(normalizeCollectionName("名".repeat(100))).toBe("名".repeat(100))
    expect(normalizeCollectionName("名".repeat(101))).toBeNull()
    expect(normalizeCollectionName("   ")).toBeNull()
    expect(normalizeCollectionName("a\u0000b")).toBeNull()
  })

  it("explains invalid names for the form", () => {
    expect(collectionNameError("")).toBe("书架名称不能为空。")
    expect(collectionNameError("名".repeat(101))).toContain("100")
    expect(collectionNameError("坏\u0000名")).toContain("无效字符")
    expect(collectionNameError("正常")).toBeNull()
  })
})

describe("shelf counts and titles", () => {
  it("reads real counts from the shelves snapshot", () => {
    expect(
      shelfTitle({ kind: "system", key: "reading" }, shells),
    ).toBe("在读")
    expect(shelfCount({ kind: "system", key: "reading" }, shells)).toBe(4)
    expect(
      shelfCount({ kind: "collection", collectionId: COLLECTION_ID }, shells),
    ).toBe(3)
    expect(
      shelfTitle({ kind: "collection", collectionId: COLLECTION_ID }, shells),
    ).toBe("科幻")
    expect(shelfCount({ kind: "series", name: "银河帝国" }, shells)).toBe(3)
  })

  it("does not invent counts while the snapshot is missing", () => {
    expect(shelfCount({ kind: "system", key: "reading" }, undefined)).toBeNull()
    expect(shelfDisplayCount(null)).toBeNull()
    expect(shelfDisplayCount(0)).toBe("0")
    expect(shelfDisplayCount(12)).toBe("12")
    expect(shelfTitle({ kind: "collection", collectionId: COLLECTION_ID }, undefined))
      .toBe("书架")
    expect(shelfTitle({ kind: "favorites" }, undefined)).toBe("收藏")
  })

  it("previews a limited number of series with the hidden total", () => {
    const series = Array.from({ length: 8 }, (_, index) => ({
      name: `系列 ${index}`,
      count: index + 1,
    }))
    const preview = visibleSeries(series, 5, false)
    expect(preview.items).toHaveLength(5)
    expect(preview.hidden).toBe(3)
    expect(visibleSeries(series, 5, true)).toEqual({
      items: series,
      hidden: 0,
    })
    expect(visibleSeries(series.slice(0, 2), 5, false)).toEqual({
      items: series.slice(0, 2),
      hidden: 0,
    })
  })
})

describe("collection multi-select diff", () => {
  it("returns only added and removed ids", () => {
    expect(collectionDiff(["a", "b"], ["b", "c"])).toEqual({
      add: ["c"],
      remove: ["a"],
    })
    expect(collectionDiff(["a"], ["a"])).toEqual({ add: [], remove: [] })
    expect(collectionDiff([], ["a", "b"])).toEqual({
      add: ["a", "b"],
      remove: [],
    })
    expect(collectionDiff(["a", "b"], [])).toEqual({
      add: [],
      remove: ["a", "b"],
    })
  })
})

describe("shelf group collapse persistence", () => {
  it("round-trips the localStorage payload", () => {
    const state = { system: true, collections: false, series: true }
    expect(parseShelfGroupState(serializeShelfGroupState(state))).toEqual(state)
  })

  it("opens only manual shelves by default", () => {
    const defaults = { system: false, collections: true, series: false }
    for (const input of [null, "not-json", '{"version":3,"groups":{}}', '{"version":2,"groups":{}}']) {
      expect(parseShelfGroupState(input)).toEqual(defaults)
    }
  })

  it("applies the new defaults to legacy preferences while retaining the manual shelf state", () => {
    expect(
      parseShelfGroupState('{"version":1,"groups":{"system":true,"series":true,"collections":false}}'),
    ).toEqual({ system: false, collections: false, series: false })
  })
})

describe("shelves DTO parsing", () => {
  it("parses counts, nullable text and rejects invalid keys", () => {
    const parsed = parseShelves({
      system: [{ key: "reading", label: "在读", count: 0 }],
      collections: [collection({ description: "说明", icon: null })],
      series: [],
    })
    expect(parsed.system[0].count).toBe(0)
    expect(parsed.collections[0].description).toBe("说明")
    expect(parsed.collections[0].icon).toBeNull()
    expect(parsed.favoritesCount).toBe(0)
    expect(parseShelves({ ...parsed, favoritesCount: 3 }).favoritesCount).toBe(3)
    expect(() =>
      parseShelves({
        system: [{ key: "unknown", label: "?", count: 0 }],
        collections: [],
        series: [],
      }),
    ).toThrowError(/智能书架/)
  })

  it("parses book collection chips and rejects malformed payloads", () => {
    expect(parseBookCollections({ collections: [collection()] })).toHaveLength(1)
    expect(() => parseBookCollections({ collections: "x" })).toThrow()
    expect(() => parseCollection(collection({ bookCount: -1 }))).toThrow()
  })
})
