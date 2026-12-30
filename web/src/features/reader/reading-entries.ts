import { useInfiniteQuery } from "@tanstack/react-query"

import { apiGet, apiPut, isRecord } from "@/lib/api"

import type { PdfChapterTarget } from "./pdf"
import { invalidReadingResponse, markColors, parseAnnotation, readingEntriesKey, type ReaderAnnotation } from "./reading-tools"
import { parseReaderLocation, type EpubAnchorLocatorPayload } from "./types"

type ChapterTarget = {
  source: "epub-toc"
  path: number[]
} | {
  source: "pdf-outline"
  path: number[]
  titles: string[]
  locator: PdfChapterTarget
}

type FavoriteDetails = {
  id: number
  bookId: string
  bookTitle: string
  fileVersion: string
  available: boolean
  saved: boolean
  note?: string
  titles: string[]
}

export type ChapterFavorite = FavoriteDetails & { path: number[] } & (
  { source: "epub-toc"; locator: EpubAnchorLocatorPayload } |
  { source: "pdf-outline"; locator: PdfChapterTarget }
)

export type ChapterFavoriteTarget = ChapterTarget

export type ReadingEntry = { createdAt?: string } & ({ kind: "selection"; selection: ReaderAnnotation } | { kind: "chapter"; chapter: ChapterFavorite })

export const entryTypes = { highlight: "划线", note: "笔记", saved: "收藏", chapter: "章节" }
export interface EntryFilter { type: string; color: string }
export interface ReadingEntryPage {
  counts?: { total?: number; highlighted: number; notes: number; saved: number }
  items: ReadingEntry[]
  next: string | null
  books: { id: string; title: string }[]
}

export const chapterFavoritesKey = (bookId: string) => ["reader-chapter-favorites", bookId] as const

export function chapterNodeKey(target: Pick<ChapterTarget, "source" | "path">): string {
  return `${target.source}:${target.path.join(".")}`
}

function chapterPath(bookId: string, id?: number) {
  const base = `/api/v1/books/${encodeURIComponent(bookId)}/chapter-favorites`
  return id === undefined ? base : `${base}/${id}`
}

function readId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function readChapterNode(data: unknown): Pick<ChapterTarget, "source" | "path"> & { id: number } {
  if (!isRecord(data) || (data.source !== "epub-toc" && data.source !== "pdf-outline") || !readId(data.id)
    || !Array.isArray(data.path) || !data.path.length || !data.path.every(index => typeof index === "number" && Number.isSafeInteger(index) && index >= 0)) {
    invalidReadingResponse()
  }
  return { id: data.id, source: data.source, path: data.path as number[] }
}

function readPdfTarget(data: unknown): PdfChapterTarget {
  if (!isRecord(data) || !readId(data.page)) invalidReadingResponse()
  const coordinate = (value: unknown): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== "number" || !Number.isFinite(value)) invalidReadingResponse()
    return value
  }
  return { page: data.page, left: coordinate(data.left), top: coordinate(data.top) }
}

function readChapter(data: unknown): ChapterFavorite {
  if (!isRecord(data) || typeof data.bookId !== "string" || typeof data.bookTitle !== "string" ||
    typeof data.fileVersion !== "string" || typeof data.available !== "boolean" || typeof data.saved !== "boolean" ||
    !Array.isArray(data.titles) || !data.titles.every(title => typeof title === "string")) invalidReadingResponse()
  const node = readChapterNode(data)
  const shared = { id: node.id, path: node.path, bookId: data.bookId, bookTitle: data.bookTitle,
    fileVersion: data.fileVersion, available: data.available, saved: data.saved, titles: data.titles as string[],
    note: typeof data.note === "string" ? data.note : undefined }
  if (node.source === "pdf-outline") {
    return { ...shared, source: node.source, locator: readPdfTarget(data.locator) }
  }
  const location = parseReaderLocation("epub-anchor", data.locator, null)
  if (location.locatorType !== "epub-anchor") invalidReadingResponse()
  return { ...shared, source: node.source, locator: location.locatorPayload }
}

export interface ChapterRecord {
  target: ChapterTarget
  title: string
  id: number
  saved: boolean
  note: string
}

function chapterRecord(chapter: ChapterFavorite): ChapterRecord {
  const { source, path, titles, id, saved, note } = chapter
  const target: ChapterTarget = source === "epub-toc" ? { source, path } : { source, path, titles, locator: chapter.locator }
  return { target, id, saved, note: note ?? "", title: titles.join(" / ") }
}

export async function saveChapterRecord(bookId: string, fileVersion: string, record: ChapterRecord, original?: ChapterRecord | null) {
  const { target, saved, note } = record
  const expected = { id: original?.id ?? 0, saved: original?.saved ?? false, note: original?.note ?? "" }
  const data = await apiPut<unknown>(chapterPath(bookId), { ...target, fileVersion, expected, desired: { saved, note } })
  return data === null ? null : chapterRecord(readChapter(data))
}

export async function getChapterFavorites(bookId: string, signal?: AbortSignal) {
  const data = await apiGet<unknown>(chapterPath(bookId) + "?view=all", signal)
  if (!isRecord(data) || typeof data.fileVersion !== "string" || !Array.isArray(data.items)) invalidReadingResponse()
  return { fileVersion: data.fileVersion, items: data.items.map(item => chapterRecord(readChapter(item))) }
}

export async function getChapterFavorite(bookId: string, id: number, signal?: AbortSignal) {
  return readChapter(await apiGet<unknown>(chapterPath(bookId, id), signal))
}

export async function setChapterFavorite(bookId: string, fileVersion: string, target: ChapterTarget, saved: boolean) {
  const sourceTarget = target.source === "epub-toc" ? { source: target.source, path: target.path } :
    { source: target.source, path: target.path, locator: target.locator, titles: target.titles }
  const data = await apiPut<unknown>(chapterPath(bookId), { ...sourceTarget, fileVersion, saved })
  return data === null ? null : readChapter(data)
}

export async function updateChapterFavorite(item: ChapterFavorite, change: { saved: boolean } | { note: string }) {
  const data = await apiPut<unknown>(chapterPath(item.bookId, item.id), change)
  return data === null ? null : readChapter(data)
}

export async function getReadingEntries(bookId: string, all: boolean, before?: string, signal?: AbortSignal, search = "", tag = "", filter?: EntryFilter): Promise<ReadingEntryPage> {
  const query = new URLSearchParams()
  if (bookId) query.set("bookId", bookId)
  if (all) query.set("view", "all")
  if (filter?.type) query.set("type", filter.type)
  if (filter?.color) query.set("color", filter.color)
  if (tag) query.set("tag", tag)
  if (search) query.set("q", search)
  if (before) query.set("before", before)
  const data = await apiGet<unknown>(`/api/v1/reading-entries?${query}`, signal)
  if (!isRecord(data) || !Array.isArray(data.items) || (data.next !== null && typeof data.next !== "string")) invalidReadingResponse()
  const items = data.items.map((raw: unknown): ReadingEntry => {
    const createdAt = isRecord(raw) && typeof raw.createdAt === "string" && Number.isFinite(Date.parse(raw.createdAt)) ? raw.createdAt : undefined
    if (isRecord(raw) && raw.kind === "selection") return { createdAt, kind: "selection", selection: parseAnnotation(raw.selection) }
    if (isRecord(raw) && raw.kind === "chapter") return { createdAt, kind: "chapter", chapter: readChapter(raw.chapter) }
    return invalidReadingResponse()
  })
  const books = Array.isArray(data.books) ? data.books.map((raw: unknown) => {
    if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.title !== "string") invalidReadingResponse()
    return { id: raw.id, title: raw.title }
  }) : []
  const counts = data.counts
  return { items, next: data.next, books, counts: isRecord(counts) &&
    typeof counts.highlighted === "number" && typeof counts.notes === "number" && typeof counts.saved === "number"
    ? { highlighted: counts.highlighted, notes: counts.notes, saved: counts.saved,
      total: typeof counts.total === "number" && Number.isSafeInteger(counts.total) && counts.total >= 0 ? counts.total : undefined }
    : undefined }
}

export function useReadingEntries(bookId: string, all = false, search = "", tag = "", filter?: EntryFilter) {
  return useInfiniteQuery({
    queryKey: [...readingEntriesKey, bookId, all, search, tag, filter],
    queryFn: ({ pageParam, signal }) => getReadingEntries(bookId, all, pageParam ?? undefined, signal, search, tag, filter),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.next,
    networkMode: "always",
    retry: false,
  })
}

function markdownText(value: string) {
  return value.replace(/\r\n?/g, "\n").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_{}[\]#|~]/g, "\\$&")
    .replace(/^([ \t]*)([-+=])/gm, "$1\\$2").replace(/^([ \t]*\d+)\./gm, "$1\\.")
}

function markdownBlock(value: string) {
  return markdownText(value).split("\n").map(line => `> ${line}`).join("\n")
}

export function readingNotesMarkdown(bookTitle: string, entries: ReadingEntry[], concise = false): string {
  const parts = [`# ${markdownText(bookTitle).replace(/\n/g, " ")}`]
  for (const entry of entries) {
    const item = entry.kind === "chapter" ? entry.chapter : entry.selection
    const titles = entry.kind === "chapter" ? entry.chapter.titles : entry.selection.sectionTitles
    parts.push(`## ${titles?.length ? markdownText(titles.join(" / ")).replace(/\n/g, " ") : entry.kind === "chapter" ? "章节" : "选段"}`)
    if (entry.kind === "selection") {
      if (entry.selection.highlighted) parts.push(`**${markColors[entry.selection.color ?? "yellow"]}高亮**`)
      parts.push(markdownBlock(entry.selection.quote))
    }
    if (item.note) parts.push(`**笔记**\n\n${markdownBlock(item.note)}`)
    if (concise) continue
    let position: string
    if (entry.kind === "chapter") {
      const chapter = entry.chapter
      if (chapter.source === "pdf-outline") {
        const { page, left, top } = chapter.locator
        position = `第 ${page} 页${left !== undefined ? `，PDF X ${left}` : ""}${top !== undefined ? `，PDF Y ${top}` : ""}`
      } else {
        const { href, anchorId } = chapter.locator
        position = `${href}${anchorId ? `#${anchorId}` : ""}`
      }
    } else {
      const locator = entry.selection.location
      if (locator.locatorType === "pdf-page") {
        const page = locator.locatorPayload.page
        const pages = [...new Set(entry.selection.rects.map(rect => rect.page))].sort((a, b) => a - b)
        const start = entry.selection.rects.find(rect => rect.page === page)
        position = `PDF 第 ${pages.length ? pages.join("、") : page} 页${start ? `，起点 PDF X ${start.left}，PDF Y ${start.top}` : ""}`
      } else if (locator.locatorType === "comic-page") {
        position = `漫画第 ${locator.locatorPayload.page} 页`
      } else if (locator.locatorType === "epub-cfi") {
        position = `${locator.locatorPayload.href} ${locator.locatorPayload.cfi}`.trim()
      } else {
        position = "原定位不可用"
      }
    }
    parts.push(`**已保存的位置** ${markdownText(position)}${item.available ? "" : "（原件已更新，无法跳转）"}`)
  }
  return `${parts.join("\n\n")}\n`
}

/** 按稳定书籍 ID 分组，避免同名书籍合并，保留每本书内部的服务端顺序。 */
export function readingLibraryMarkdown(entries: ReadingEntry[], concise = false): string {
  const groups = new Map<string, { title: string; entries: ReadingEntry[] }>()
  for (const entry of entries) {
    const item = entry.kind === "chapter" ? entry.chapter : entry.selection
    const group = groups.get(item.bookId) ?? { title: item.bookTitle, entries: [] as ReadingEntry[] }
    group.entries.push(entry)
    groups.set(item.bookId, group)
  }
  return [...groups.values()].map(group => readingNotesMarkdown(group.title, group.entries, concise)).join("\n---\n\n")
}
