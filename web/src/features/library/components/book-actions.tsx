import { BookmarkPlus, Download, Pencil } from "lucide-react"
import { useState, type ComponentProps } from "react"

import { Button } from "@/components/ui/button"

import { bookDownloadUrl } from "../api"
import type { BookSummary } from "../types"
import { AddToShelfDialog } from "../shelves/add-to-shelf-dialog"
import { BookTitleDialog } from "./book-title-dialog"

type BookActionSize = ComponentProps<typeof Button>["size"]

interface BookActionsProps {
  book: Pick<BookSummary, "bookId" | "title">
  variant?: "overlay" | "inline"
  size?: BookActionSize
  iconOnly?: boolean
  /** 卡片/列表需要「加入书架」；详情页用独立的收藏区。 */
  showShelfAction?: boolean
  onShelfSaved?: (message: string) => void
}

export function BookActions({
  book,
  variant = "overlay",
  size,
  iconOnly = false,
  showShelfAction = false,
  onShelfSaved,
}: BookActionsProps) {
  const [editing, setEditing] = useState(false)
  const [shelfOpen, setShelfOpen] = useState(false)
  const inline = variant === "inline"
  const buttonSize = inline ? size : "icon-sm"
  const buttonVariant = inline ? "outline" : "secondary"

  return (
    <div className={`iread-book-actions iread-book-actions--${variant}`}>
      <Button
        asChild
        size={buttonSize}
        variant={buttonVariant}
        className="iread-book-actions__button iread-book-actions__download"
      >
        <a
          href={bookDownloadUrl(book.bookId)}
          download
          aria-label={`下载《${book.title}》`}
        >
          <Download aria-hidden="true" />
          {inline && !iconOnly ? (
            <span className="iread-book-actions__label">下载</span>
          ) : null}
        </a>
      </Button>
      <Button
        type="button"
        size={buttonSize}
        variant={buttonVariant}
        className="iread-book-actions__button iread-book-actions__edit"
        aria-label={`编辑《${book.title}》名称`}
        onClick={() => {
          setEditing(true)
        }}
      >
        <Pencil aria-hidden="true" />
        {inline && !iconOnly ? (
          <span className="iread-book-actions__label">编辑书名</span>
        ) : null}
      </Button>
      {showShelfAction ? (
        <>
          <Button
            type="button"
            size={buttonSize}
            variant={buttonVariant}
            className="iread-book-actions__button iread-book-actions__shelf"
            aria-label={`加入书架《${book.title}》`}
            onClick={() => {
              setShelfOpen(true)
            }}
          >
            <BookmarkPlus aria-hidden="true" />
            {inline && !iconOnly ? (
              <span className="iread-book-actions__label">加入书架</span>
            ) : null}
          </Button>
          <AddToShelfDialog
            bookId={book.bookId}
            title={book.title}
            open={shelfOpen}
            onOpenChange={setShelfOpen}
            onSaved={onShelfSaved}
          />
        </>
      ) : null}
      <BookTitleDialog
        bookId={book.bookId}
        title={book.title}
        open={editing}
        onOpenChange={setEditing}
      />
    </div>
  )
}
