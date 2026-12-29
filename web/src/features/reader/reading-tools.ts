import { ApiError, apiGet, apiPost, apiPut, isRecord } from "@/lib/api"

import { parseReaderLocation, type ReaderLocation } from "./types"

export interface PdfAnnotationRect {
  page: number
  left: number
  bottom: number
  right: number
  top: number
}

export interface ReaderSelection {
  location: ReaderLocation
  rects: PdfAnnotationRect[]
  quote: string
  left: number
  top: number
  sectionPath?: number[]
  sectionTitles?: string[]
}

export const markColors = { yellow: "黄色", green: "绿色", blue: "蓝色", pink: "粉色" } as const
export type MarkColor = keyof typeof markColors
export const colorOptions = Object.keys(markColors) as MarkColor[]

export interface ReaderAnnotation extends Omit<ReaderSelection, "left" | "top"> {
  id: number
  bookId: string
  bookTitle: string
  fileVersion: string
  available: boolean
  color?: MarkColor
  highlighted: boolean
  saved: boolean
  note?: string
}

export type AnnotationField = "highlighted" | "saved"

export interface ReaderAnnotationPage {
  items: ReaderAnnotation[]
  next: number | null
  books: { id: string; title: string }[]
}

export interface ReadingSection {
  page: number
  titles: string[]
}

export interface ReadingCoverageSample {
  total: number
  ranges: [number, number][]
  sections?: ReadingSection[]
}

export interface ReadingCoverage extends ReadingCoverageSample {
  fileVersion: string
  sections: ReadingSection[]
}

export interface EpubSearchMatch {
  chapter: string
  snippet: string
  location: ReaderLocation
}

function path(bookId: string, tail: string): string {
  return `/api/v1/books/${encodeURIComponent(bookId)}/${tail}`
}

export function invalidReadingResponse(): never {
  throw new ApiError(0, "protocol_error", "服务器返回的阅读数据无效。", "", {})
}

export function parseAnnotation(data: unknown): ReaderAnnotation {
  if (!isRecord(data) || !Number.isSafeInteger(data.id) || typeof data.id !== "number"
    || typeof data.bookId !== "string" || typeof data.bookTitle !== "string" || typeof data.fileVersion !== "string"
    || typeof data.available !== "boolean" || typeof data.quote !== "string"
    || typeof data.highlighted !== "boolean" || typeof data.saved !== "boolean") invalidReadingResponse()
  const rects: PdfAnnotationRect[] = []
  if (Array.isArray(data.rects)) {
    for (const rect of data.rects) {
      if (!isRecord(rect) || typeof rect.page !== "number" || typeof rect.left !== "number"
        || typeof rect.bottom !== "number" || typeof rect.right !== "number" || typeof rect.top !== "number") invalidReadingResponse()
      rects.push({ page: rect.page, left: rect.left, bottom: rect.bottom, right: rect.right, top: rect.top })
    }
  }
  return {
    id: data.id, bookId: data.bookId, bookTitle: data.bookTitle,
    fileVersion: data.fileVersion, available: data.available, quote: data.quote,
    color: colorOptions.find(color => data.color === color) ?? "yellow",
    highlighted: data.highlighted, saved: data.saved, rects,
    note: typeof data.note === "string" ? data.note : undefined,
    sectionTitles: Array.isArray(data.sectionTitles) && data.sectionTitles.every(title => typeof title === "string")
      ? data.sectionTitles as string[] : undefined,
    location: parseReaderLocation(data.locatorType, data.locatorPayload, null),
  }
}

function parseAnnotationPage(data: unknown): ReaderAnnotationPage {
  if (!isRecord(data) || !Array.isArray(data.items)) invalidReadingResponse()
  const books: ReaderAnnotationPage["books"] = []
  if (Array.isArray(data.books)) {
    for (const book of data.books) {
      if (!isRecord(book) || typeof book.id !== "string" || typeof book.title !== "string") invalidReadingResponse()
      books.push({ id: book.id, title: book.title })
    }
  }
  return { items: data.items.map(parseAnnotation), next: typeof data.next === "number" ? data.next : null, books }
}

export const annotationKey = (bookId: string) => ["reader-annotations", bookId] as const
export const excerptKey = ["reader-excerpts"] as const
export const readingEntriesKey = ["reader-reading-entries"] as const
export const coverageKey = (bookId: string) => ["reader-coverage", bookId] as const

export async function getAnnotations(bookId: string, before?: number, signal?: AbortSignal, scope?: { page: number } | { spineIndex: number } | { id: number }) {
  const url = path(bookId, "annotations")
  const query = new URLSearchParams()
  if (before) query.set("before", String(before))
  if (scope) for (const [key, value] of Object.entries(scope)) query.set(key, String(value))
  return parseAnnotationPage(await apiGet<unknown>(query.size ? `${url}?${query}` : url, signal))
}

export async function getExcerpts(bookId: string, before?: number, signal?: AbortSignal) {
  const query = new URLSearchParams()
  if (bookId) query.set("bookId", bookId)
  if (before) query.set("before", String(before))
  return parseAnnotationPage(await apiGet<unknown>(`/api/v1/excerpts?${query}`, signal))
}

export async function setSelectionAnnotation(
  bookId: string, fileVersion: string, input: Omit<ReaderSelection, "left" | "top">, field: AnnotationField, value: boolean, color?: MarkColor,
) {
  return writeSelection(bookId, fileVersion, input, { field, value, color })
}

export function setSelectionNote(bookId: string, fileVersion: string, input: ReaderSelection, note: string) {
  return writeSelection(bookId, fileVersion, input, { note })
}

async function writeSelection(
  bookId: string, fileVersion: string, input: Omit<ReaderSelection, "left" | "top">,
  change: { field: AnnotationField; value: boolean; color?: MarkColor } | { note: string },
) {
  const data = await apiPut<unknown>(path(bookId, "annotations"), {
    fileVersion,
    locatorType: input.location.locatorType,
    locatorPayload: input.location.locatorPayload,
    rects: input.rects,
    quote: input.quote,
    sectionPath: input.sectionPath,
    sectionTitles: input.location.locatorType === "pdf-page" ? input.sectionTitles : undefined,
    ...change,
  })
  return data === null ? null : parseAnnotation(data)
}

export async function setAnnotationState(item: ReaderAnnotation, field: AnnotationField, value: boolean, color?: MarkColor) {
  const data = await apiPut<unknown>(path(item.bookId, `annotations/${item.id}`), { field, value, color })
  return data === null ? null : parseAnnotation(data)
}

export async function setAnnotationNote(item: ReaderAnnotation, note: string) {
  const data = await apiPut<unknown>(path(item.bookId, `annotations/${item.id}`), { note })
  return data === null ? null : parseAnnotation(data)
}

export function sameSelection(selection: ReaderSelection, item: ReaderAnnotation): boolean {
  if (selection.location.locatorType === "comic-page" && item.location.locatorType === "comic-page") {
    return selection.location.locatorPayload.page === item.location.locatorPayload.page
  }
  if (selection.location.locatorType === "epub-cfi" && item.location.locatorType === "epub-cfi") {
    return selection.location.locatorPayload.cfi === item.location.locatorPayload.cfi
  }
  return selection.rects.length > 0 && selection.rects.length === item.rects.length &&
    selection.rects.every((r, i) => {
      const saved = item.rects[i]
      return r.page === saved.page && Math.abs(r.left - saved.left) < 0.05 &&
        Math.abs(r.right - saved.right) < 0.05 && Math.abs(r.top - saved.top) < 0.05 &&
        Math.abs(r.bottom - saved.bottom) < 0.05
    })
}

export async function translateSelection(bookId: string, text: string, to: "en" | "zh-Hans", signal: AbortSignal) {
  const data = await apiPost<unknown>("/api/v1/translate", { bookId, text, to }, signal)
  if (!isRecord(data) || typeof data.text !== "string") invalidReadingResponse()
  return data.text
}

export function getReadingCoverage(bookId: string, signal?: AbortSignal) {
  return apiGet<ReadingCoverage>(path(bookId, "reading-coverage"), signal)
}

export function saveReadingCoverage(bookId: string, fileVersion: string, input: ReadingCoverageSample) {
  return apiPut<ReadingCoverage>(path(bookId, "reading-coverage"), { fileVersion, ...input })
}
