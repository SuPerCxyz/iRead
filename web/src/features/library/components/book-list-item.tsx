import type { ReactNode } from "react"
import { Link, useLocation } from "react-router-dom"

import { Badge } from "@/components/ui/badge"
import {
  Item,
  ItemMedia,
  ItemTitle,
  ItemDescription,
} from "@/components/ui/item"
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

interface BookListItemProps {
  book: BookSummary
  from: string
  showAuthors: boolean
  showProgress: boolean
  showFormat: boolean
  showSubtitle: boolean
  coverRatio: LibraryCoverRatio
  selection?: ReactNode
  showActions?: boolean
  libraryDetail?: LibraryDetailOrigin
  onAddToShelf?: (restoreFocus: (event: Event) => void) => void
  onFeedback?: (feedback: BookActionFeedback) => void
}

export function BookListItem({
  book,
  from,
  showAuthors,
  showProgress,
  showFormat,
  showSubtitle,
  coverRatio,
  selection,
  showActions = false,
  libraryDetail,
  onAddToShelf,
  onFeedback,
}: BookListItemProps) {
  const authors = bookAuthorsFor(book).join("、")
  const subtitle = bookSubtitleFor(book)
  const location = useLocation()
  const detailLink = bookDetailLink(book.bookId, from, location.key, libraryDetail)
  const statusLabel = BOOK_STATUS_LABELS[book.status]

  return (
    <Item
      variant="outline"
      className="iread-book-list__item"
      data-book-card={book.bookId}
    >
      {selection}
      <div className="iread-book-list__cover-cell">
        <Link className="iread-book-list__cover-link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={`《${book.title}》封面，查看详情`}>
          <ItemMedia variant="image" className="iread-book-list__cover">
            <BookCover book={book} variant="list" ratio={coverRatio} />
          </ItemMedia>
        </Link>
        {book.status !== "ready" ? (
          <span
            className="iread-book-list__status-dot"
            data-status={book.status}
            title={statusLabel}
          >
            <span className="iread-sr-only">状态：{statusLabel}</span>
          </span>
        ) : null}
      </div>
      <div className="iread-book-list__information">
        <div className="iread-book-list__content">
          <ItemTitle className="iread-book-list__title" title={book.title}>
            <Link className="iread-book-list__link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={`查看《${book.title}》详情`}>
              {book.title}
            </Link>
          </ItemTitle>
          {showSubtitle ? (
            <ItemDescription className="iread-book-list__subtitle" aria-hidden={subtitle === null || undefined}>
              {subtitle}
            </ItemDescription>
          ) : null}
          {showAuthors ? (
            <ItemDescription className="iread-book-list__authors" aria-hidden={authors.length === 0 || undefined}>
              {authors}
            </ItemDescription>
          ) : null}
        </div>
        {showFormat ? (
          <div className="iread-book-list__format">
            <Badge variant="outline">{FORMAT_LABELS[book.format]}</Badge>
          </div>
        ) : null}
        <div className="iread-book-list__status">
          <Badge variant={BOOK_STATUS_VARIANTS[book.status]}>
            {statusLabel}
          </Badge>
        </div>
        {showProgress ? (
          <div className="iread-book-list__progress">
            {book.progress !== null ? (
              <>
                <Progress
                  value={book.progress.progressPercent}
                  aria-label={`${book.title} 阅读进度`}
                />
                <span>
                  {book.finished ? "已读完" : formatProgressPercent(book.progress.progressPercent)}
                </span>
              </>
            ) : book.finished ? <span>已读完</span> : null}
          </div>
        ) : null}
      </div>
      {showActions ? (
        <div className="iread-book-list__actions">
          <BookActions
            book={book}
            detailFrom={from}
            libraryDetail={libraryDetail}
            variant="inline"
            size="icon-sm"
            iconOnly
            onAddToShelf={onAddToShelf}
            onFeedback={onFeedback}
          />
        </div>
      ) : null}
    </Item>
  )
}
