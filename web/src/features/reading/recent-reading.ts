import { ApiError, apiGet, isRecord } from "@/lib/api"
import { parseBookSummary, type BookSummary } from "@/features/library/types"

import type { ReadingClose } from "./reading-closes"

export const RECENT_READING_LIMIT = 3

export interface RecentReadingBook {
  book: BookSummary
  lastClosedAt: string | null
  latestActivityAt: string
}

function isReadingTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
}

export async function fetchRecentReading(signal?: AbortSignal): Promise<RecentReadingBook[]> {
  const results = await apiGet<unknown>("/api/v1/reading/recent", signal)
  if (!Array.isArray(results)) throw new ApiError(0, "protocol_error", "最近阅读数据无效。", "", {})
  return results.map((item: unknown) => {
    if (!isRecord(item) || !isReadingTime(item.latestActivityAt) ||
      (item.lastClosedAt !== null && !isReadingTime(item.lastClosedAt))) {
      throw new ApiError(0, "protocol_error", "最近阅读时间无效。", "", {})
    }
    return {
      book: parseBookSummary(item.book),
      lastClosedAt: item.lastClosedAt,
      latestActivityAt: item.latestActivityAt,
    }
  })
}

// 本机可能先于服务端读取看到真实关闭，保留可确认的较新事件，不合成书目或进度。
export function mergeRecentReading(
  server: RecentReadingBook[],
  closes: ReadingClose[],
  cachedBook: (bookId: string) => BookSummary | undefined,
): RecentReadingBook[] {
  const books = new Map(server.map((item) => [item.book.bookId, item]))
  for (const { bookId, closedAt } of closes) {
    const current = books.get(bookId)
    const book = current?.book ?? cachedBook(bookId)
    if (book?.trashed || !book?.readingCapabilities.canRead) continue
    const previousClose = current?.lastClosedAt ?? null
    if (previousClose !== null && Date.parse(previousClose) >= Date.parse(closedAt)) continue
    const activity = current?.latestActivityAt ?? book.progress?.updatedAt
    books.set(bookId, {
      book,
      lastClosedAt: closedAt,
      latestActivityAt: activity !== undefined && Date.parse(activity) >= Date.parse(closedAt) ? activity : closedAt,
    })
  }
  return [...books.values()].sort((a, b) => Date.parse(b.latestActivityAt) - Date.parse(a.latestActivityAt))
    .slice(0, RECENT_READING_LIMIT)
}
