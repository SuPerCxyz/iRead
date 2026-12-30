import { afterEach, describe, expect, it, vi } from "vitest"

import type { ReaderProfile } from "../src/features/reader/types"
import {
  createReadingSessionTransport,
  type ReadingSessionReport,
  type ReadingSessionTransport,
} from "../src/features/reader/session/reading-session-api"
import {
  READING_SESSION_QUEUE_KEY,
  READING_SESSION_QUEUE_LIMIT,
  startSessionReplay,
  createLocalReadingSessionQueue,
} from "../src/features/reader/session/reading-session-queue"
import {
  READING_SESSION_MAX_SECONDS,
  ReadingSessionTracker,
} from "../src/features/reader/session/reading-session-tracker"
import { readerProfileFromViewport } from "../src/features/reader/settings/reader-profile"

/**
 * 只覆盖计时/上报纯逻辑：注入时钟、定时器、可见性与在线状态，
 * 不依赖真实 DOM 或网络。
 */

interface Sent {
  report: ReadingSessionReport
  keepalive: boolean
}

interface HarnessOptions {
  profile?: ReaderProfile
  online?: boolean
  heartbeatMs?: number
  focus?: () => boolean
  send?: (report: ReadingSessionReport) => Promise<void>
  queue?: ReturnType<typeof createLocalReadingSessionQueue>
}

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
  }
}

function createHarness(options: HarnessOptions = {}) {
  let nowMs = Date.parse("2026-11-17T02:00:00Z")
  const ticks = new Set<() => void>()
  let online = options.online ?? true
  let focus = true
  const sent: Sent[] = []
  const visibilityListeners = new Set<() => void>()
  const windowListeners = new Map<string, Set<() => void>>()
  const visibility = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener(_type: string, listener: () => void) {
      visibilityListeners.add(listener)
    },
    removeEventListener(_type: string, listener: () => void) {
      visibilityListeners.delete(listener)
    },
  }
  const windowTarget = {
    addEventListener(type: string, listener: () => void) {
      const set = windowListeners.get(type) ?? new Set()
      set.add(listener)
      windowListeners.set(type, set)
    },
    removeEventListener(type: string, listener: () => void) {
      windowListeners.get(type)?.delete(listener)
    },
  }
  const transport: ReadingSessionTransport = {
    async send(report, sendOptions) {
      if (options.send !== undefined) {
        await options.send(report)
      }
      sent.push({ report, keepalive: sendOptions?.keepalive === true })
    },
  }
  const queue =
    options.queue ?? createLocalReadingSessionQueue(memoryStorage())
  const createTracker = (
    bookId: string,
    overrides: {
      profile?: ReaderProfile
      heartbeatMs?: number
      send?: (report: ReadingSessionReport) => Promise<void>
    } = {},
  ): ReadingSessionTracker => {
    const trackerTransport: ReadingSessionTransport = {
      async send(report, sendOptions) {
        if (overrides.send !== undefined) {
          await overrides.send(report)
        }
        sent.push({ report, keepalive: sendOptions?.keepalive === true })
      },
    }
    return new ReadingSessionTracker({
      bookId,
      profile: () => overrides.profile ?? options.profile ?? "web",
      transport:
        overrides.send !== undefined ? trackerTransport : transport,
      queue,
      now: () => nowMs,
      heartbeatMs: overrides.heartbeatMs ?? options.heartbeatMs,
      setInterval: (callback) => {
        ticks.add(callback)
        return callback
      },
      clearInterval: (handle) => {
        ticks.delete(handle as () => void)
      },
      visibilityTarget: visibility,
      focusState: () => focus,
      onlineState: () => online,
      windowTarget,
    })
  }
  const tracker = createTracker("book-1")
  const advance = (ms: number) => {
    const steps = Math.max(0, Math.floor(ms / 1000))
    for (let index = 0; index < steps; index += 1) {
      nowMs += 1000
      for (const callback of [...ticks]) {
        callback()
      }
    }
  }
  const fireVisibility = (state: DocumentVisibilityState) => {
    visibility.visibilityState = state
    for (const listener of [...visibilityListeners]) {
      listener()
    }
  }
  const fireWindow = (type: string) => {
    for (const listener of [...(windowListeners.get(type) ?? [])]) {
      listener()
    }
  }
  return {
    tracker,
    createTracker,
    sent,
    queue,
    advance,
    fireVisibility,
    fireWindow,
    setOnline(value: boolean) {
      online = value
    },
    setFocus(value: boolean) {
      focus = value
    },
    get now() {
      return nowMs
    },
    set now(value: number) {
      nowMs = value
    },
  }
}

function pageLocation(page: number) {
  return {
    locatorType: "pdf-page" as const,
    locatorPayload: {
      locatorVersion: 1,
      page,
      pageOffset: 0,
      relativeViewport: null,
      view: null,
    },
    progressPercent: page,
  }
}

function epubLocation(spineIndex: number, percent: number) {
  return {
    locatorType: "epub-cfi" as const,
    locatorPayload: {
      locatorVersion: 1,
      spineIndex,
      resourceId: `r${spineIndex}`,
      href: `chapter${spineIndex}.xhtml`,
      cfi: `epubcfi(/6/${spineIndex * 2}!/4/2)`,
      chapterProgress: 0.5,
      textQuote: null,
    },
    progressPercent: percent,
  }
}

describe("reading session duration", () => {
  it("flushes once per 60s heartbeat and reports whole seconds", async () => {
    const harness = createHarness()
    harness.tracker.start()
    harness.advance(59_000)
    expect(harness.sent).toHaveLength(0)
    harness.advance(1_000)
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.report.durationSeconds).toBe(60)
    expect(harness.sent[0]?.report.bookId).toBe("book-1")
    expect(harness.sent[0]?.report.profile).toBe("web")
    // endedAt 必须晚于 startedAt。
    expect(
      Date.parse(harness.sent[0]!.report.endedAt),
    ).toBeGreaterThan(Date.parse(harness.sent[0]!.report.startedAt))
    harness.advance(60_000)
    expect(harness.sent).toHaveLength(2)
    expect(harness.sent[1]?.report.durationSeconds).toBe(60)
    await harness.tracker.dispose()
  })

  it("does not count time while the page is hidden", async () => {
    const harness = createHarness()
    harness.tracker.start()
    harness.advance(30_000)
    harness.fireVisibility("hidden")
    harness.advance(2_000)
    harness.fireVisibility("visible")
    harness.advance(1_000)
    harness.advance(29_000)
    // 进入隐藏时已结算 30s；恢复后继续累计 30s，隐藏的 2s 不计入。
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.report.durationSeconds).toBe(30)
    expect(harness.sent[0]?.keepalive).toBe(true)
    await harness.tracker.dispose()
    expect(harness.sent[1]?.report.durationSeconds).toBe(30)
    expect(harness.sent.reduce((sum, item) => sum + item.report.durationSeconds, 0)).toBe(60)
  })

  it("stops counting after 5 minutes without interaction", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(20_000)
    // 空闲上限从最后一次交互起算，共 300s 有效阅读。
    harness.advance(400_000)
    await harness.tracker.dispose()
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.report.durationSeconds).toBe(300)
  })

  it("resumes counting after the user interacts again", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(400_000)
    harness.tracker.markInteraction()
    harness.advance(60_000)
    await harness.tracker.dispose()
    expect(harness.sent).toHaveLength(1)
    // 先累计满 300s 空闲上限，随后交互恢复 60s，而不是整段 460s。
    expect(harness.sent[0]?.report.durationSeconds).toBe(360)
  })

  it("caps a single report at 1800s and keeps the remainder for the next one", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    // 持续交互，避免 5 分钟空闲上限先于 1800s 上限生效。
    for (let index = 0; index < 7; index += 1) {
      harness.advance(250_000)
      harness.tracker.markInteraction()
    }
    harness.advance(50_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.report.durationSeconds).toBe(
      READING_SESSION_MAX_SECONDS,
    )
    harness.tracker.markInteraction()
    harness.advance(100_000)
    await harness.tracker.dispose()
    expect(harness.sent).toHaveLength(2)
    expect(harness.sent[1]?.report.durationSeconds).toBe(100)
    for (const item of harness.sent) {
      expect(item.report.durationSeconds).toBeLessThanOrEqual(1800)
    }
  })

  it("does not count time while the document loses focus", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(5_000)
    harness.setFocus(false)
    harness.advance(30_000)
    await harness.tracker.dispose()
    // 失焦时间不计入，只保留失焦前的 5s。
    expect(harness.sent[0]?.report.durationSeconds).toBe(5)
  })

  it("resumes counting when the document regains focus", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(5_000)
    harness.setFocus(false)
    harness.advance(60_000)
    harness.setFocus(true)
    harness.advance(5_000)
    await harness.tracker.dispose()
    // 失焦前的 5s + 恢复焦点后的 5s，失焦的 60s 不计入。
    expect(harness.sent[0]?.report.durationSeconds).toBe(10)
  })

  it("flushes once when disposed and ignores duplicate flushes", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(15_000)
    await harness.tracker.dispose()
    await harness.tracker.dispose()
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.report.durationSeconds).toBe(15)
  })

  it("settles on pagehide with keepalive", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(25_000)
    harness.fireWindow("pagehide")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.keepalive).toBe(true)
    expect(harness.sent[0]?.report.durationSeconds).toBe(25)
    await harness.tracker.dispose()
    expect(harness.sent).toHaveLength(1)
  })
})

describe("reading session pagesDelta", () => {
  it("accumulates PDF page differences by absolute value", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.tracker.observeLocation(pageLocation(1))
    harness.advance(5_000)
    harness.tracker.observeLocation(pageLocation(3))
    harness.tracker.observeLocation(pageLocation(2))
    harness.tracker.observeLocation(pageLocation(9))
    harness.advance(5_000)
    await harness.tracker.dispose()
    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.report.pagesDelta).toBe(2 + 1 + 7)
  })

  it("counts comic page changes the same way", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.tracker.observeLocation({
      locatorType: "comic-page",
      locatorPayload: {
        locatorVersion: 1,
        page: 4,
        pageOffset: 0,
        direction: "ltr",
        mode: "single",
        fit: "screen",
      },
      progressPercent: 10,
    })
    harness.advance(5_000)
    harness.tracker.observeLocation({
      locatorType: "comic-page",
      locatorPayload: {
        locatorVersion: 1,
        page: 6,
        pageOffset: 0,
        direction: "ltr",
        mode: "single",
        fit: "screen",
      },
      progressPercent: 20,
    })
    harness.advance(5_000)
    await harness.tracker.dispose()
    expect(harness.sent[0]?.report.pagesDelta).toBe(2)
  })

  it("reports EPUB movement as 0 or 1 without inventing page counts", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.tracker.observeLocation(epubLocation(0, 5))
    harness.advance(5_000)
    // 同一章节内的滚动不折算为页数。
    harness.tracker.observeLocation(epubLocation(0, 60))
    harness.advance(5_000)
    await harness.tracker.dispose()
    expect(harness.sent[0]?.report.pagesDelta).toBe(0)

    const next = createHarness({ heartbeatMs: 3_600_000 })
    next.tracker.start()
    next.tracker.observeLocation(epubLocation(0, 5))
    next.advance(5_000)
    next.tracker.observeLocation(epubLocation(1, 12))
    next.advance(5_000)
    await next.tracker.dispose()
    expect(next.sent[0]?.report.pagesDelta).toBe(1)
  })
})

describe("reading session page bounds", () => {
  it("keeps one run across midnight and heartbeats, reopening starts a new run", async () => {
    const h = createHarness({ heartbeatMs: 2000 })
    h.now = Date.parse("2026-12-31T15:59:59Z")
    h.tracker.start()
    h.tracker.observeLocation(pageLocation(68))
    h.advance(1000)
    h.tracker.observeLocation(pageLocation(32))
    h.advance(1000)
    h.advance(1000)
    await h.tracker.dispose()
    const runId = h.sent[0]!.report.runId
    expect(runId).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(h.sent[0]!.report).toMatchObject({ startPage: 68, endPage: 32, pagesDelta: 36 })
    expect(h.sent[1]!.report).toMatchObject({ runId, startPage: 32, endPage: 32 })
    const next = h.createTracker("book-1")
    next.start()
    next.observeLocation(pageLocation(32))
    h.advance(1000)
    await next.dispose()
    expect(h.sent[2]!.report.runId).not.toBe(runId)
  })

  it("uses virtual page observations without inventing pages from percentages", async () => {
    const h = createHarness({ heartbeatMs: 2000 })
    h.tracker.start()
    h.tracker.observeLocation(epubLocation(1, 50))
    h.advance(2000)
    expect(h.sent[0]!.report).toMatchObject({ startPage: null, endPage: null })
    h.tracker.observePage(12)
    h.tracker.observeLocation(epubLocation(1, 64), 18)
    h.advance(1000)
    await h.tracker.dispose()
    expect(h.sent[1]!.report).toMatchObject({ startPage: 12, endPage: 18, pagesDelta: 0 })
  })
})

describe("reading session profile", () => {
  it("reports the profile supplied at report time", async () => {
    const harness = createHarness({
      profile: "mobile",
      heartbeatMs: 3_600_000,
    })
    harness.tracker.start()
    harness.advance(5_000)
    await harness.tracker.dispose()
    expect(harness.sent[0]?.report.profile).toBe("mobile")
  })

  it("uses readerProfileFromViewport boundaries", () => {
    expect(readerProfileFromViewport(390)).toBe("mobile")
    expect(readerProfileFromViewport(767)).toBe("mobile")
    expect(readerProfileFromViewport(768)).toBe("web")
    expect(readerProfileFromViewport(1440)).toBe("web")
  })
})

describe("reading session switching books", () => {
  it("settles the previous book before the next one starts", async () => {
    const harness = createHarness({ heartbeatMs: 3_600_000 })
    harness.tracker.start()
    harness.advance(20_000)
    await harness.tracker.dispose()

    const next = harness.createTracker("book-2", {
      heartbeatMs: 3_600_000,
    })
    next.start()
    harness.advance(10_000)
    await next.dispose()

    expect(harness.sent.map((item) => item.report.bookId)).toEqual([
      "book-1",
      "book-2",
    ])
    expect(harness.sent.map((item) => item.report.durationSeconds)).toEqual([
      20, 10,
    ])
  })
})

describe("reading session transport", () => {
  const report: ReadingSessionReport = {
    bookId: "book-1",
    profile: "web",
    startedAt: "2026-11-17T02:00:00.000Z",
    endedAt: "2026-11-17T02:01:00.000Z",
    durationSeconds: 60,
    pagesDelta: 2,
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("posts the exact server contract without local session ids", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init })
        return new Response(JSON.stringify({ data: { sessionId: "s" } }), {
          status: 201,
        })
      }),
    )
    const transport = createReadingSessionTransport({
      getCsrfToken: () => "csrf-token",
    })
    await transport.send(report)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("/api/v1/reading/sessions")
    expect(calls[0]?.init.method).toBe("POST")
    expect(
      (calls[0]?.init.headers as Record<string, string>)["X-CSRF-Token"],
    ).toBe("csrf-token")
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      bookId: "book-1",
      profile: "web",
      startedAt: "2026-11-17T02:00:00.000Z",
      endedAt: "2026-11-17T02:01:00.000Z",
      durationSeconds: 60,
      pagesDelta: 2,
    })
  })

  it("uses keepalive on unload without extra auth requests", async () => {
    const calls: RequestInit[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        calls.push(init)
        return new Response(null, { status: 201 })
      }),
    )
    const transport = createReadingSessionTransport()
    await transport.send(report, { keepalive: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.keepalive).toBe(true)
  })

  it("refreshes CSRF once and retries a rejected request", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = []
    let postCount = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({
          url,
          headers: (init.headers ?? {}) as Record<string, string>,
        })
        if (url === "/api/v1/auth/status") {
          return new Response(
            JSON.stringify({
              data: {
                initialized: true,
                authenticated: true,
                csrfToken: "fresh-token",
                csrfExpiresAt: null,
                devNoAuth: true,
              },
            }),
            { status: 200 },
          )
        }
        postCount += 1
        if (postCount === 1) {
          return new Response(
            JSON.stringify({
              error: {
                code: "csrf_invalid",
                message: "CSRF 失效",
                details: { reason: "csrf_invalid" },
              },
            }),
            { status: 403 },
          )
        }
        return new Response(JSON.stringify({ data: { sessionId: "s" } }), {
          status: 201,
        })
      }),
    )
    const transport = createReadingSessionTransport({
      getCsrfToken: () => "stale-token",
    })
    await transport.send(report)
    expect(postCount).toBe(2)
    const posts = calls.filter((call) => call.url.includes("/reading/sessions"))
    expect(posts).toHaveLength(2)
    expect(posts[0]?.headers["X-CSRF-Token"]).toBe("stale-token")
    expect(posts[1]?.headers["X-CSRF-Token"]).toBe("fresh-token")
    // 刷新后的令牌被缓存，下一次心跳不会再撞 403。
    await transport.send(report)
    const after = calls.filter((call) => call.url.includes("/reading/sessions"))
    expect(after.at(-1)?.headers["X-CSRF-Token"]).toBe("fresh-token")
  })

  it("throws on non-2xx so the tracker can drop the report", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    )
    const transport = createReadingSessionTransport()
    await expect(transport.send(report)).rejects.toThrow(/HTTP 500/)
  })
})

describe("reading session failure handling", () => {
  it("queues while offline and backfills exactly once", async () => {
    const storage = memoryStorage()
    const queue = createLocalReadingSessionQueue(storage)
    const offline = createHarness({ queue, online: false, heartbeatMs: 3_600_000 })
    offline.tracker.start()
    offline.tracker.observeLocation(pageLocation(4))
    offline.advance(30_000)
    offline.tracker.observeLocation(pageLocation(2))
    await offline.tracker.dispose()
    expect(offline.sent).toHaveLength(0)
    expect(storage.getItem(READING_SESSION_QUEUE_KEY)).toContain("book-1")

    const runId = queue.pending()[0]?.runId
    expect(runId).toBeTruthy()
    const online = createHarness({ queue, online: true, heartbeatMs: 3_600_000 })
    online.tracker.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(online.sent).toHaveLength(1)
    expect(online.sent[0]?.report).toMatchObject({ runId, startPage: 4, endPage: 2, durationSeconds: 30 })
    expect(storage.getItem(READING_SESSION_QUEUE_KEY)).toBeNull()

    // 再次启动不会重复补报。
    const again = createHarness({ queue, online: true })
    again.tracker.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await again.tracker.dispose()
    expect(again.sent).toHaveLength(0)
  })

  it("retains idempotent fragments across network failures", async () => {
    const storage = memoryStorage()
    const queue = createLocalReadingSessionQueue(storage)
    const harness = createHarness({
      queue,
      heartbeatMs: 3_600_000,
      send: async () => {
        throw new Error("network down")
      },
    })
    harness.tracker.start()
    harness.advance(30_000)
    await expect(harness.tracker.dispose()).resolves.toBeUndefined()
    expect(harness.sent).toHaveLength(0)
    const [record] = queue.pending()
    expect(record?.runId).toBeTruthy()
    const retry = createHarness({ queue })
    retry.tracker.start()
    await Promise.resolve()
    expect(retry.sent[0]?.report).toMatchObject({ runId: record!.runId, startedAt: record!.startedAt, endedAt: record!.endedAt })
    expect(queue.pending()).toEqual([])
    await retry.tracker.dispose()
  })

  it("keeps newest fragments at the bound and does not block reading when storage fails", async () => {
    const storage = memoryStorage()
    const row = { bookId: "book-1", profile: "mobile" as const, queuedAt: new Date().toISOString(),
      startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:01Z",
      runId: "run", durationSeconds: 1, pagesDelta: 0 }
    storage.setItem(READING_SESSION_QUEUE_KEY, JSON.stringify(Array.from({ length: READING_SESSION_QUEUE_LIMIT },
      (_, i) => ({ ...row, clientSessionId: String(i) }))))
    const queue = createLocalReadingSessionQueue(storage)
    expect(queue.add({ ...row, clientSessionId: "latest" })).toBe(true)
    const records = queue.pending()
    expect(records).toHaveLength(READING_SESSION_QUEUE_LIMIT)
    expect(records[0]?.clientSessionId).toBe("1")
    expect(records.at(-1)?.clientSessionId).toBe("latest")
    storage.setItem = () => { throw new Error("quota") }
    const offline = createHarness({ queue, online: false })
    offline.tracker.start()
    offline.advance(5000)
    await expect(offline.tracker.dispose()).resolves.toBeUndefined()
    expect(queue.pending().at(-1)?.clientSessionId).toBe("latest")
  })

  it("plays ordered batches, backs off at a temporary failure and resumes without duplicates", async () => {
    vi.useFakeTimers()
    const queue = createLocalReadingSessionQueue(memoryStorage())
    const offline = createHarness({ queue, online: false, heartbeatMs: 1000 })
    offline.tracker.start()
    offline.advance(15000)
    await offline.tracker.dispose()
    const expected = queue.pending().map(r => r.startedAt)
    const sent: string[] = []
    const confirmed: string[] = []
    const replay = startSessionReplay(queue, {
      async send(report) {
        sent.push(report.startedAt)
        if (sent.length === 3) throw new Error("temporary")
      },
    }, () => true, records => confirmed.push(...records.map(r => r.startedAt)))
    try {
      await vi.advanceTimersByTimeAsync(1999)
      expect(confirmed).toEqual(expected.slice(0, 2))
      expect(queue.pending()).toHaveLength(13)
      await vi.advanceTimersByTimeAsync(1)
      expect(sent[2]).toBe(sent[3])
      expect(confirmed).toEqual(expected.slice(0, 12))
      await vi.advanceTimersByTimeAsync(1000)
      expect(confirmed).toEqual(expected)
      expect(queue.pending()).toHaveLength(0)
    } finally {
      replay.stop()
      vi.useRealTimers()
    }
  })

  it("ignores corrupted queue entries", () => {
    const storage = memoryStorage()
    storage.setItem(
      READING_SESSION_QUEUE_KEY,
      JSON.stringify([
        { bookId: "book-1", durationSeconds: 9999 },
        "not-a-record",
      ]),
    )
    const queue = createLocalReadingSessionQueue(storage)
    expect(queue.pending()).toEqual([])
  })
})
