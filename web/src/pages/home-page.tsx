import { BookOpen } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"

import { PageEmpty } from "@/components/app/page-empty"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { fetchBookDetail, fetchBookListPage } from "@/features/library/api"
import { BookCard } from "@/features/library/components/book-card"
import { BookCover } from "@/features/library/components/book-cover"
import { bookAuthorsFor } from "@/features/library/components/book-info"
import { BookGridSkeleton } from "@/features/library/components/book-grid-skeleton"
import { QueryError } from "@/features/library/components/query-error"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { libraryQueryKeys } from "@/features/library/query-keys"
import {
  formatProgressPercent,
  type BookSummary,
} from "@/features/library/types"
import {
  ShelfCountsWidget,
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
  formatReadingDuration,
  formatReadingRelativeTime,
  readingDateInTimeZone,
  readingYearInTimeZone,
  remainingReadingCopy,
  type ReadingBookStat,
} from "@/features/reading/types"
import { useUploads } from "@/features/uploads/context"

const RECENT_LIMIT = 12
const CONTINUE_PROGRESS_LIMIT = 3

function continueBookFrom(books: BookSummary[]): BookSummary | null {
  return (
    books.find(
      (book) =>
        book.progress !== null && book.readingCapabilities.canRead,
    ) ?? null
  )
}

function ContinueReadingSkeleton() {
  return (
    <div
      className="iread-home__continue iread-home__continue--skeleton"
      aria-busy="true"
      aria-label="正在加载继续阅读"
    >
      <Skeleton className="iread-home__continue-skeleton-cover" />
      <div className="iread-home__continue-skeleton-body">
        <Skeleton className="iread-home__continue-skeleton-line" />
        <Skeleton className="iread-home__continue-skeleton-line iread-home__continue-skeleton-line--short" />
        <Skeleton className="iread-home__continue-skeleton-bar" />
      </div>
    </div>
  )
}

function ContinueReading({
  book,
  bookStat,
  pageCount,
  nowMs,
}: {
  book: BookSummary
  bookStat: ReadingBookStat | undefined
  pageCount: number | null
  nowMs: number
}) {
  const progress = book.progress
  if (progress === null) {
    return null
  }
  const authors = bookAuthorsFor(book).join("、")
  const lastRead = formatReadingRelativeTime(progress.updatedAt, nowMs)
  const remaining = remainingReadingCopy(progress.progressPercent, pageCount)
  return (
    <section
      className="iread-home__continue-section"
      aria-labelledby="home-continue-title"
    >
      <div className="iread-home__continue" data-book-id={book.bookId}>
        <div className="iread-home__continue-cover">
          <Link
            className="iread-home__continue-cover-link"
            to={`/read/${encodeURIComponent(book.bookId)}`}
            state={{ from: "/", scrollY: 0 }}
            aria-label={`继续阅读《${book.title}》`}
          >
            <BookCover book={book} variant="grid" ratio="2:3" />
          </Link>
        </div>
        <div className="iread-home__continue-main">
          <h2
            className="iread-home__eyebrow"
            id="home-continue-title"
          >
            继续阅读
          </h2>
          <Link
            className="iread-home__continue-info-link"
            to={`/books/${encodeURIComponent(book.bookId)}`}
            state={{ from: "/", scrollY: 0 }}
            aria-label={`查看《${book.title}》详情`}
          >
            <h3 className="iread-home__continue-title" title={book.title}>
              {book.title}
            </h3>
          </Link>
          {authors.length > 0 ? (
            <p className="iread-home__continue-authors" title={authors}>
              {authors}
            </p>
          ) : null}
          <div className="iread-home__continue-progress">
            <Progress
              value={progress.progressPercent}
              aria-label={`${book.title} 阅读进度`}
            />
            <span>{formatProgressPercent(progress.progressPercent)}</span>
          </div>
          <p className="iread-home__continue-remaining" data-home-remaining>
            {remaining.label}
          </p>
        </div>
        <div className="iread-home__continue-content">
          <Button asChild size="xs" variant="secondary">
            <Link
              to={`/read/${encodeURIComponent(book.bookId)}`}
              state={{ from: "/", scrollY: 0 }}
              aria-label={`继续阅读《${book.title}》`}
            >
              继续阅读
            </Link>
          </Button>
        </div>
        <dl className="iread-home__continue-stats">
          <div>
            <dt>上次阅读</dt>
            <dd data-home-last-read>{lastRead ?? "—"}</dd>
          </div>
          <div>
            <dt>本书累计</dt>
            <dd data-home-book-total>
              {bookStat === undefined
                ? "—"
                : formatReadingDuration(bookStat.seconds)}
            </dd>
          </div>
          <div>
            <dt>已读次数</dt>
            <dd data-home-session-count>—</dd>
          </div>
        </dl>
      </div>
    </section>
  )
}

export function HomePage() {
  const { openUpload } = useUploads()

  const now = new Date()
  const today = readingDateInTimeZone(now, HOME_STATS_TIME_ZONE)
  const year = readingYearInTimeZone(now, HOME_STATS_TIME_ZONE)
  const nowMs = now.getTime()

  const recentAdded = useQuery({
    queryKey: libraryQueryKeys.books({ limit: RECENT_LIMIT }),
    queryFn: ({ signal }) =>
      fetchBookListPage({ limit: RECENT_LIMIT }, signal),
  })

  const recentRead = useQuery({
    queryKey: libraryQueryKeys.books({
      limit: CONTINUE_PROGRESS_LIMIT,
      sort: "recent-read",
    }),
    queryFn: ({ signal }) =>
      fetchBookListPage(
        { limit: CONTINUE_PROGRESS_LIMIT, sort: "recent-read" },
        signal,
      ),
  })

  const stats = useHomeReadingStats()
  const yearStats = useHomeYearReadingStats()

  const continueBook =
    recentRead.data === undefined
      ? null
      : continueBookFrom(recentRead.data.books)
  const continueBookId = continueBook?.bookId ?? null

  // 剩余页数只使用真实元数据；拿不到页数时回退为剩余百分比。
  const continueDetail = useQuery({
    queryKey: libraryQueryKeys.book(continueBookId ?? ""),
    queryFn: ({ signal }) => fetchBookDetail(continueBookId ?? "", signal),
    enabled: continueBookId !== null,
  })

  useLoginOnAuthError(
    recentAdded.error ??
      recentRead.error ??
      stats.error ??
      yearStats.error,
  )

  const continueBookStat =
    continueBook === null || yearStats.data === undefined
      ? undefined
      : yearStats.data.byBook.find(
          (item) => item.bookId === continueBook.bookId,
        )
  const books = recentAdded.data?.books.slice(0, RECENT_LIMIT) ?? []

  return (
    <div className="iread-page iread-home">
      <h1 className="iread-sr-only" data-route-heading tabIndex={-1}>
        首页
      </h1>

      <div className="iread-page__content iread-home__content">
        {recentAdded.isPending ? (
          <>
            <div className="iread-home__dashboard" aria-busy="true">
              <ContinueReadingSkeleton />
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
            description="上传 EPUB、PDF、CBZ 或 CBR 后，最近添加会显示在这里。"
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
            <div className="iread-home__dashboard">
              {recentRead.isPending ? (
                <ContinueReadingSkeleton />
              ) : continueBook !== null ? (
                <ContinueReading
                  book={continueBook}
                  bookStat={continueBookStat}
                  pageCount={
                    continueDetail.data?.metadata?.pageCount ?? null
                  }
                  nowMs={nowMs}
                />
              ) : null}
              <div
                className="iread-home__widgets"
                role="group"
                aria-label="阅读统计"
              >
                <StreakWidget
                  stats={stats.data}
                  byDay={yearStats.data?.byDay ?? stats.data?.byDay}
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
                <ShelfCountsWidget
                  stats={stats.data}
                  isPending={stats.isPending}
                  isError={stats.isError}
                />
              </div>
            </div>

            <section
              className="iread-home__section"
              aria-labelledby="home-recent-title"
            >
              <div className="iread-home__section-header">
                <h2
                  className="iread-home__section-title"
                  id="home-recent-title"
                >
                  最近添加
                </h2>
                <Link className="iread-home__link" to="/library">
                  进入完整书库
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
