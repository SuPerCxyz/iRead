import { afterEach, describe, expect, it, vi } from "vitest"

import { pdfRangeKey } from "../src/features/reader/cache/resource-key"
import { closeAfterPdfChunkWrites, pdfChunkWriteBehind } from "../src/features/reader/cache/pdf-write-behind"
import {
  PdfChunkWriteBehind,
  PDF_WRITE_BEHIND_LIMIT,
  PdfLoadError,
  HttpPdfRangeTransport,
  PDF_RANGE_CHUNK_SIZE,
  fetchInitialRange,
  loadPdfChunk,
} from "../src/features/reader/pdf/range"
import { PdfOpenWatchdog } from "../src/features/reader/pdf/open-watchdog"
import type { ReaderCacheRuntime } from "../src/features/reader/session/reader-cache-runtime"

const BOOK_ID = "book-pdf-open"
const FILE_VERSION = "f".repeat(64)

function rangeKey(start: number, end: number) {
  return pdfRangeKey(BOOK_ID, FILE_VERSION, start, end)
}

function chunkInput(start = 0, end = 63) {
  return {
    key: rangeKey(start, end),
    range: { start, end },
    bytes: new Uint8Array(end - start + 1),
    status: 206,
    totalBytes: 1024,
    contentType: "application/pdf",
    etag: '"v1"',
    generation: 1,
  }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("PDF 持久化 write-behind", () => {
  it("离开阅读器时排空已收到的分块，拒绝迟到入队，再关闭缓存", async () => {
    const generation = deferred<number>()
    const write = vi.fn(async () => ({ stored: true }))
    const close = vi.fn()
    const persistent = { writePdfChunk: write, close } as unknown as ReaderCacheRuntime["persistent"]
    const queue = pdfChunkWriteBehind(persistent)
    expect(queue.enqueue({ ...chunkInput(), generation: generation.promise })).toBe(true)

    closeAfterPdfChunkWrites(persistent)
    expect(close).not.toHaveBeenCalled()
    expect(queue.enqueue(chunkInput(64, 127))).toBe(false)
    generation.resolve(1)
    await queue.idle()
    expect(write).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it("缓慢写入的关闭收尾有时间上限", async () => {
    vi.useFakeTimers()
    const pending = deferred<{ stored: boolean }>()
    const close = vi.fn()
    const persistent = { writePdfChunk: () => pending.promise, close } as unknown as ReaderCacheRuntime["persistent"]
    const queue = pdfChunkWriteBehind(persistent)
    queue.enqueue(chunkInput())
    closeAfterPdfChunkWrites(persistent)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(close).toHaveBeenCalledTimes(1)
    pending.resolve({ stored: true })
    await queue.idle()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it("入队后立即返回，不等待慢 IndexedDB 写入", async () => {
    const pending = deferred<{ stored: boolean }>()
    const persistent = {
      writePdfChunk: vi.fn(() => pending.promise),
    } as unknown as ReaderCacheRuntime["persistent"]
    const queue = new PdfChunkWriteBehind(persistent, 4)

    expect(queue.enqueue(chunkInput())).toBe(true)
    expect(queue.stats()).toEqual({
      pending: 1,
      stored: 0,
      failed: 0,
      dropped: 0,
    })

    pending.resolve({ stored: true })
    await queue.idle()
    expect(queue.stats()).toMatchObject({ pending: 0, stored: 1 })
  })

  it("队列有界：超过上限的写入被丢弃且不抛出", () => {
    const pending = deferred<{ stored: boolean }>()
    const persistent = {
      writePdfChunk: vi.fn(() => pending.promise),
    } as unknown as ReaderCacheRuntime["persistent"]
    const queue = new PdfChunkWriteBehind(persistent, PDF_WRITE_BEHIND_LIMIT)

    for (let index = 0; index < PDF_WRITE_BEHIND_LIMIT; index += 1) {
      expect(queue.enqueue(chunkInput(index * 64, index * 64 + 63))).toBe(true)
    }
    expect(queue.enqueue(chunkInput(4096, 4159))).toBe(false)
    expect(queue.stats()).toMatchObject({
      pending: PDF_WRITE_BEHIND_LIMIT,
      dropped: 1,
    })
    pending.resolve({ stored: true })
  })

  it("写入失败或 generation 过期只记录，不影响读取", async () => {
    const persistent = {
      writePdfChunk: vi
        .fn()
        .mockRejectedValueOnce(new Error("QuotaExceededError"))
        .mockResolvedValueOnce({ stored: false, reason: "stale-generation" }),
    } as unknown as ReaderCacheRuntime["persistent"]
    const queue = new PdfChunkWriteBehind(persistent, 2)

    queue.enqueue(chunkInput())
    queue.enqueue(chunkInput(64, 127))
    await queue.idle()

    expect(queue.stats()).toMatchObject({
      pending: 0,
      stored: 0,
      failed: 1,
      dropped: 0,
    })
  })

  it("写入使用请求开始时取得的 generation", async () => {
    const generation = deferred<number>()
    const write = vi.fn(async () => ({ stored: true }))
    const persistent = {
      writePdfChunk: write,
    } as unknown as ReaderCacheRuntime["persistent"]
    const queue = new PdfChunkWriteBehind(persistent, 2)

    queue.enqueue({ ...chunkInput(), generation: generation.promise })
    await Promise.resolve()
    expect(write).not.toHaveBeenCalled()

    generation.resolve(9)
    await queue.idle()
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ generation: 9 }),
    )
  })
})

describe("PDF 首块读取不被持久化阻塞", () => {
  it("loadPdfChunk 在写缓存 Promise 未完成时仍返回字节", async () => {
    const write = vi.fn(() => new Promise<never>(() => undefined))
    const persistent = {
      currentGeneration: vi.fn(async () => 1),
      readPdfChunk: vi.fn(async () => null),
      writePdfChunk: write,
    } as unknown as ReaderCacheRuntime["persistent"]
    const memory = {
      get: vi.fn(() => null),
      set: vi.fn(),
    }
    const scheduler = {
      recordCacheHit: vi.fn(),
      request: vi.fn(
        async (
          _key: unknown,
          loader: (signal: AbortSignal) => Promise<unknown>,
        ) => loader(new AbortController().signal),
      ),
    }
    const cache = {
      bookId: BOOK_ID,
      fileVersion: FILE_VERSION,
      persistent,
      memory,
      scheduler,
    } as unknown as ReaderCacheRuntime
    const fetchImpl = vi.fn(
      async () =>
        new Response(new Uint8Array(64), {
          status: 206,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Range": "bytes 0-63/1024",
            ETag: '"v1"',
          },
        }),
    )

    const payload = await loadPdfChunk(
      cache,
      new URL("http://127.0.0.1:8081/content"),
      { start: 0, end: 63 },
      {
        signal: new AbortController().signal,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    )

    expect(payload.bytes.byteLength).toBe(64)
    expect(payload.totalBytes).toBe(1024)
    expect(memory.set).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("generation 读取未完成时也不阻塞首块字节", async () => {
    const write = vi.fn(async () => ({ stored: false, reason: "stale-generation" }))
    const persistent = {
      currentGeneration: vi.fn(
        () => new Promise<number>(() => undefined),
      ),
      readPdfChunk: vi.fn(async () => null),
      writePdfChunk: write,
    } as unknown as ReaderCacheRuntime["persistent"]
    const scheduler = {
      recordCacheHit: vi.fn(),
      request: vi.fn(
        async (
          _key: unknown,
          loader: (signal: AbortSignal) => Promise<unknown>,
        ) => loader(new AbortController().signal),
      ),
    }
    const cache = {
      bookId: BOOK_ID,
      fileVersion: FILE_VERSION,
      persistent,
      memory: { get: vi.fn(() => null), set: vi.fn() },
      scheduler,
    } as unknown as ReaderCacheRuntime
    const fetchImpl = vi.fn(
      async () =>
        new Response(new Uint8Array(64), {
          status: 206,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Range": "bytes 0-63/1024",
          },
        }),
    )

    const payload = await loadPdfChunk(
      cache,
      new URL("http://127.0.0.1:8081/content"),
      { start: 0, end: 63 },
      {
        signal: new AbortController().signal,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    )

    expect(payload.bytes.byteLength).toBe(64)
    // generation 永远不返回：字节已经可用，写入仍未开始。
    expect(write).not.toHaveBeenCalled()
  })
})

describe("已缓存 PDF 首块的授权与版本校验", () => {
  const etag = `"${FILE_VERSION}"`
  const length = 64

  function setup(cached = true) {
    const bytes = new Uint8Array(length).fill(7)
    const persistent = {
      readPdfChunk: vi.fn(async () => cached ? {
        bytes, totalBytes: length, contentType: "application/pdf", etag,
      } : null),
      writePdfChunk: vi.fn(async () => ({ stored: true })),
      currentGeneration: vi.fn(async () => 0),
    }
    const recordCacheHit = vi.fn()
    const cache = {
      bookId: BOOK_ID,
      fileVersion: FILE_VERSION,
      persistent,
      memory: { get: () => null, set: vi.fn() },
      scheduler: {
        recordCacheHit,
        request: (_: unknown, load: (signal: AbortSignal) => Promise<unknown>) =>
          load(new AbortController().signal),
      },
    } as unknown as ReaderCacheRuntime
    const fetchImpl = vi.fn<typeof fetch>()
    const open = () => fetchInitialRange("/content", length, {
      signal: new AbortController().signal, fetchImpl, cache,
    })
    return { bytes, cache, fetchImpl, open, persistent, recordCacheHit }
  }

  function rangeResponse(fill = 17) {
    return new Response(new Uint8Array(length).fill(fill), {
      status: 206,
      headers: { "Content-Type": "application/pdf", "Content-Range": "bytes 0-63/64", ETag: etag },
    })
  }

  it("合并相邻未缓存块，跳过中间命中，仍逐块写回", async () => {
    const { cache, fetchImpl, persistent } = setup(false)
    const size = PDF_RANGE_CHUNK_SIZE
    const total = 4 * size
    persistent.readPdfChunk.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({
      bytes: new Uint8Array(size).fill(2), totalBytes: total, contentType: "application/pdf", etag,
    })
    fetchImpl.mockImplementation(async (_, init) => {
      const range = new Headers(init?.headers).get("Range")!
      const [start, end] = range.slice(6).split("-").map(Number)
      return new Response(Uint8Array.from({ length: end + 1 - start }, (_, i) => Math.floor((start + i) / size)), {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Type": "application/pdf" },
      })
    })
    const onRequest = vi.fn()
    const transport = new HttpPdfRangeTransport(new URL("https://example.test/content"), {
      length: total, initialData: new Uint8Array(), signal: new AbortController().signal,
      fetchImpl, cache, onRequest, onError: vi.fn(),
    })
    const onData = vi.spyOn(transport, "onDataRange").mockImplementation(() => {})
    transport.requestDataRange(0, total)
    await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1))
    expect(onRequest.mock.calls.map(([request]) => request.bytes)).toEqual([size * 2, size])
    expect(cache.memory.set).toHaveBeenCalledTimes(4) // 命中持久缓存的块也进入内存
    const received = onData.mock.calls[0][1]!
    expect([0, 1, 2, 3].map(i => received[i * size])).toEqual([0, 1, 2, 3])
  })

  it("在线重开校验强 ETag 和长度后无需传回 PDF 正文", async () => {
    const fixture = setup()
    fixture.fetchImpl.mockResolvedValue(new Response(null, {
      headers: { "Content-Type": "application/pdf", "Content-Length": String(length), ETag: etag },
    }))
    expect((await fixture.open()).data).toEqual(fixture.bytes)
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(1)
    expect(fixture.fetchImpl.mock.calls[0][1]).toMatchObject({
      method: "HEAD", credentials: "include", cache: "no-store",
    })
    expect(fixture.recordCacheHit).toHaveBeenCalledWith(rangeKey(0, 63), "L3")
  })

  it.each([
    [401, "unauthenticated"], [403, "forbidden"], [404, "not_found"], [409, "file_version_conflict"],
  ])("HEAD %i 原样走错误流程", async (status, code) => {
    const fixture = setup()
    fixture.fetchImpl.mockResolvedValue(new Response(null, { status }))
    await expect(fixture.open()).rejects.toMatchObject({ code, status })
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(1)
    expect(fixture.recordCacheHit).not.toHaveBeenCalled()
  })

  it.each([undefined, `W/${etag}`, '"other-version"'])("HEAD 的 ETag %s 无法校验时改读真实 206", async (headETag) => {
    const fixture = setup()
    const headers = new Headers({ "Content-Length": String(length) })
    if (headETag !== undefined) headers.set("ETag", headETag)
    fixture.fetchImpl
      .mockResolvedValueOnce(new Response(null, { headers }))
      .mockResolvedValueOnce(rangeResponse())
    expect((await fixture.open()).data[0]).toBe(17)
    expect(fixture.fetchImpl.mock.calls.map(([, options]) => options?.method)).toEqual(["HEAD", "GET"])
    expect(fixture.recordCacheHit).not.toHaveBeenCalled()
  })

  it("服务器无法连接时可读取同版本旧块", async () => {
    const fixture = setup()
    fixture.fetchImpl.mockRejectedValue(new TypeError("network unavailable"))
    expect((await fixture.open()).data).toEqual(fixture.bytes)
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("冷开直接 Range，持久化配额不足也不阻塞读取", async () => {
    const fixture = setup(false)
    fixture.persistent.writePdfChunk.mockRejectedValue(new DOMException("quota", "QuotaExceededError"))
    fixture.fetchImpl.mockImplementation(async () => rangeResponse())
    expect((await fixture.open()).data[0]).toBe(17)
    await pdfChunkWriteBehind(fixture.cache.persistent).idle()
    expect((await fixture.open()).data[0]).toBe(17)
    expect(fixture.fetchImpl.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET"])
  })
})

describe("PDF 打开看门狗", () => {
  it("绝对上限到期后拒绝并触发取消", async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    const watchdog = new PdfOpenWatchdog({
      timeoutMs: 5_000,
      stallMs: 15_000,
      onTimeout,
    })
    const promise = watchdog.wait(new Promise<never>(() => undefined))
    const rejection = expect(promise).rejects.toMatchObject({
      code: "timeout",
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await rejection
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it("有进度就重置停滞计时，长时间无进展才超时", async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    const watchdog = new PdfOpenWatchdog({
      timeoutMs: 120_000,
      stallMs: 15_000,
      onTimeout,
    })
    const promise = watchdog.wait(new Promise<never>(() => undefined))
    let settled = false
    void promise.catch(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(14_000)
    expect(settled).toBe(false)
    watchdog.progress(64 * 1024)
    await vi.advanceTimersByTimeAsync(14_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)

    expect(settled).toBe(true)
    await expect(promise).rejects.toBeInstanceOf(PdfLoadError)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it("打开完成后不再触发超时回调", async () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    const watchdog = new PdfOpenWatchdog({
      timeoutMs: 5_000,
      stallMs: 5_000,
      onTimeout,
    })

    await expect(watchdog.wait(Promise.resolve("ok"))).resolves.toBe("ok")
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })
})

describe("PDF 已打开后的字节范围恢复", () => {
  it("PDF.js 的首块传输不转移缓存持有的字节", () => {
    const initial = new Uint8Array([4, 5, 6])
    const transport = new HttpPdfRangeTransport(new URL("https://example.test/content"), {
      length: 3, initialData: initial, signal: new AbortController().signal,
      onRequest: vi.fn(), onError: vi.fn(),
    })
    expect(transport.initialData).toEqual(initial)
    expect(transport.initialData?.buffer).not.toBe(initial.buffer)
  })

  function rangeTransport(fetchImpl: typeof fetch) {
    const onError = vi.fn()
    const transport = new HttpPdfRangeTransport(new URL("https://example.test/content"), {
      length: 1024, initialData: new Uint8Array(64), signal: new AbortController().signal,
      fetchImpl, onRequest: vi.fn(), onError,
    })
    const onData = vi.spyOn(transport, "onDataRange").mockImplementation(() => {})
    return { transport, onData, onError }
  }

  it("同一范围遇一次 503 后返回完整数据，相同的在途请求合并", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(64), {
        status: 206, headers: { "Content-Range": "bytes 64-127/1024", "Content-Type": "application/pdf" },
      }))
    const { transport, onData, onError } = rangeTransport(fetchImpl)
    transport.requestDataRange(64, 128)
    transport.requestDataRange(64, 128)
    await vi.waitFor(() => expect(onData).toHaveBeenCalledWith(64, new Uint8Array(64)))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })

  it.each([[503, 2], [403, 1]])("HTTP %i 耗尽后显式上报且不交付空块", async (status, attempts) => {
    const fetchImpl = vi.fn(async () => new Response(null, { status }))
    const { transport, onData, onError } = rangeTransport(fetchImpl)
    transport.requestDataRange(64, 128)
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    expect(fetchImpl).toHaveBeenCalledTimes(attempts)
    expect(onData).not.toHaveBeenCalled()
  })
})
