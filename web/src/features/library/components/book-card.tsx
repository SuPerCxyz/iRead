import type { ReactNode, MouseEvent } from "react"
import { Heart } from "lucide-react"
import { Link, useLocation, useNavigate } from "react-router-dom"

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
  /** compact：首页最近添加小卡，只保留封面 + 2 行标题。 */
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
  const navigate = useNavigate()
  const target = bookDetailLink(book.bookId, from, location.key, libraryDetail)
  const detailLink = {
    ...target,
    onClick(event: MouseEvent<HTMLAnchorElement>) {
      target.onClick?.(event)
      if (selection || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
          event.altKey || event.shiftKey || !document.startViewTransition ||
          window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
      const cover = event.currentTarget.closest("article")?.querySelector(".iread-book-cover")
      if (!cover) return
      event.preventDefault()
      cover.setAttribute("data-turn-cover", "")
      const transition = document.startViewTransition(async () => {
        navigate(target.to, { state: target.state })
        // 目标详情可能仍在懒加载。超时后沿用常规页面切换。
        await new Promise<void>(resolve => {
          const finish = () => {
            observer.disconnect()
            clearTimeout(timer)
            resolve()
          }
          const observer = new MutationObserver(() => {
            if (document.querySelector(".iread-book__cover .iread-book-cover--detail")) finish()
          })
          const timer = setTimeout(finish, 450)
          observer.observe(document.body, { childList: true, subtree: true })
        })
        cover.removeAttribute("data-turn-cover")
      })
      void transition.finished.catch(() => {}).finally(() => cover.removeAttribute("data-turn-cover"))
    },
  }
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
          {showSubtitle ? <p className="iread-book-card__subtitle" aria-hidden={!subtitle || undefined}>{subtitle}</p> : null}
          {showAuthors ? <p className="iread-book-card__authors" aria-hidden={!authors || undefined}>{authors}</p> : null}
          <div className="iread-book-card__badges">
            <div className="iread-book-card__labels">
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
            {showActions ? (
              <div className="iread-book-card__actions">
                <BookActions
                  book={book}
                  detailFrom={from}
                  libraryDetail={libraryDetail}
                  variant="inline"
                  iconOnly
                  onAddToShelf={onAddToShelf}
                  onFeedback={onFeedback}
                />
              </div>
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
