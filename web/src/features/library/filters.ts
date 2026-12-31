import { bookFormatForExtension, FORMAT_LABELS, type BookFormat } from "./formats"
import type { BookSort } from "./types"
import {
  parseShelfParam,
  shelfParamValue,
  type LibraryShelf,
} from "./shelves/shelf"

export const LIBRARY_READING_STATES = [
  "unread",
  "reading",
  "finished",
] as const
export type LibraryReadingState = (typeof LIBRARY_READING_STATES)[number]

export const LIBRARY_SORTS = [
  "recent-added",
  "recent-read",
  "title",
  "updated",
] as const

export const DEFAULT_LIBRARY_LIMIT = 48
export const MAX_LIBRARY_LIMIT = 100

export interface LibraryFilters {
  tag?: string
  q: string
  format: BookFormat | null
  readingState: LibraryReadingState | null
  sort: BookSort
  shelf: LibraryShelf | null
  cursor: string | null
  limit: number
}

export const DEFAULT_LIBRARY_FILTERS: LibraryFilters = {
  q: "",
  format: null,
  readingState: null,
  sort: "recent-added",
  shelf: null,
  cursor: null,
  limit: DEFAULT_LIBRARY_LIMIT,
}

export const LIBRARY_FORMAT_LABELS = FORMAT_LABELS

export const LIBRARY_READING_STATE_LABELS: Record<
  LibraryReadingState,
  string
> = {
  unread: "未读",
  reading: "在读",
  finished: "已读完",
}

export const LIBRARY_SORT_LABELS: Record<BookSort, string> = {
  "recent-added": "最近添加",
  "recent-read": "最近阅读",
  title: "标题",
  updated: "最近更新",
}

function firstValue(params: URLSearchParams, key: string): string | null {
  const value = params.get(key)
  if (value === null) {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseLimit(params: URLSearchParams): number {
  const raw = firstValue(params, "limit")
  if (raw === null || !/^[0-9]+$/.test(raw)) {
    return DEFAULT_LIBRARY_LIMIT
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIBRARY_LIMIT) {
    return DEFAULT_LIBRARY_LIMIT
  }
  return value
}

export function parseLibraryFilters(
  params: URLSearchParams,
): LibraryFilters {
  const format = firstValue(params, "format")
  const readingState = firstValue(params, "readingState")
  const sort = firstValue(params, "sort")
  const q = params.get("q")?.trim() ?? ""
  const shelf =
    parseShelfParam(params.get("shelf")) ??
    legacyShelfParam(params)

  return {
    q,
    ...(firstValue(params, "tag") ? { tag: firstValue(params, "tag")! } : {}),
    format: bookFormatForExtension(format),
    readingState: (
      LIBRARY_READING_STATES as readonly string[]
    ).includes(readingState ?? "")
      ? (readingState as LibraryReadingState)
      : null,
    sort: (LIBRARY_SORTS as readonly string[]).includes(sort ?? "")
      ? (sort as BookSort)
      : "recent-added",
    shelf,
    cursor: firstValue(params, "cursor"),
    limit: parseLimit(params),
  }
}

/** 兼容首页旧链接 `?scope=` 与手工分享的 `?collection=` / `?series=`。 */
function legacyShelfParam(params: URLSearchParams): LibraryShelf | null {
  const scope = firstValue(params, "scope")
  if (scope !== null) {
    const shelf = parseShelfParam(`system:${scope}`)
    if (shelf !== null) {
      return shelf
    }
  }
  const collection = firstValue(params, "collection")
  if (collection !== null) {
    const shelf = parseShelfParam(`collection:${collection}`)
    if (shelf !== null) {
      return shelf
    }
  }
  const series = firstValue(params, "series")
  if (series !== null) {
    return parseShelfParam(`series:${series}`)
  }
  return null
}

export function buildLibrarySearchParams(  filters: LibraryFilters,
  options: { includeCursor?: boolean } = {},
): URLSearchParams {
  const params = new URLSearchParams()
  if (filters.tag) params.set("tag", filters.tag)
  const q = filters.q.trim()
  if (q.length > 0) {
    params.set("q", q)
  }
  if (filters.format !== null) {
    params.set("format", filters.format)
  }
  if (filters.readingState !== null) {
    params.set("readingState", filters.readingState)
  }
  if (filters.sort !== "recent-added") {
    params.set("sort", filters.sort)
  }
  if (filters.shelf !== null) {
    params.set("shelf", shelfParamValue(filters.shelf))
  }
  if (filters.limit !== DEFAULT_LIBRARY_LIMIT) {
    params.set("limit", String(filters.limit))
  }
  if (options.includeCursor && filters.cursor !== null) {
    params.set("cursor", filters.cursor)
  }
  return params
}

/** 子页返回书库时只保留筛选条件，不携带 manage/scope/downloaded 等子页状态。 */
export function libraryReturnPath(search: string | URLSearchParams): string {
  const params = typeof search === "string" ? new URLSearchParams(search) : search
  const query = buildLibrarySearchParams(parseLibraryFilters(params)).toString()
  return "/library" + (query.length > 0 ? `?${query}` : "")
}

export function libraryFiltersKey(filters: LibraryFilters): string {
  return [
    filters.q,
    filters.tag ?? "",
    filters.format ?? "",
    filters.readingState ?? "",
    filters.sort,
    filters.shelf === null ? "" : shelfParamValue(filters.shelf),
    String(filters.limit),
    filters.cursor ?? "",
  ].join("\u0000")
}

export function hasNarrowingFilters(filters: LibraryFilters): boolean {
  return (
    !!filters.tag || filters.q.length > 0 ||
    filters.format !== null ||
    filters.readingState !== null
  )
}

export function hasActiveFilters(filters: LibraryFilters): boolean {
  return hasNarrowingFilters(filters) || filters.sort !== "recent-added"
}

export function activeFilterCount(filters: LibraryFilters): number {
  let count = filters.tag ? 1 : 0
  if (filters.q.length > 0) {
    count += 1
  }
  if (filters.format !== null) {
    count += 1
  }
  if (filters.readingState !== null) {
    count += 1
  }
  if (filters.sort !== "recent-added") {
    count += 1
  }
  return count
}

export interface LibraryFilterSummaryItem {
  key: "tag" | "q" | "format" | "readingState" | "sort"
  label: string
}

export function libraryFilterSummary(
  filters: LibraryFilters,
): LibraryFilterSummaryItem[] {
  const items: LibraryFilterSummaryItem[] = []
  if (filters.tag) items.push({ key: "tag", label: "标签 " + filters.tag })
  if (filters.q.length > 0) {
    items.push({ key: "q", label: `搜索：${filters.q}` })
  }
  if (filters.format !== null) {
    items.push({
      key: "format",
      label: `格式：${LIBRARY_FORMAT_LABELS[filters.format]}`,
    })
  }
  if (filters.readingState !== null) {
    items.push({
      key: "readingState",
      label: `状态：${LIBRARY_READING_STATE_LABELS[filters.readingState]}`,
    })
  }
  if (filters.sort !== "recent-added") {
    items.push({
      key: "sort",
      label: `排序：${LIBRARY_SORT_LABELS[filters.sort]}`,
    })
  }
  return items
}
