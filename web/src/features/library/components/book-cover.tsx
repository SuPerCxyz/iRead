import { useState } from "react"

import type { LibraryCoverRatio } from "../settings/model"
import type { BookSummary } from "../types"
import { coverHrefFor } from "../types"

interface BookCoverProps {
  book: Pick<BookSummary, "bookId" | "title" | "cover">
  variant: "grid" | "detail" | "list"
  ratio?: LibraryCoverRatio
  onSize?: (size: { href: string; width: number; height: number }) => void
}

const COVER_PALETTES = ["linen", "pine", "navy", "wine"] as const

function coverPalette(bookId: string) {
  let hash = 0
  for (const character of bookId) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length]
}

export function BookCover({
  book,
  variant,
  ratio = "original",
  onSize,
}: BookCoverProps) {
  // 服务端派生封面可能被缓存清理删除，而 DTO 仍返回旧 href；按 href 记录失败，
  // 只回退当前地址，避免换书或重新整理后把旧失败状态带到新封面。
  const [failedHref, setFailedHref] = useState<string | null>(null)
  const href = coverHrefFor(
    book.cover,
    variant === "detail" ? "detail" : "grid",
  )
  const failed = href !== null && failedHref === href
  const hasImage = href !== null && !failed
  const className = `iread-book-cover iread-book-cover--${variant}`
  return (
    <div className={className} data-cover-state={hasImage ? "image" : "fallback"}
      data-cover-ratio={ratio === "3:4" ? ratio : "2:3"}>
      {hasImage ? (
        <img
          key={href}
          className="iread-book-cover__image"
          src={href}
          alt={`${book.title} 封面`}
          loading={variant === "detail" ? "eager" : "lazy"}
          decoding="async"
          onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget
            if (width && height && book.cover && (width !== book.cover.width || height !== book.cover.height)) {
              onSize?.({ href: book.cover.href, width, height })
            }
          }}
          onError={() => setFailedHref(href)}
        />
      ) : (
        <div className="iread-book-cover__fallback" data-cover-palette={coverPalette(book.bookId)}>
          <span className="iread-book-cover__art" aria-hidden="true" />
          <span className="iread-book-cover__title" title={book.title}>
            {book.title}
          </span>
        </div>
      )}
    </div>
  )
}
