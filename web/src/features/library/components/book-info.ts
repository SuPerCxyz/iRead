import type { BookDetail, BookSummary } from "../types"
import { formatByteSize } from "../types"

/**
 * 书籍信息的唯一顺序约束：所有页面只能取连续子集，不得重排。
 * 运行时布局保持显式结构，这里的常量只用于约束与测试。
 */
export const BOOK_IDENTITY_ORDER = [
  "cover",
  "title",
  "subtitle",
  "authors",
  "format",
  "status",
  "progress",
] as const

export const BOOK_FACT_ORDER = [
  "fileSize",
  "pageCount",
  "publisher",
  "language",
  "publishedAt",
  "isbn",
  "series",
  "seriesIndex",
  "completion",
  "fileName",
] as const

export const BOOK_INFO_ORDER = [
  ...BOOK_IDENTITY_ORDER,
  ...BOOK_FACT_ORDER,
] as const

export type BookIdentityField = (typeof BOOK_IDENTITY_ORDER)[number]
export type BookFactField = (typeof BOOK_FACT_ORDER)[number]
export type BookInfoField = (typeof BOOK_INFO_ORDER)[number]

export interface DetailFactRow {
  key: BookFactField
  label: string
  value: string
  wide: boolean
}

type SubtitleSource = Pick<BookSummary, "subtitle">
type AuthorSource = Pick<BookSummary, "authors"> & {
  metadata?: { authors: string[] } | null
}
function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function bookSubtitleFor(book: SubtitleSource): string | null {
  return nonEmpty(book.subtitle)
}

export function bookAuthorsFor(book: AuthorSource): string[] {
  if (book.authors.length > 0) {
    return book.authors
  }
  return book.metadata?.authors ?? []
}

export function detailFactRows(book: BookDetail): DetailFactRow[] {
  const metadata = book.metadata
  const values: Record<BookFactField, string | null> = {
    fileSize: formatByteSize(book.byteSize),
    pageCount:
      metadata?.pageCount !== null && metadata?.pageCount !== undefined
        ? String(metadata.pageCount)
        : null,
    publisher: nonEmpty(metadata?.publisher),
    language: nonEmpty(metadata?.language),
    publishedAt: nonEmpty(metadata?.publishedAt),
    isbn: validISBN(metadata?.identifier),
    series: nonEmpty(metadata?.series),
    seriesIndex: metadata?.seriesIndex == null ? null : String(metadata.seriesIndex),
    completion: completionFact(book.readingActivity?.lastCompletion),
    fileName: nonEmpty(book.originalFileName),
  }

  const rows: DetailFactRow[] = []
  for (const key of BOOK_FACT_ORDER) {
    const value = values[key]
    if (value === null) {
      continue
    }
    rows.push({
      key,
      label: FACT_LABELS[key],
      value,
      wide: key === "fileName",
    })
  }
  return rows
}

const FACT_LABELS: Record<BookFactField, string> = {
  fileSize: "文件大小",
  pageCount: "页数",
  publisher: "出版社",
  language: "语言",
  publishedAt: "出版时间",
  isbn: "ISBN",
  series: "系列",
  seriesIndex: "系列序号",
  completion: "最近完成",
  fileName: "文件名",
}

function validISBN(raw: string | null | undefined): string | null {
  const isbn = raw?.trim().replace(/^(?:urn:)?isbn(?:-1[03])?:\s*/i, "").replace(/[\s-]/g, "").toUpperCase()
  if (!isbn) return null
  if (/^\d{9}[\dX]$/.test(isbn)) {
    const sum = [...isbn].reduce((total, digit, index) => total + (digit === "X" ? 10 : Number(digit)) * (10 - index), 0)
    return sum % 11 === 0 ? isbn : null
  }
  if (/^97[89]\d{10}$/.test(isbn)) {
    const sum = [...isbn].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0)
    return sum % 10 === 0 ? isbn : null
  }
  return null
}

const detailClock = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" })

export function formatBookDateTime(iso: string): string {
  const date = new Date(iso)
  return Number.isFinite(date.getTime()) ? detailClock.format(date) : iso
}

function completionFact(completion: NonNullable<BookDetail["readingActivity"]>["lastCompletion"] | undefined) {
  if (!completion) return null
  const source = { legacy: "旧进度时间", manual: "手动标记", progress: "自然读完" }[completion.source]
  return `${formatBookDateTime(completion.at)}（${source}）`
}
