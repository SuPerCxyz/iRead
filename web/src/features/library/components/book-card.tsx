import { useState, type ReactNode } from "react"
import { Heart } from "lucide-react"
import { Link, useLocation } from "react-router-dom"

import { Progress } from "@/components/ui/progress"
import type { LibraryCoverRatio } from "../settings/model"
import type { BookSummary } from "../types"
import { FORMAT_LABELS, formatProgressPercent } from "../types"
import type { BookActionFeedback } from "./book-action-feedback"
import { BookActions } from "./book-actions"
import { bookAuthorsFor, bookSubtitleFor } from "./book-info"
import { BookCover } from "./book-cover"
import { bookDetailLink, type LibraryDetailOrigin } from "../detail-navigation"
import { BOOK_STATUS_LABELS } from "./book-status"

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
  const [imageSize, setImageSize] = useState<{ href: string; width: number; height: number } | null>(null)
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

  const size = imageSize && imageSize.href === book.cover?.href ? imageSize : book.cover
  const ratio = coverRatio === "3:4" ? 3 / 4 : 2 / 3
  const width = size?.width && size.height ? size.width : ratio
  const height = size?.width && size.height ? size.height : 1

  return (
    <article className="iread-book-card" data-book-card={book.bookId}>
      {selection}
      <div className="iread-book-card__frame">
        <Link className="iread-book-card__cover-link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={coverLabel}>
          <BookCover book={book} variant="grid" ratio={coverRatio} onSize={setImageSize} />
        </Link>
        {showActions ? (
          <div className="iread-book-card__anchor" data-fit={width / height > ratio ? "width" : "height"}>
            {/* 空 SVG 只提供与实图一致的内在比例，菜单不嵌入链接，也无需监听窗口尺寸。 */}
            <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} />
            <div className="iread-book-card__actions">
              <BookActions
                book={book}
                detailFrom={from}
                libraryDetail={libraryDetail}
                onAddToShelf={onAddToShelf}
                onFeedback={onFeedback}
              />
            </div>
          </div>
        ) : null}
      </div>
      <div className="iread-book-card__information">
        <div className="iread-book-card__body">
          <Link className="iread-book-card__link" {...detailLink} tabIndex={selection ? -1 : undefined} aria-label={detailLabel}>
            <h3 className="iread-book-card__title" title={book.title}>
              {book.title}
            </h3>
          </Link>
          {showSubtitle ? <p className="iread-book-card__subtitle" aria-hidden={!subtitle || undefined}>{subtitle}</p> : null}
          {showAuthors ? <p className="iread-book-card__authors" aria-hidden={!authors || undefined}>{authors}</p> : null}
          <div className="iread-book-card__badges">
            {showFormat ? <span>{FORMAT_LABELS[book.format]}</span> : null}
            <span data-status={book.status}>{BOOK_STATUS_LABELS[book.status]}</span>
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
          {showProgress && (book.progress || book.finished) ? (
            <div className="iread-book-card__progress">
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
    </article>
  )
}
