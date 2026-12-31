import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"

import { BookCard } from "../src/features/library/components/book-card"
import { BookListItem } from "../src/features/library/components/book-list-item"
import type { BookSummary } from "../src/features/library/types"

function book(overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    bookId: "book-1",
    title: "测试图书",
    subtitle: null,
    authors: ["作者甲"],
    format: "epub",
    byteSize: 1536,
    status: "ready",
    favorite: false,
    cover: {
      href: "/api/v1/books/book-1/cover?variant=grid",
      mediaType: "image/jpeg",
      width: 1200,
      height: 1800,
    },
    progress: null,
    readingCapabilities: {
      canRead: true,
      unavailableReason: "",
      features: [],
    },
    createdAt: "2026-11-10T00:00:00Z",
    updatedAt: "2026-11-10T00:00:00Z",
    ...overrides,
  }
}

function render(element: React.ReactElement): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={["/"]}>{element}</MemoryRouter>,
  )
}

describe("compact book card", () => {
  it("renders only cover and title without a progress dot", () => {
    const markup = render(
      <BookCard
        book={book({
          progress: { progressPercent: 42, updatedAt: "2026-11-10T00:00:00Z" },
        })}
        from="/"
        variant="compact"
      />,
    )
    expect(markup).toContain("iread-book-card--compact")
    expect(markup).toContain("测试图书")
    // compact 变体不渲染作者、格式徽标、状态徽标与完整进度条。
    expect(markup).not.toContain("作者甲")
    expect(markup).not.toContain("EPUB")
    expect(markup).not.toContain("已整理")
    expect(markup).not.toContain("data-slot=\"progress\"")
    expect(markup).not.toContain("data-progress-dot")
    expect(markup).not.toContain("iread-book-card__compact-dot")
    expect(markup).not.toContain("已读 42%")
  })

  it("opens details from the cover and title, including for an in-progress book", () => {
    const markup = render(
      <BookCard
        book={book({
          progress: { progressPercent: 12, updatedAt: "2026-11-10T00:00:00Z" },
        })}
        from="/"
        variant="compact"
      />,
    )
    expect(markup.match(/href="\/books\/book-1"/g)).toHaveLength(2)
    expect(markup).toContain('aria-label="《测试图书》封面，查看详情"')
    expect(markup).toContain('aria-label="查看《测试图书》详情"')
  })

  it("omits the progress dot when there is no reading progress", () => {
    const markup = render(
      <BookCard book={book()} from="/" variant="compact" />,
    )
    expect(markup).not.toContain("data-progress-dot")
  })

  it("keeps progress in the standard library card", () => {
    const markup = render(
      <BookCard
        book={book({
          progress: { progressPercent: 42, updatedAt: "2026-11-10T00:00:00Z" },
        })}
        from="/library"
      />,
    )
    expect(markup).toContain('data-slot="progress"')
    expect(markup).toContain("42%")
  })
})

describe("library book links", () => {
  it.each(["ready", "indexing"] as const)("links the cover and title to details in both views while %s", (status) => {
    const item = book({
      status,
      readingCapabilities: {
        canRead: status === "ready",
        unavailableReason: status === "ready" ? "" : "not_ready",
        features: [],
      },
    })
    const card = render(<BookCard book={item} from="/library" />)
    const row = render(<BookListItem book={item} from="/library" coverRatio="original"
      showAuthors showProgress />)
    expect(row).not.toContain("已整理")
    expect(row).not.toContain("EPUB")
    expect(row).not.toContain("iread-book-list__progress")
    if (status === "indexing") expect(row).toContain("整理中")

    for (const markup of [card, row]) {
      expect(markup.match(/href="\/books\/book-1"/g)).toHaveLength(2)
      expect(markup).toContain('aria-label="《测试图书》封面，查看详情"')
      expect(markup).toContain('aria-label="查看《测试图书》详情"')
    }
  })
})

describe("library cover slots", () => {
  it.each(["original", "2:3", "3:4"] as const)("keeps %s stable across cover shapes and missing art", (ratio) => {
    const landscape = book({ cover: { ...book().cover!, width: 800, height: 300 } })
    for (const item of [landscape, book(), book({ cover: null })]) {
      const markup = render(<BookCard book={item} from="/library" coverRatio={ratio} />)
      expect(markup).toContain(`data-cover-ratio="${ratio === "3:4" ? "3:4" : "2:3"}"`)
      expect(markup).toContain(`data-cover-state="${item.cover ? "image" : "fallback"}"`)
    }
  })
})
