import { useQuery } from "@tanstack/react-query"

import { coverageKey, getReadingCoverage, type ReadingCoverage } from "@/features/reader/reading-tools"
import { formatReadingDuration } from "@/features/reading/types"

import { fetchBookReadingLog } from "./api"
import { reflowableFormat } from "./formats"
import { libraryQueryKeys } from "./query-keys"
import type { BookReadingLog, BookSummary } from "./types"

const MIN_SAMPLE_SECONDS = 60
const MIN_SAMPLE_PAGES = 2
const MIN_SECONDS_PER_PAGE = 10

export function estimateRemainingSeconds(
  percent: number,
  reflowable: boolean,
  coverage: Pick<ReadingCoverage, "total" | "ranges">,
  sessions: Pick<BookReadingLog["items"][number], "startPage" | "endPage" | "durationSeconds">[],
) {
  const { total, ranges } = coverage
  if (!(percent > 0 && percent < 100) || !Number.isSafeInteger(total) || total < 2) return null

  let seconds = 0
  let pages = 0
  // EPUB 的 pagesDelta 仅表示换章。起止页与阅读覆盖才共用同一套虚拟页码。
  for (const { startPage, endPage, durationSeconds } of sessions) {
    if (startPage === null || endPage === null || startPage < 1 || endPage > total) continue
    const distance = endPage - startPage
    if (distance <= 0 || durationSeconds < distance * MIN_SECONDS_PER_PAGE) continue
    // 覆盖区间已由服务端合并。末页可能刚到达，之前经过的每一页都应有停留。
    if (!ranges.some(([from, to]) => from <= startPage && to >= endPage - 1)) continue
    pages += distance
    seconds += durationSeconds
  }
  if (pages < MIN_SAMPLE_PAGES || seconds < MIN_SAMPLE_SECONDS) return null

  // 固定页进度从第一页 0% 到末页 100%；重排进度是全书内容的连续比例。
  const remaining = (reflowable ? total : total - 1) * (100 - percent) / 100
  return Math.ceil(seconds / pages * remaining)
}

export function useRemainingTime(book: BookSummary, primary = true) {
  const { bookId } = book
  const percent = book.progress?.progressPercent ?? 0
  const enabled = primary && book.status === "ready" && !book.finished && percent > 0 && percent < 100
  const coverage = useQuery({
    queryKey: coverageKey(bookId),
    queryFn: ({ signal }) => getReadingCoverage(bookId, signal),
    enabled,
    retry: false,
  })
  // 只取最近一页，不随阅读日志面板已加载的历史页数增加请求。
  const log = useQuery({
    queryKey: [...libraryQueryKeys.readingLog(bookId), "estimate"],
    queryFn: ({ signal }) => fetchBookReadingLog(bookId, null, { from: "", to: "", sort: "newest" }, signal),
    enabled: enabled && coverage.isSuccess && coverage.data.total > MIN_SAMPLE_PAGES,
    retry: false,
  })
  if (!enabled || !coverage.isSuccess || !log.isSuccess) return null
  const remaining = estimateRemainingSeconds(percent, reflowableFormat(book.format), coverage.data, log.data.items)
  return remaining === null ? null : formatReadingDuration(remaining)
}
