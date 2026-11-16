import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"

import { BookCard } from "../src/features/library/components/book-card"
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
  it("renders only cover, two-line title and a progress dot", () => {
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
    expect(markup).toContain("data-progress-dot=\"true\"")
  })

  it("keeps cover and info links pointing to read and detail", () => {
    const markup = render(
      <BookCard
        book={book({
          progress: { progressPercent: 12, updatedAt: "2026-11-10T00:00:00Z" },
        })}
        from="/"
        variant="compact"
      />,
    )
    expect(markup).toContain('href="/read/book-1"')
    expect(markup).toContain('href="/books/book-1"')
    expect(markup).toContain("aria-label=\"继续阅读《测试图书》\"")
    expect(markup).toContain("aria-label=\"查看《测试图书》详情\"")
  })

  it("omits the progress dot when there is no reading progress", () => {
    const markup = render(
      <BookCard book={book()} from="/" variant="compact" />,
    )
    expect(markup).not.toContain("data-progress-dot")
  })
})
