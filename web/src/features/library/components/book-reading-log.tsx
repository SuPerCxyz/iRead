import { useInfiniteQuery } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Input } from "@/components/ui/input"
import { formatReadingDuration, readingDateInTimeZone } from "@/features/reading/types"

import { fetchBookReadingLog } from "../api"
import { useLoginOnAuthError } from "../hooks"
import { libraryQueryKeys } from "../query-keys"
import { formatProgressPercent, type BookDetail, type BookReadingLog, type ReadingLogFilter } from "../types"
import { QueryError } from "./query-error"

const defaults: ReadingLogFilter = { from: "", to: "", sort: "newest" }
const localClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})
const day = (iso: string) => readingDateInTimeZone(new Date(iso))
const clock = (iso: string) => localClock.format(new Date(iso))
const timestamp = (iso: string | null) => iso ? `${day(iso)} ${clock(iso)}` : "暂无"
function duration(seconds: number) {
  if (seconds < 60) return seconds + " 秒"
  const rest = seconds % 60
  return formatReadingDuration(seconds) + (rest ? " " + rest + " 秒" : "")
}

// 短时间段按自然日补空位，长跨度保留真实阅读日，不按跨年天数分配数组。
function chartSlots(days: NonNullable<BookReadingLog["trend"]>) {
  if (!days.length) return { activeOnly: false, slots: [] }
  const first = Date.parse(days[0].date)
  const count = (Date.parse(days[days.length - 1].date) - first) / 86_400_000 + 1
  if (!Number.isInteger(count) || count < 1 || count > 14) return { activeOnly: true, slots: days }
  const byDate = new Map(days.map(d => [d.date, d]))
  const slots = Array.from({ length: count }, (_, i) => {
    const date = new Date(first + i * 86_400_000).toISOString().slice(0, 10)
    return byDate.get(date) ?? { date, sessions: 0, totalSeconds: 0 }
  })
  return { activeOnly: false, slots }
}

function LogSummary({ data, book }: { data: BookReadingLog; book: BookDetail }) {
  const [offset, setOffset] = useState(0)
  const [inspected, setInspected] = useState<string>()
  const { summary, trend = [] } = data
  if (!summary) return null
  const end = Math.max(0, trend.length - offset)
  const visible = trend.slice(Math.max(0, end - 14), end)
  const { slots, activeOnly } = chartSlots(visible)
  const max = Math.max(1, ...visible.map(item => item.totalSeconds))
  const chosen = visible.find(item => item.date === inspected) ?? visible.at(-1)
  return <>
    <dl className="iread-log__metrics">
      <div><dt>累计时长</dt><dd>{duration(summary.totalSeconds)}</dd></div>
      <div><dt>阅读次数</dt><dd>{summary.totalSessions} 次</dd></div>
      <div><dt>阅读天数</dt><dd>{summary.activeDays} 天</dd></div>
      <div><dt>当前进度</dt><dd>{book.progress ? formatProgressPercent(book.progress.progressPercent) : "未记录"}</dd></div>
    </dl>
    {chosen && <div className="iread-log__trend">
      <div className="iread-book__section-header">
        <h3>阅读日趋势 {activeOnly && <span>仅显示有阅读记录的日期</span>}</h3>
        {trend.length > 14 && <div>
          <Button variant="ghost" size="sm" disabled={end <= 14} onClick={() => setOffset(offset + 14)}>更早</Button>
          <Button variant="ghost" size="sm" disabled={!offset} onClick={() => setOffset(offset - 14)}>更近</Button>
        </div>}
      </div>
      <p aria-live="polite">{chosen.date} · {duration(chosen.totalSeconds)} · {chosen.sessions} 次</p>
      <div className="iread-log__bars">
        {slots.map(item => {
          const height = Math.max(4, item.totalSeconds / max * 94)
          return <div key={item.date} className="iread-log__day">
            {item.sessions ? <button type="button"
              aria-label={`${item.date} 阅读 ${duration(item.totalSeconds)}，共 ${item.sessions} 次`}
              aria-pressed={item.date === chosen.date}
              onFocus={() => setInspected(item.date)} onClick={() => setInspected(item.date)}>
              <svg viewBox="0 0 24 100" aria-hidden="true">
                <rect x="2" y={100 - height} width="20" height={height} rx="4" />
              </svg>
            </button> : <span aria-label={item.date + " 无阅读记录"} />}
            <time dateTime={item.date}>{item.date.slice(5).replace("-", "/")}</time>
          </div>
        })}
      </div>
    </div>}
    <dl className="iread-log__facts">
      <div><dt>首次阅读</dt><dd>{timestamp(summary.firstAt)}</dd></div>
      <div><dt>最近阅读</dt><dd>{timestamp(summary.lastAt)}</dd></div>
      <div><dt>平均时长</dt><dd>{duration(summary.averageSeconds)}</dd></div>
      <div><dt>最长时长</dt><dd>{duration(summary.longestSeconds)}</dd></div>
      <div><dt>翻阅页数</dt><dd>{summary.totalPages} 页</dd></div>
    </dl>
  </>
}

export function BookReadingLogPanel({ book }: { book: BookDetail }) {
  const [filter, setFilter] = useState(defaults)
  const valid = !filter.from || !filter.to || filter.from <= filter.to
  const query = useInfiniteQuery({
    queryKey: [...libraryQueryKeys.readingLog(book.bookId), filter],
    queryFn: ({ pageParam, signal }) => fetchBookReadingLog(book.bookId, pageParam, filter, signal),
    enabled: valid,
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    retry: false,
  })
  useLoginOnAuthError(query.error)
  const first = query.data?.pages[0]
  const sessions = query.data?.pages.flatMap(page => page.items) ?? []
  const max = first?.summary?.longestSeconds ?? sessions.reduce((value, s) => Math.max(value, s.durationSeconds), 1)
  const retry = () => query.isFetchNextPageError ? void query.fetchNextPage() : void query.refetch()
  return (
    <section className="iread-book__section iread-log" aria-labelledby="book-details-reading-log">
      <h2 id="book-details-reading-log">阅读日志</h2>
      <div className="iread-log__filters">
        <label>起始日期<Input type="date" value={filter.from} max={filter.to || undefined}
          onChange={event => setFilter({ ...filter, from: event.target.value })} /></label>
        <label>结束日期<Input type="date" value={filter.to} min={filter.from || undefined}
          onChange={event => setFilter({ ...filter, to: event.target.value })} /></label>
        <label>排序<select value={filter.sort} onChange={event => setFilter({ ...filter, sort: event.target.value as ReadingLogFilter["sort"] })}>
          <option value="newest">最近优先</option>
          <option value="oldest">最早优先</option>
          <option value="duration">时长优先</option>
        </select></label>
        <Button size="sm" variant="ghost" disabled={!filter.from && !filter.to && filter.sort === "newest"} onClick={() => setFilter(defaults)}>重置条件</Button>
      </div>
      <p className="iread-book__muted">{filter.from || filter.to ? "所选日期" : "全部历史"} · 按北京时间的结束日期统计</p>
      {!valid ? <p role="alert">起始日期不能晚于结束日期。</p> : query.isPending && <p role="status">正在读取阅读日志…</p>}
      {query.isError && <QueryError title="无法读取阅读日志" error={query.error} onRetry={retry} />}
      {first && <LogSummary key={JSON.stringify(filter)} data={first} book={book} />}
      {query.isSuccess && !sessions.length && <p className="iread-book__muted">暂无阅读会话</p>}
      {sessions.length > 0 && <ol className="iread-book__reading-log">
        {sessions.map((session, index) => {
          const end = day(session.endedAt)
          const start = day(session.startedAt)
          const previous = sessions[index - 1]
          return <li key={session.sessionId}>
            {(!previous || day(previous.endedAt) !== end) && <h3>{end}</h3>}
            <time dateTime={session.startedAt}>{start !== end ? start + " " : ""}{clock(session.startedAt)} – {clock(session.endedAt)}</time>
            <Progress value={100 * session.durationSeconds / Math.max(1, max)}
              aria-label="与最长阅读时长相比" aria-valuetext={duration(session.durationSeconds)} />
            <strong>{duration(session.durationSeconds)}</strong>
            <span>翻阅 {session.pagesDelta} 页</span>
          </li>
        })}
      </ol>}
      {query.hasNextPage && !query.isFetchNextPageError && <Button variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? "正在加载…" : "加载更多阅读日志"}
      </Button>}
    </section>
  )
}
