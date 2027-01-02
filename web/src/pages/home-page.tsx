import { ToolLink } from "@/features/hub/tool-link"
import { usePaper, type Module } from "@/features/appearance/paper"
import { Updates } from "@/features/hub/publications"
import { Daily } from "@/features/hub/daily"
import { ArrowUpRight, BookOpen } from "lucide-react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import { Link } from "react-router-dom"

import { PageEmpty } from "@/components/app/page-empty"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { useRemainingTime } from "@/features/library/use-remaining-time"
import { fetchBookListPage } from "@/features/library/api"
import { BookCard } from "@/features/library/components/book-card"
import { BookCover } from "@/features/library/components/book-cover"
import { BookGridSkeleton } from "@/features/library/components/book-grid-skeleton"
import { QueryError } from "@/features/library/components/query-error"
import { BOOK_FORMAT_NAMES } from "@/features/library/formats"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { readingQueryKeys } from "@/features/reading/query-keys"
import { knownReadingCloses, onReadingClosesChange } from "@/features/reading/reading-closes"
import { fetchRecentReading, mergeRecentReading, type RecentReadingBook } from "@/features/reading/recent-reading"
import {
  formatProgressPercent,
  type BookSummary,
} from "@/features/library/types"
import {
  MonthlyReadingWidget,
  StreakWidget,
  WeeklyReadingWidget,
  YearGoalWidget,
} from "@/features/reading/components/home-widgets"
import {
  HOME_STATS_TIME_ZONE,
  useHomeReadingStats,
  useHomeYearReadingStats,
} from "@/features/reading/home-stats"
import {
  readingDateInTimeZone,
  readingYearInTimeZone,
} from "@/features/reading/types"
import { useUploads } from "@/features/uploads/context"

const RECENT_LIMIT = 12
const closeTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
})

function ContinueReadingSkeleton() {
  return (
    <div className="iread-home__continue iread-home__continue--skeleton" aria-hidden="true">
      <Skeleton className="iread-home__continue-skeleton-cover" />
      <div className="iread-home__continue-skeleton-body">
        <Skeleton className="iread-home__continue-skeleton-line" />
        <Skeleton className="iread-home__continue-skeleton-line iread-home__continue-skeleton-line--short" />
        <Skeleton className="iread-home__continue-skeleton-bar" />
      </div>
    </div>
  )
}

function ContinueReading({ book, lastClosedAt, primary }: RecentReadingBook & { primary: boolean }) {
  const progress = book.progress
  const readAction = progress === null ? "开始阅读" : "继续阅读"
  const readPath = `/read/${encodeURIComponent(book.bookId)}`
  const source = { from: "/", scrollY: 0 }
  const estimate = useRemainingTime(book, primary)

  return (
    <Link className="iread-home__continue" to={readPath} state={source}
      data-primary={primary} data-book-id={book.bookId} aria-label={`${readAction}《${book.title}》`}>
      <div className="iread-home__continue-cover">
        <BookCover book={book} variant="grid" ratio="2:3" />
      </div>
      <div className="iread-home__continue-main">
        {primary && <span className="iread-home__reading-label"><BookOpen aria-hidden="true" />{readAction} · {book.format.toUpperCase()}</span>}
        <h3 className="iread-home__continue-title" title={book.title}>{book.title}</h3>
        {progress !== null ? (
          <div className="iread-home__continue-progress">
            <Progress value={progress.progressPercent} aria-valuenow={progress.progressPercent} aria-label={`${book.title} 阅读进度`} />
            <span>{formatProgressPercent(progress.progressPercent)}</span>
          </div>
        ) : <p className="iread-home__continue-unrecorded">未保存进度</p>}
        {estimate && <span className="iread-home__estimate">
          预计还需 {estimate}
        </span>}
        <dl className="iread-home__continue-closed">
          <dt>最后关闭</dt>
          <dd data-home-last-closed>
            {lastClosedAt === null ? "未记录" : (
              <time dateTime={lastClosedAt}>{closeTimeFormat.format(new Date(lastClosedAt))}</time>
            )}
          </dd>
        </dl>
      </div>
    </Link>
  )
}

export function HomePage() {
  const paper=usePaper()
  const moduleProps=(id:Module)=>({"data-module-order":paper.order.indexOf(id),hidden:paper.hidden.includes(id)})
  const { openUpload } = useUploads()
  const queryClient = useQueryClient()
  const localCloses = useSyncExternalStore(onReadingClosesChange, knownReadingCloses)

  const now = new Date()
  const today = readingDateInTimeZone(now, HOME_STATS_TIME_ZONE)
  const year = readingYearInTimeZone(now, HOME_STATS_TIME_ZONE)

  const recentAdded = useQuery({
    queryKey: libraryQueryKeys.books({ limit: RECENT_LIMIT }),
    queryFn: ({ signal }) =>
      fetchBookListPage({ limit: RECENT_LIMIT }, signal),
  })

  const recentRead = useQuery({
    queryKey: readingQueryKeys.recent,
    queryFn: ({ signal }) => fetchRecentReading(signal),
    staleTime: 0,
  })
  const recentReading = mergeRecentReading(recentRead.data ?? [], localCloses, (bookId) =>
    queryClient.getQueryData<BookSummary>(readerQueryKeys.book(bookId)) ??
    queryClient.getQueryData<BookSummary>(libraryQueryKeys.book(bookId)) ??
    recentAdded.data?.books.find((book) => book.bookId === bookId))

  const stats = useHomeReadingStats()
  const yearStats = useHomeYearReadingStats()

  useLoginOnAuthError(
    recentAdded.error ??
      recentRead.error ??
      stats.error ??
      yearStats.error,
  )

  const books = recentAdded.data?.books.slice(0, paper.count||RECENT_LIMIT) ?? []

  return (
    <div className="iread-page iread-home">
      <h1 className="iread-sr-only" data-route-heading tabIndex={-1}>
        首页
      </h1>

      <div className="iread-page__content iread-home__content">
        <nav aria-label="首页工具" className="iread-hub-row">
          <Button size="sm" variant="outline" asChild><ToolLink to="?tab=daily">计划与回顾</ToolLink></Button>
        </nav>
        <div {...moduleProps("updates")}><Updates /></div>
        <div {...moduleProps("daily")}><Daily compact /></div>
        <p className="iread-home-fallback">没有可显示的模块。<Link to="/settings?group=appearance">调整首页</Link></p>
        {recentRead.isPending || recentRead.isError || recentReading.length > 0 ? (
          <section className="iread-home__section" {...moduleProps("continue")} aria-labelledby="home-continue-title">
            <h2 className="iread-home__section-title" id="home-continue-title">最近阅读</h2>
            {recentRead.isError ? (
              <QueryError title="无法加载最近阅读" error={recentRead.error} onRetry={() => { void recentRead.refetch() }} />
            ) : null}
            {recentReading.length > 0 ? (
              <div className="iread-home__continue-section">
                {recentReading.map((entry, i) => <ContinueReading key={entry.book.bookId} primary={i === 0} {...entry} />)}
              </div>
            ) : recentRead.isPending ? (
              <div className="iread-home__continue-section" aria-busy="true" aria-label="正在加载最近阅读">
                <ContinueReadingSkeleton />
              </div>
            ) : null}
          </section>
        ) : null}
        {recentAdded.isPending ? (
          <>
            <div className="iread-home__dashboard" aria-busy="true">
              <div className="iread-home__widgets">
                {Array.from({ length: 4 }, (_, index) => (
                  <div className="iread-home-widget" key={index}>
                    <Skeleton className="iread-home-widget__skeleton-label" />
                    <Skeleton className="iread-home-widget__skeleton-value" />
                    <Skeleton className="iread-home-widget__skeleton-dots" />
                  </div>
                ))}
              </div>
            </div>
            <BookGridSkeleton
              label="正在加载最近添加"
              count={RECENT_LIMIT}
              className="iread-home__recent"
              compact
            />
          </>
        ) : recentAdded.isError ? (
          <QueryError
            title="无法加载首页"
            error={recentAdded.error}
            onRetry={() => {
              void recentAdded.refetch()
            }}
          />
        ) : books.length === 0 ? (
          <PageEmpty
            icon={BookOpen}
            title="从第一本书开始"
            description={`上传 ${BOOK_FORMAT_NAMES} 后即可在书库查看。打开一本书，阅读进度会保存在这里，方便下次继续。`}
            actions={[
              {
                label: "上传图书",
                onClick: openUpload,
              },
              {
                label: "查看书库",
                to: "/library",
                variant: "outline",
              },
            ]}
          />
        ) : (
          <>
            <section {...moduleProps("stats")} aria-labelledby="home-stats-title" className="iread-home__section">
              <div className="iread-home__section-header">
                <h2 id="home-stats-title">阅读统计</h2>
                {(stats.isError || yearStats.isError) && <Button variant="outline" size="sm"
                  disabled={stats.isFetching || yearStats.isFetching}
                  onClick={() => {
                    if (stats.isError) void stats.refetch()
                    if (yearStats.isError) void yearStats.refetch()
                  }}>重试统计</Button>}
              </div>
              <div className="iread-home__dashboard">
              <div
                className="iread-home__widgets"
                role="group"
                aria-label="阅读统计"
              >
                <StreakWidget
                  stats={stats.data}
                  year={yearStats.data}
                  isPending={stats.isPending || yearStats.isPending}
                  isError={stats.isError || yearStats.isError}
                  today={today}
                />
                <WeeklyReadingWidget
                  stats={stats.data}
                  isPending={stats.isPending}
                  isError={stats.isError}
                  today={today}
                />
                <YearGoalWidget
                  stats={stats.data}
                  isPending={stats.isPending}
                  isError={stats.isError}
                  year={year}
                />
                <MonthlyReadingWidget
                  stats={yearStats.data}
                  isPending={yearStats.isPending}
                  isError={yearStats.isError}
                  today={today}
                />
              </div>
              </div>
            </section>

            <section
              className="iread-home__section"
              {...moduleProps("recent")} aria-labelledby="home-recent-title"
            >
              <div className="iread-home__section-header">
                <h2
                  className="iread-home__section-title"
                  id="home-recent-title"
                >
                  最近添加
                </h2>
                <Link className="iread-home__link" to="/library">
                  进入完整书库 <ArrowUpRight aria-hidden="true" />
                </Link>
              </div>
              <div className="iread-home__recent" data-home-recent>
                {books.map((book) => (
                  <BookCard
                    key={book.bookId}
                    book={book}
                    from="/"
                    variant="compact"
                  />
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
