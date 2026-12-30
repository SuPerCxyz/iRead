import type { ReactNode } from "react"
import { Link, useLocation } from "react-router-dom"

import {
  Item,
  ItemMedia,
  ItemTitle,
  ItemDescription,
} from "@/components/ui/item"
import type { LibraryCoverRatio } from "../settings/model"
import type { BookSummary } from "../types"
import { formatProgressPercent } from "../types"
import type { BookActionFeedback } from "./book-action-feedback"
import { BookActions } from "./book-actions"
import { bookAuthorsFor } from "./book-info"
import { BookCover } from "./book-cover"
import { bookDetailLink, type LibraryDetailOrigin } from "../detail-navigation"
import { BOOK_STATUS_LABELS } from "./book-status"

interface BookListItemProps {
  book: BookSummary
  from: string
  showAuthors: boolean
  showProgress: boolean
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
  coverRatio,
  selection,
  showActions = false,
  libraryDetail,
  onAddToShelf,
  onFeedback,
}: BookListItemProps) {
  const authors = bookAuthorsFor(book).join("、")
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
            aria-hidden="true"
          />
        ) : null}
      </div>
      <div className="iread-book-list__information">
        <div className="iread-book-list__content">
          <ItemTitle className="iread-book-list__title" title={book.title}>
            <Link className="iread-book-list__link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={`查看《${book.title}》详情`}>
              {book.title}
            </Link>
          </ItemTitle>
          {book.status !== "ready" ? <span className="iread-book-list__notice">{statusLabel}</span> : null}
          {showAuthors ? (
            <ItemDescription className="iread-book-list__authors" aria-hidden={!authors || undefined}>{authors}</ItemDescription>
          ) : null}
        </div>
        {showProgress && (book.progress || book.finished) ? (
          <span className="iread-book-list__progress">
            {book.finished ? "已读完" : book.progress && formatProgressPercent(book.progress.progressPercent)}
          </span>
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
