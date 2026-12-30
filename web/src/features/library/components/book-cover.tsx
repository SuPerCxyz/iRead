import { useState } from "react"

import { AspectRatio } from "@/components/ui/aspect-ratio"
import type { LibraryCoverRatio } from "../settings/model"
import type { BookSummary } from "../types"
import { coverHrefFor } from "../types"

interface BookCoverProps {
  book: Pick<BookSummary, "bookId" | "title" | "cover">
  variant: "grid" | "detail" | "list"
  ratio?: LibraryCoverRatio
}

const COVER_PALETTES = ["linen", "pine", "navy", "wine"] as const

function coverPalette(bookId: string) {
  let hash = 0
  for (const character of bookId) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length]
}

function ratioNumber(
  book: Pick<BookSummary, "cover">,
  ratio: LibraryCoverRatio,
): number {
  if (ratio === "2:3") {
    return 2 / 3
  }
  if (ratio === "3:4") {
    return 3 / 4
  }
  if (
    book.cover !== null &&
    book.cover.width !== null &&
    book.cover.height !== null &&
    book.cover.width > 0 &&
    book.cover.height > 0
  ) {
    return book.cover.width / book.cover.height
  }
  return 2 / 3
}

export function BookCover({
  book,
  variant,
  ratio = "original",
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
  if (hasImage) {
    const dimensions = book.cover?.width && book.cover.height ? book.cover : { width: 2, height: 3 }
    return (
      <div className={className} data-cover-state="image">
        <img
          key={href}
          className="iread-book-cover__image"
          src={href}
          width={dimensions.width ?? undefined}
          height={dimensions.height ?? undefined}
          alt={`${book.title} 封面`}
          loading={variant === "detail" ? "eager" : "lazy"}
          decoding="async"
          onError={() => setFailedHref(href)}
        />
      </div>
    )
  }

  return (
    <AspectRatio ratio={ratioNumber(book, ratio)} className={className} data-cover-state="fallback">
      <div className="iread-book-cover__fallback" data-cover-palette={coverPalette(book.bookId)}>
        <span className="iread-book-cover__art" aria-hidden="true" />
        <span className="iread-book-cover__title" title={book.title}>
          {book.title}
        </span>
      </div>
    </AspectRatio>
  )
}
