import { ReadingReset } from "./reading-reset"
import { KoboDelivery } from "@/features/settings/opds-devices"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { Link, createPath, useLocation } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { ContentPrivacy } from "@/features/settings/content-privacy"
import { BookOfflinePanel } from "@/features/offline/book-offline-panel"
import { formatReadingDuration } from "@/features/reading/types"

import { fetchBookReadingLog, fetchRelatedBooks } from "../api"
import { useLoginOnAuthError } from "../hooks"
import { libraryQueryKeys } from "../query-keys"
import { FORMAT_LABELS, formatByteSize, formatProgressPercent, isDocumentFormat, type BookDetail, type RelatedBookReason } from "../types"
import { BookCover } from "./book-cover"
import { formatBookDateTime } from "./book-info"
import { QueryError } from "./query-error"

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`
  const minutes = formatReadingDuration(seconds)
  const remainder = seconds % 60
  return remainder === 0 ? minutes : `${minutes} ${remainder} 秒`
}

export function BookFilePanel({ book }: { book: BookDetail }) {
  return (
    <section className="iread-book__section iread-book__files" aria-labelledby="book-details-file">
      <h2 id="book-details-file">文件</h2>
      <dl className="iread-book__facts-grid">
        <div className="iread-book__fact iread-book__fact--wide"><dt>文件名</dt><dd>{book.originalFileName}</dd></div>
        <div className="iread-book__fact"><dt>格式</dt><dd>{FORMAT_LABELS[book.format]}</dd></div>
        <div className="iread-book__fact"><dt>文件大小</dt><dd>{formatByteSize(book.byteSize)}</dd></div>
      </dl>
      <div className="iread-excerpts__header">
        {book.series && <Button asChild variant="outline"><Link to={"/library?manage=series&series=" + encodeURIComponent(book.series)}>
          查看系列 · {book.series}
        </Link></Button>}
        {book.tags?.map(tag => <Button key={tag} asChild variant="ghost"><Link to={"/library?tag=" + encodeURIComponent(tag)}>#{tag}</Link></Button>)}
      </div>
      {!!book.editions?.length && <details>
        <summary>可能的其他版本 · {book.editions.length} 本</summary>
        <p>原件、进度和笔记各自保留。</p>
        {book.editions.map(item => <Button variant="ghost" asChild key={item.bookId}>
          <Link to={"/books/" + encodeURIComponent(item.bookId)}>{item.title} · {item.format.toUpperCase()} ·
            {item.reason === "identifier" ? "标识符相同" : "书名和作者相同"}</Link>
        </Button>)}
      </details>}
      <ReadingReset key={"reset-" + book.bookId} book={book} />
      <ContentPrivacy bookId={book.bookId} />
      {book.status === "ready" && ["epub", "pdf", "cbz", "cbr", "txt"].includes(book.format) &&
        <KoboDelivery key={"kobo-" + book.bookId} bookId={book.bookId} title={book.title} />}
      {isDocumentFormat(book.format) ? <p className="iread-book__status-note">支持在线预览和下载原件。</p> : <BookOfflinePanel book={book} />}
    </section>
  )
}

export function BookActivity({ book }: { book: BookDetail }) {
  const progress = book.progress?.progressPercent
  const total = book.readingActivity?.totalSeconds ?? 0
  return (
    <section className="iread-book__section">
      <h2>阅读进度</h2>
      {progress === undefined ? <p className="iread-book__muted">暂无阅读进度</p> : (
        <div className="iread-book__progress">
          <Progress value={progress} aria-valuenow={progress} aria-label="阅读进度" />
          <span>{formatProgressPercent(progress)}</span>
        </div>
      )}
      {total >= 60 && progress !== undefined && progress > 0 && progress < 100 && !book.finished ?
        <p>按当前阅读速度，预计还需 {formatDuration(Math.ceil(total * (100 - progress) / progress))}</p> : null}
      <p>{total > 0 ? `累计阅读 ${formatDuration(total)}` : "暂无累计时长"}</p>
    </section>
  )
}

export function BookReadingLogPanel({ bookId }: { bookId: string }) {
  const query = useInfiniteQuery({
    queryKey: libraryQueryKeys.readingLog(bookId),
    queryFn: ({ pageParam, signal }) => fetchBookReadingLog(bookId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  })
  useLoginOnAuthError(query.error)
  const sessions = query.data?.pages.flatMap((page) => page.items)
  const retry = () => query.isFetchNextPageError ? void query.fetchNextPage() : void query.refetch()
  return (
    <section className="iread-book__section" aria-labelledby="book-details-reading-log">
      <h2 id="book-details-reading-log">阅读日志</h2>
      {query.isPending ? <Skeleton className="iread-book__line-skeleton" aria-label="正在读取阅读日志" /> : null}
      {query.isError ? <QueryError title="无法读取阅读日志" error={query.error} onRetry={retry} /> : null}
      {!query.isError && sessions?.length === 0 ? <p className="iread-book__muted">暂无阅读会话</p> : null}
      {sessions?.length ? (
        <ul className="iread-book__reading-log">
          {sessions.map((session) => (
            <li key={session.sessionId}>
              <div>
                <time dateTime={session.startedAt}>{formatBookDateTime(session.startedAt)}</time>
                <span aria-hidden="true"> – </span>
                <time dateTime={session.endedAt}>{formatBookDateTime(session.endedAt)}</time>
              </div>
              <span>{formatDuration(session.durationSeconds)}{session.pagesDelta > 0 ? ` · 翻阅 ${session.pagesDelta} 页` : ""}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {query.hasNextPage && !query.isFetchNextPageError ? (
        <Button type="button" size="sm" variant="outline" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? "正在加载…" : "加载更多阅读日志"}
        </Button>
      ) : null}
    </section>
  )
}

const RELATED_REASON_LABELS: Record<RelatedBookReason, string> = {
  series: "同系列",
  author: "同作者",
  shelf: "同书架",
}

export function BookRelatedPanel({ bookId }: { bookId: string }) {
  const location = useLocation()
  const query = useQuery({
    queryKey: libraryQueryKeys.relatedBooks(bookId),
    queryFn: ({ signal }) => fetchRelatedBooks(bookId, signal),
  })
  useLoginOnAuthError(query.error)
  return (
    <section className="iread-book__section">
      <h2>相关图书</h2>
      {query.isPending ? <Skeleton className="iread-book__line-skeleton" aria-label="正在查找相关图书" /> : null}
      {query.isError ? <QueryError title="无法读取相关图书" error={query.error} onRetry={() => void query.refetch()} /> : null}
      {!query.isError && query.data?.length === 0 ? <p className="iread-book__muted">书库里暂无相关图书</p> : null}
      {query.data?.length ? (
        <ul className="iread-book__related">
          {query.data.map((related) => (
            <li key={related.bookId}>
              <Link to={`/books/${encodeURIComponent(related.bookId)}`} state={{ from: createPath(location), scrollY: 0 }}>
                <BookCover book={related} variant="grid" />
                <span className="iread-book__related-title" title={related.title}>{related.title}</span>
                <span className="iread-book__muted">{related.reasons.map(reason => RELATED_REASON_LABELS[reason]).join(" · ")}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
