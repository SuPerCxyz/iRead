import { afterEach, describe, expect, it, vi } from "vitest"

import type { BookSummary } from "../src/features/library/types"
import { mergeRecentReading, type RecentReadingBook } from "../src/features/reading/recent-reading"
import { acknowledgeReadingCloses, knownReadingCloses, pendingReadingCloses, queueReadingClose } from "../src/features/reading/reading-closes"

const timestamp = (seconds: number) => new Date(Date.UTC(2026, 10, 19, 12, 0, seconds)).toISOString()

function book(id: string, progress: BookSummary["progress"] = null): BookSummary {
  return {
    bookId: id.repeat(32), title: `真实书籍 ${id}`, subtitle: null, authors: [],
    format: "epub", byteSize: 1, status: "ready", favorite: false, cover: null, progress,
    readingCapabilities: { canRead: true, unavailableReason: "", features: [] },
    createdAt: timestamp(0), updatedAt: timestamp(0),
  }
}

describe("home recent reading", () => {
  it("merges a real local close immediately and does not revert to an earlier response", () => {
    const first = book("a", { progressPercent: 42, updatedAt: timestamp(7) })
    const second = book("b")
    const third = book("c")
    const server: RecentReadingBook[] = [
      { book: third, lastClosedAt: timestamp(8), latestActivityAt: timestamp(8) },
      { book: first, lastClosedAt: null, latestActivityAt: timestamp(7) },
    ]
    const closes = [
      { bookId: first.bookId, closedAt: timestamp(10) },
      { bookId: second.bookId, closedAt: timestamp(9) },
      { bookId: "d".repeat(32), closedAt: timestamp(20) },
      { bookId: third.bookId, closedAt: timestamp(5) },
    ]
    const actual = mergeRecentReading(server, closes, (id) => id === second.bookId ? second : undefined)
    expect(actual.map(({ book }) => book.bookId)).toEqual([first.bookId, second.bookId, third.bookId])
    expect(actual.map(({ lastClosedAt }) => lastClosedAt)).toEqual([timestamp(10), timestamp(9), timestamp(8)])
    expect(actual[0].book.progress?.progressPercent).toBe(42)
    expect(actual[1].book.progress).toBeNull()
    expect(mergeRecentReading([], closes, () => undefined)).toEqual([])
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("acknowledges only the stored events sent and retains the newest local observation", () => {
  const records = new Map<string, string>()
  const localStorage = {
    get length() { return records.size },
    key(index: number) { return [...records.keys()][index] ?? null },
    setItem(key: string, value: string) { records.set(key, value) },
    removeItem(key: string) { records.delete(key) },
  }
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }))
  vi.useFakeTimers()
  const id = "f".repeat(32)
  vi.setSystemTime(new Date(timestamp(11)))
  queueReadingClose(id, false)
  const firstBatch = pendingReadingCloses()
  vi.setSystemTime(new Date(timestamp(12)))
  queueReadingClose(id, false)
  acknowledgeReadingCloses(firstBatch)
  expect(pendingReadingCloses()).toEqual([{ bookId: id, closedAt: timestamp(12) }])
  acknowledgeReadingCloses(pendingReadingCloses())
  expect(pendingReadingCloses()).toEqual([])
  expect(knownReadingCloses()).toContainEqual({ bookId: id, closedAt: timestamp(12) })
})
