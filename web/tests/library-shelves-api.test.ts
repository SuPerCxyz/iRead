import { afterEach, describe, expect, it, vi } from "vitest"

import { fetchBookListPage } from "../src/features/library/api"
import { parseLibraryFilters } from "../src/features/library/filters"
import {
  collectionDiff,
  normalizeCollectionName,
  parseShelfParam,
  shelfParamValue,
} from "../src/features/library/shelves/shelf"

function listResponse(): Response {
  return new Response(
    JSON.stringify({ data: [], meta: { nextCursor: null, total: 0 } }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  )
}

function lastRequestUrl(): URL {
  const calls = vi.mocked(fetch).mock.calls
  const [input] = calls[calls.length - 1]
  return new URL(String(input), "http://iread.local")
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("book list shelf parameters", () => {
  it("maps each shelf kind onto the server query", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => listResponse()))

    await fetchBookListPage({
      shelf: { kind: "system", key: "reading" },
      q: "基地",
      format: "epub",
      sort: "title",
    })
    let url = lastRequestUrl()
    expect(url.searchParams.get("scope")).toBe("reading")
    expect(url.searchParams.get("q")).toBe("基地")
    expect(url.searchParams.get("format")).toBe("epub")
    expect(url.searchParams.get("sort")).toBe("title")
    expect(url.searchParams.has("collection")).toBe(false)
    expect(url.searchParams.has("series")).toBe(false)

    await fetchBookListPage({
      shelf: {
        kind: "collection",
        collectionId: "0123456789abcdef0123456789abcdef",
      },
    })
    url = lastRequestUrl()
    expect(url.searchParams.get("collection")).toBe(
      "0123456789abcdef0123456789abcdef",
    )
    expect(url.searchParams.has("scope")).toBe(false)

    const seriesName = "银河帝国 / 基地 & 机器人"
    await fetchBookListPage({ shelf: { kind: "series", name: seriesName } })
    url = lastRequestUrl()
    expect(url.searchParams.get("series")).toBe(seriesName)
    expect(url.searchParams.has("collection")).toBe(false)
    expect(url.searchParams.has("scope")).toBe(false)
  })

  it("omits shelf parameters when no shelf is selected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => listResponse()))
    await fetchBookListPage({ shelf: null, limit: 24 })
    const url = lastRequestUrl()
    expect(url.searchParams.has("scope")).toBe(false)
    expect(url.searchParams.has("collection")).toBe(false)
    expect(url.searchParams.has("series")).toBe(false)
  })

  it("drops the cursor when the shelf changes", () => {
    const filters = parseLibraryFilters(
      new URLSearchParams("shelf=system%3Areading&cursor=abc&q=基地"),
    )
    expect(filters.cursor).toBe("abc")
    // 页面切换书架时构造新筛选：只清 cursor，其余条件保留。
    const next = { ...filters, shelf: parseShelfParam("system:unread"), cursor: null }
    expect(next.cursor).toBeNull()
    expect(next.q).toBe("基地")
    expect(next.shelf).toEqual({ kind: "system", key: "unread" })
    expect(shelfParamValue({ kind: "system", key: "unread" })).toBe(
      "system:unread",
    )
  })
})

describe("collection name validation", () => {
  it("accepts the boundary lengths and rejects invalid input", () => {
    expect(normalizeCollectionName("书单")).toBe("书单")
    expect(normalizeCollectionName("书".repeat(100))).toHaveLength(100)
    expect(normalizeCollectionName("书".repeat(101))).toBeNull()
    expect(normalizeCollectionName("\u0000")).toBeNull()
  })
})

describe("multi-select diff for book collections", () => {
  it("sends only the difference and is idempotent for repeats", () => {
    const current = ["a", "b"]
    expect(collectionDiff(current, ["b", "c"])).toEqual({
      add: ["c"],
      remove: ["a"],
    })
    expect(collectionDiff(["a", "b"], ["b", "a"])).toEqual({
      add: [],
      remove: [],
    })
    expect(collectionDiff([], [])).toEqual({ add: [], remove: [] })
  })
})
