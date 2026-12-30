import { useInfiniteQuery } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { readingDateInTimeZone } from "@/features/reading/types"

import { fetchBookReadingLog } from "../api"
import { useLoginOnAuthError } from "../hooks"
import { libraryQueryKeys } from "../query-keys"
import type { BookDetail, ReadingLogFilter } from "../types"
import { QueryError } from "./query-error"
import { ReadingLogRange } from "./reading-log-range"

const defaults: ReadingLogFilter = { from: "", to: "", sort: "newest" }
const localClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})
const day = (iso: string) => readingDateInTimeZone(new Date(iso))
const clock = (iso: string) => localClock.format(new Date(iso))

export function BookReadingLogPanel({ book }: { book: BookDetail }) {
  const [filter, setFilter] = useState(defaults)
  const query = useInfiniteQuery({
    queryKey: [...libraryQueryKeys.readingLog(book.bookId), filter],
    queryFn: ({ pageParam, signal }) => fetchBookReadingLog(book.bookId, pageParam, filter, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    retry: false,
  })
  useLoginOnAuthError(query.error)
  const sessions = query.data?.pages.flatMap(page => page.items) ?? []
  const retry = () => query.isFetchNextPageError ? void query.fetchNextPage() : void query.refetch()
  return (
    <section className="iread-book__section iread-log" aria-label="阅读日志">
      <div className="iread-log__filters">
        <ReadingLogRange value={filter} onApply={range => setFilter({ ...filter, ...range })} />
        <select aria-label="排序" value={filter.sort}
          onChange={event => setFilter({ ...filter, sort: event.target.value as ReadingLogFilter["sort"] })}>
          <option value="newest">最近优先</option>
          <option value="oldest">最早优先</option>
          <option value="duration">时长优先</option>
        </select>
      </div>
      {query.isPending && <p role="status">正在读取阅读日志…</p>}
      {query.isSuccess && !sessions.length && <p className="iread-book__muted">
        {filter.from || filter.to ? "所选日期暂无阅读记录" : "暂无阅读记录"}
      </p>}
      {sessions.length > 0 && <ol className="iread-book__reading-log">
        {sessions.map((session, index) => {
          const end = day(session.endedAt)
          const start = day(session.startedAt)
          const previous = sessions[index - 1]
          return <li key={session.sessionId}>
            {(!previous || day(previous.endedAt) !== end) && <h3>{end}</h3>}
            <span>
              <time dateTime={session.startedAt}>{start !== end ? start + " " : ""}{clock(session.startedAt)}</time>
              {" – "}<time dateTime={session.endedAt}>{clock(session.endedAt)}</time>
            </span>
            <strong>{session.startPage === null && session.endPage === null
              ? "—" : `第 ${session.startPage ?? "—"} → ${session.endPage ?? "—"} 页`}</strong>
          </li>
        })}
      </ol>}
      {query.isError && <QueryError title="无法读取阅读日志" error={query.error} onRetry={retry} />}
      {query.hasNextPage && !query.isFetchNextPageError && <Button variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? "正在加载…" : "加载更多阅读日志"}
      </Button>}
    </section>
  )
}
