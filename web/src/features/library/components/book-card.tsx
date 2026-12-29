import type { ReactNode } from "react"
import { Heart } from "lucide-react"
import { Link, useLocation } from "react-router-dom"

import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import type { LibraryCoverRatio } from "../settings/model"
import type { BookSummary } from "../types"
import { FORMAT_LABELS, formatProgressPercent } from "../types"
import type { BookActionFeedback } from "./book-action-feedback"
import { BookActions } from "./book-actions"
import { bookAuthorsFor, bookSubtitleFor } from "./book-info"
import { BookCover } from "./book-cover"
import { bookDetailLink, type LibraryDetailOrigin } from "../detail-navigation"
import { BOOK_STATUS_LABELS, BOOK_STATUS_VARIANTS } from "./book-status"

interface BookCardProps {
  book: BookSummary
  from: string
  showAuthors?: boolean
  showProgress?: boolean
  showFormat?: boolean
  showSubtitle?: boolean
  coverRatio?: LibraryCoverRatio
  selection?: ReactNode
  showActions?: boolean
  libraryDetail?: LibraryDetailOrigin
  onAddToShelf?: (restoreFocus: (event: Event) => void) => void
  onFeedback?: (feedback: BookActionFeedback) => void
  /** compact：首页最近添加小卡，只保留封面 + 2 行标题 + 小进度点。 */
  variant?: "standard" | "compact"
}

export function BookCard({
  book,
  from,
  showAuthors = true,
  showProgress = true,
  showFormat = true,
  showSubtitle = false,
  coverRatio = "original",
  selection,
  showActions = false,
  libraryDetail,
  onAddToShelf,
  onFeedback,
  variant = "standard",
}: BookCardProps) {
  const authors = bookAuthorsFor(book).join("、")
  const subtitle = bookSubtitleFor(book)
  const location = useLocation()
  const detailLink = bookDetailLink(book.bookId, from, location.key, libraryDetail)
  const coverLabel = `《${book.title}》封面，查看详情`
  const detailLabel = `查看《${book.title}》详情`

  if (variant === "compact") {
    return (
      <article
        className="iread-book-card iread-book-card--compact"
        data-book-card={book.bookId}
      >
        <Link
          className="iread-book-card__cover-link"
          {...detailLink} tabIndex={selection ? -1 : undefined}
          aria-label={coverLabel}
        >
          <BookCover book={book} variant="grid" ratio="2:3" />
          {book.progress !== null ? (
            <span
              className="iread-book-card__compact-dot"
              data-progress-dot
              title={`已读 ${formatProgressPercent(book.progress.progressPercent)}`}
              aria-hidden="true"
            />
          ) : null}
        </Link>
        <Link
          className="iread-book-card__link"
          {...detailLink} tabIndex={selection ? -1 : undefined}
          aria-label={detailLabel}
        >
          <h3 className="iread-book-card__title" title={book.title}>
            {book.title}
          </h3>
        </Link>
      </article>
    )
  }

  return (
    <article className="iread-book-card" data-book-card={book.bookId}>
      {selection}
      <Link className="iread-book-card__cover-link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={coverLabel}>
        <BookCover book={book} variant="grid" ratio={coverRatio} />
      </Link>
      <div className="iread-book-card__information">
        <div className="iread-book-card__body">
          <Link className="iread-book-card__link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={detailLabel}>
            <h3 className="iread-book-card__title" title={book.title}>
              {book.title}
            </h3>
          </Link>
          {showSubtitle ? (
            subtitle !== null ? (
              <p className="iread-book-card__subtitle">{subtitle}</p>
            ) : (
              <div
                className="iread-book-card__subtitle"
                aria-hidden="true"
              />
            )
          ) : null}
          {showAuthors ? (
            authors.length > 0 ? (
              <p className="iread-book-card__authors">{authors}</p>
            ) : (
              <div className="iread-book-card__authors" aria-hidden="true" />
            )
          ) : null}
          <div className="iread-book-card__badges">
            {showFormat ? (
              <Badge variant="outline">{FORMAT_LABELS[book.format]}</Badge>
            ) : null}
            <Badge variant={BOOK_STATUS_VARIANTS[book.status]}>
              {BOOK_STATUS_LABELS[book.status]}
            </Badge>
            {book.favorite ? (
              <span
                className="iread-book-card__favorite"
                role="img"
                aria-label="已收藏"
                title="已收藏"
              >
                <Heart aria-hidden="true" />
              </span>
            ) : null}
          </div>
          {showProgress ? (
            <div
              className="iread-book-card__progress"
              aria-hidden={book.progress === null && !book.finished ? true : undefined}
            >
              {book.progress !== null ? (
                <>
                  <Progress
                    value={book.progress.progressPercent}
                    aria-label={`${book.title} 阅读进度`}
                  />
                  <span className="iread-book-card__progress-text">
                    {book.finished ? "已读完" : formatProgressPercent(book.progress.progressPercent)}
                  </span>
                </>
              ) : book.finished ? <span className="iread-book-card__progress-text">已读完</span> : null}
            </div>
          ) : null}
        </div>
      </div>
      {showActions ? (
        <div className="iread-book-card__actions">
          <BookActions
            book={book}
            detailFrom={from}
            libraryDetail={libraryDetail}
            onAddToShelf={onAddToShelf}
            onFeedback={onFeedback}
          />
        </div>
      ) : null}
    </article>
  )
}
