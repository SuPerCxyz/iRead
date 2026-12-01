import { queryOptions } from "@tanstack/react-query"

import { authorizedBookFetch } from "@/features/offline/access"
import { ApiError, apiGet, apiPost, isRecord } from "@/lib/api"

import { BOOKS_ENDPOINT } from "./api"
import { libraryQueryKeys } from "./query-keys"
import { isDocumentFormat, type BookDetail } from "./types"

const SHA256 = /^[0-9a-f]{64}$/

interface DocumentContent {
  bookId: string
  fileVersion: string
  indexVersion: number
  contentHref: string
}

export interface OfficePreview extends DocumentContent {
  kind: "pdf"
  previewVersion: string
  byteSize: number
  pageCount: number
}

export type TextPreview = DocumentContent & { kind: "markdown" | "text" }
export type DocumentPreview = OfficePreview | TextPreview

export function documentPreviewPath(bookId: string): string {
  return `/books/${encodeURIComponent(bookId)}/preview`
}

function previewApiPath(bookId: string): string {
  return `${BOOKS_ENDPOINT}/${encodeURIComponent(bookId)}`
}

function protocolError(): ApiError {
  return new ApiError(0, "protocol_error", "服务器返回的文档预览信息无效。", "", {})
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

async function fetchDocumentPreview(bookId: string, signal: AbortSignal): Promise<DocumentPreview> {
  const bookPath = previewApiPath(bookId)
  const data = await apiGet<unknown>(`${bookPath}/document-preview`, signal)
  if (!isRecord(data) || data.bookId !== bookId || !isDocumentFormat(data.format) ||
      typeof data.fileVersion !== "string" || !SHA256.test(data.fileVersion) || !isPositiveInteger(data.indexVersion)) {
    throw protocolError()
  }
  const href = `${bookPath}/versions/${data.fileVersion}/document-preview`
  const base = { bookId, fileVersion: data.fileVersion, indexVersion: data.indexVersion }
  if (data.kind === "pdf" && data.format !== "md" && data.format !== "txt") {
    const { previewVersion, byteSize, pageCount } = data
    if (typeof previewVersion !== "string" || !SHA256.test(previewVersion) ||
        !isPositiveInteger(byteSize) || !isPositiveInteger(pageCount) ||
        data.contentHref !== `${href}?previewVersion=${previewVersion}`) {
      throw protocolError()
    }
    return { ...base, kind: "pdf", contentHref: data.contentHref, previewVersion, byteSize, pageCount }
  }
  if (((data.kind === "markdown" && data.format === "md") || (data.kind === "text" && data.format === "txt")) &&
      data.contentHref === href) {
    return { ...base, kind: data.kind, contentHref: href }
  }
  throw protocolError()
}

export function documentPreviewQuery(book: BookDetail | undefined) {
  const bookId = book?.bookId ?? ""
  return queryOptions({
    queryKey: [...libraryQueryKeys.book(bookId), "document-preview", book?.status, book?.metadata?.indexVersion],
    queryFn: ({ signal }) => fetchDocumentPreview(bookId, signal),
    enabled: isDocumentFormat(book?.format),
    networkMode: "always",
    refetchOnMount: "always",
    retry: false,
  })
}

export async function fetchDocumentText(preview: TextPreview, signal: AbortSignal): Promise<string> {
  let response: Response
  try {
    response = await authorizedBookFetch(preview.contentHref, { signal, cache: "no-store", credentials: "same-origin" })
  } catch (error) {
    if (signal.aborted) throw error
    throw new ApiError(0, "network_error", "无法连接服务，请恢复连接后重试。", "", {})
  }
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null)
    const error = isRecord(data) && isRecord(data.error) ? data.error : null
    throw new ApiError(response.status, typeof error?.code === "string" ? error.code : "http_error",
      typeof error?.message === "string" ? error.message : "无法打开文档内容。", "", {})
  }
  if (!response.headers.get("Content-Type")?.startsWith("text/plain")) throw protocolError()
  return response.text()
}

export async function regenerateDocumentPreview(bookId: string): Promise<void> {
  await apiPost(`${previewApiPath(bookId)}/reindex`, {})
}
