import { ApiError, apiGet, apiGetEnvelope, apiPatch, apiPost, apiPut, isRecord } from "@/lib/api"
import { offlineGeneration } from "@/features/offline/generation"
import { observeOfflineBookVersion } from "@/features/offline/pack-store"

import type { LibraryShelf } from "./shelves/shelf"
import {
  parseBackgroundTask,
  parseBookDetail,
  parseBookListEnvelope,
  parseBookReadingLog,
  parsePersonalReview,
  parseRelatedBooks,
  type BackgroundTask,
  type BookDetail,
  type BookFormat,
  type BookListPage,
  type BookSort,
  type ManualBookMetadataPatch,
  type PersonalBookReview,
  type ReadingLogFilter,
} from "./types"

export const BOOKS_ENDPOINT = "/api/v1/books"
export const TASKS_ENDPOINT = "/api/v1/tasks"
export const BOOKS_PAGE_SIZE = 24

export interface BookListParams {
  tag?: string
  trash?: boolean
  q?: string
  format?: BookFormat | null
  readingState?: "unread" | "reading" | "finished" | null
  limit?: number
  cursor?: string | null
  sort?: BookSort
  /** 书库选择包含手动书架、智能书架、系列和收藏。 */
  shelf?: LibraryShelf | null
  collection?: string | null
  scope?: string | null
  series?: string | null
}

function appendShelfParams(
  search: URLSearchParams,
  params: BookListParams,
): void {
  const shelf = params.shelf ?? null
  if (shelf?.kind === "collection") {
    search.set("collection", shelf.collectionId)
  } else if (shelf?.kind === "system") {
    search.set("scope", shelf.key)
  } else if (shelf?.kind === "series") {
    search.set("series", shelf.name)
  } else if (shelf?.kind === "favorites") {
    search.set("favorites", "true")
  }
  if (params.collection !== null && params.collection !== undefined) {
    search.set("collection", params.collection)
  }
  if (params.scope !== null && params.scope !== undefined) {
    search.set("scope", params.scope)
  }
  if (params.series !== null && params.series !== undefined) {
    search.set("series", params.series)
  }
}

export async function fetchBookListPage(
  params: BookListParams = {},
  signal?: AbortSignal,
): Promise<BookListPage> {
  const search = new URLSearchParams()
  search.set("limit", String(params.limit ?? BOOKS_PAGE_SIZE))
  if (params.tag) search.set("tag", params.tag)
  if (params.trash) search.set("trash", "true")
  const q = params.q?.trim() ?? ""
  if (q.length > 0) {
    search.set("q", q)
  }
  if (params.format !== null && params.format !== undefined) {
    search.set("format", params.format)
  }
  if (
    params.readingState !== null &&
    params.readingState !== undefined
  ) {
    search.set("readingState", params.readingState)
  }
  if (params.cursor !== null && params.cursor !== undefined) {
    search.set("cursor", params.cursor)
  }
  if (params.sort !== undefined && params.sort !== "recent-added") {
    search.set("sort", params.sort)
  }
  appendShelfParams(search, params)

  const envelope = await apiGetEnvelope<unknown>(`${BOOKS_ENDPOINT}?${search.toString()}`, signal)
  return parseBookListEnvelope(envelope)
}

export async function fetchBookDetail(
  bookId: string,
  signal?: AbortSignal,
): Promise<BookDetail> {
  const generation = offlineGeneration()
  const startedAt = Date.now()
  const observe = (version: string | null) => {
    if (generation) void observeOfflineBookVersion(bookId, version, generation, startedAt).catch(() => undefined)
  }
  try {
    const data = await apiGet<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}`, signal)
    const book = parseBookDetail(data)
    observe(book.fileVersion)
    return book
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) observe(null)
    throw error
  }
}

export async function updatePersonalBookReview(bookId: string, fields: Partial<PersonalBookReview>) {
  return parsePersonalReview(await apiPatch<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/review`, fields))
}

export async function fetchBookReadingLog(bookId: string, cursor: string | null, filter: ReadingLogFilter, signal?: AbortSignal) {
  const params = new URLSearchParams({ tz: "Asia/Shanghai", sort: filter.sort })
  if (filter.from) params.set("from", filter.from)
  if (filter.to) params.set("to", filter.to)
  if (cursor !== null) params.set("cursor", cursor)
  const query = params.size > 0 ? `?${params}` : ""
  return parseBookReadingLog(await apiGet<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/reading-log${query}`, signal))
}

export async function fetchRelatedBooks(bookId: string, signal?: AbortSignal) {
  return parseRelatedBooks(await apiGet<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/related`, signal))
}

export async function updateBookTitle(
  bookId: string,
  title: string,
  signal?: AbortSignal,
): Promise<BookDetail> {
  const data = await apiPatch<unknown>(
    `${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}`,
    { title },
    signal,
  )
  return parseBookDetail(data)
}

export async function setBookFavorite(bookId: string, favorite: boolean): Promise<boolean> {
  const data = await apiPut<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/favorite`, { favorite })
  if (!isRecord(data) || data.bookId !== bookId || typeof data.favorite !== "boolean") {
    throw new ApiError(0, "protocol_error", "服务器返回的收藏状态无效。", "", {})
  }
  return data.favorite
}

export async function setBookCompletion(bookId: string, manualFinished: boolean) {
  const data = await apiPut<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/completion`, { manualFinished })
  if (!isRecord(data) || typeof data.finished !== "boolean" || typeof data.manualFinished !== "boolean") {
    throw new ApiError(0, "protocol_error", "服务器返回的读完状态无效。", "", {})
  }
  return { finished: data.finished, manualFinished: data.manualFinished }
}

export function bookDownloadUrl(bookId: string): string {
  return `${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/download`
}

export interface BookCoverCandidate {
  url: string
  source: string
}

export interface BookMetadataRefreshResult {
  filledFields: string[]
  coverFilled: boolean
  coverCandidate: BookCoverCandidate | null
  failedSources: string[]
  candidateCount: number
}

export async function refreshBookMetadata(bookId: string, signal?: AbortSignal): Promise<BookMetadataRefreshResult> {
  const data = await apiPost<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/metadata/refresh`, undefined, signal)
  const rawCandidate = isRecord(data) ? (data.coverCandidate ?? null) : null
  let coverCandidate: BookCoverCandidate | null = null
  if (rawCandidate !== null) {
    if (!isRecord(rawCandidate) ||
      typeof rawCandidate.url !== "string" || typeof rawCandidate.source !== "string") {
      throw new ApiError(0, "protocol_error", "服务器返回的候选封面无效。", "", {})
    }
    coverCandidate = { url: rawCandidate.url, source: rawCandidate.source }
  }
  if (!isRecord(data) || data.bookId !== bookId ||
    !Array.isArray(data.filledFields) || !data.filledFields.every((field) => typeof field === "string") ||
    typeof data.coverFilled !== "boolean" ||
    !Array.isArray(data.failedSources) || !data.failedSources.every((source) => typeof source === "string") ||
    typeof data.candidateCount !== "number" || !Number.isInteger(data.candidateCount) || data.candidateCount < 0) {
    throw new ApiError(0, "protocol_error", "服务器返回的元数据刷新结果无效。", "", {})
  }
  return {
    filledFields: data.filledFields,
    coverFilled: data.coverFilled,
    coverCandidate,
    failedSources: data.failedSources,
    candidateCount: data.candidateCount,
  }
}

/** 用户确认后显式替换封面；source 仅用于记录来源。 */
export async function replaceBookCover(bookId: string, candidate: BookCoverCandidate): Promise<void> {
  const data = await apiPost<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/metadata/apply`, {
    source: candidate.source,
    coverUrl: candidate.url,
    replaceCover: true,
  })
  if (!isRecord(data) || data.bookId !== bookId || data.coverFilled !== true) {
    throw new ApiError(0, "protocol_error", "服务器返回的封面替换结果无效。", "", {})
  }
}

export async function updateManualBookMetadata(bookId: string, fields: ManualBookMetadataPatch): Promise<void> {
  const data = await apiPatch<unknown>(`${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}/metadata/manual`, fields)
  const keys = Object.keys(fields)
  const updatedFields = isRecord(data) && data.bookId === bookId ? data.updatedFields : null
  if (!Array.isArray(updatedFields) || updatedFields.length !== keys.length || keys.some((key) => !updatedFields.includes(key))) {
    throw new ApiError(0, "protocol_error", "服务器返回的元数据保存结果无效。", "", {})
  }
}

export async function fetchBackgroundTask(
  taskId: string,
  signal?: AbortSignal,
): Promise<BackgroundTask> {
  const data = await apiGet<unknown>(
    `${TASKS_ENDPOINT}/${encodeURIComponent(taskId)}`,
    signal,
  )
  return parseBackgroundTask(data)
}

export async function cancelBackgroundTask(
  task: BackgroundTask,
): Promise<BackgroundTask> {
  const data = await apiPost<unknown>(
    `${TASKS_ENDPOINT}/${encodeURIComponent(task.taskId)}/cancel`,
    { baseRevision: task.revision },
  )
  return parseBackgroundTask(data)
}

export async function retryBackgroundTask(
  task: BackgroundTask,
): Promise<BackgroundTask> {
  const data = await apiPost<unknown>(
    `${TASKS_ENDPOINT}/${encodeURIComponent(task.taskId)}/retry`,
    { baseRevision: task.revision },
  )
  return parseBackgroundTask(data)
}
