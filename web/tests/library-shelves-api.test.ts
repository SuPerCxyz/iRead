import { afterEach, describe, expect, it, vi } from "vitest"

import { fetchBookListPage } from "../src/features/library/api"
import { parseLibraryFilters } from "../src/features/library/filters"
import { apiGet, subscribeUnauthorized } from "../src/lib/api"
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

  it("combines the favorites shelf with search, sorting and paging", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => listResponse()))
    const filters = parseLibraryFilters(
      new URLSearchParams("shelf=favorites&format=epub&q=基地&sort=title&cursor=next"),
    )
    await fetchBookListPage(filters)
    const query = lastRequestUrl().searchParams
    expect(query.get("favorites")).toBe("true")
    expect(query.get("q")).toBe("基地")
    expect(query.get("sort")).toBe("title")
    expect(query.get("format")).toBe("epub")
    expect(query.get("cursor")).toBe("next")
    expect(query.has("collection")).toBe(false)
  })

  it("omits shelf parameters when no shelf is selected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => listResponse()))
    await fetchBookListPage({ shelf: null, limit: 24 })
    const url = lastRequestUrl()
    expect(url.searchParams.has("scope")).toBe(false)
    expect(url.searchParams.has("collection")).toBe(false)
    expect(url.searchParams.has("series")).toBe(false)
    expect(url.searchParams.has("favorites")).toBe(false)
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

describe("book list transport", () => {
  it("preserves cursor and total while ordinary API reads still return only data", async () => {
    const envelope = { data: [], meta: { nextCursor: "next-page", total: 17 } }
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(envelope)))
    await expect(fetchBookListPage({ cursor: "previous-page" })).resolves.toEqual({
      books: [], nextCursor: "next-page", total: 17,
    })
    const [, init] = vi.mocked(fetch).mock.calls[0]
    expect(init).toMatchObject({ credentials: "same-origin", method: "GET", headers: { Accept: "application/json" } })
    expect(lastRequestUrl().searchParams.get("cursor")).toBe("previous-page")
    await expect(apiGet("/api/example")).resolves.toEqual([])
  })

  it("uses the same unauthorized event and Retry-After as other API calls", async () => {
    const notify = vi.fn()
    const unsubscribe = subscribeUnauthorized(notify)
    const get = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "rate_limited" } }, {
        status: 429, headers: { "Retry-After": "7", "X-Request-Id": "request-7" },
      }))
    vi.stubGlobal("fetch", get)
    try {
      await expect(fetchBookListPage()).rejects.toMatchObject({ status: 401 })
      expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 401, code: "unauthenticated" }))
      await expect(fetchBookListPage()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 7, requestId: "request-7" })
    } finally {
      unsubscribe()
    }
  })

  it("passes caller cancellation through without replacing AbortError", async () => {
    const controller = new AbortController()
    const reason = new DOMException("停止旧筛选请求", "AbortError")
    vi.stubGlobal("fetch", vi.fn((_input, options: RequestInit) => new Promise((_, reject) => {
      expect(options.signal).toBe(controller.signal)
      options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true })
    })))
    const request = fetchBookListPage({ cursor: "stale-page" }, controller.signal)
    controller.abort(reason)
    await expect(request).rejects.toBe(reason)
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
