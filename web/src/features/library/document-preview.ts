import { queryOptions } from "@tanstack/react-query"

import { resourceKeyId, type ResourceKey } from "@/features/reader/cache/resource-key"
import type { ReaderCacheRuntime } from "@/features/reader/session/reader-cache-runtime"
import type { ResourcePriority } from "@/features/reader/session/resource-scheduler"
import { ApiError, apiGet, apiPost, isRecord } from "@/lib/api"

import { isDocumentPosition, type DocumentPosition } from "./document-position"
import { BOOKS_ENDPOINT } from "./api"
import { libraryQueryKeys } from "./query-keys"
import { isDocumentFormat, type BookDetail } from "./types"

const SHA256 = /^[0-9a-f]{64}$/

interface DocumentContent {
  revision: number
  position: DocumentPosition | null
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

export async function fetchDocumentPreview(bookId: string, signal: AbortSignal): Promise<DocumentPreview> {
  const bookPath = previewApiPath(bookId)
  const data = await apiGet<unknown>(`${bookPath}/document-preview`, signal)
  if (!isRecord(data) || data.bookId !== bookId || !isDocumentFormat(data.format) ||
      typeof data.fileVersion !== "string" || !SHA256.test(data.fileVersion) || !isPositiveInteger(data.indexVersion)) {
    throw protocolError()
  }
  const href = `${bookPath}/versions/${data.fileVersion}/document-preview`
  const { revision = 0, position = null } = data
  if ((revision !== 0 && !isPositiveInteger(revision)) || (position !== null &&
      (!isDocumentPosition(position) || (data.kind === "pdf") !== (position.kind === "page")))) throw protocolError()
  const base = { bookId, revision, position, fileVersion: data.fileVersion, indexVersion: data.indexVersion }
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

export interface DocumentTextWindow {
  chunk: number
  chunks: number
  lines: number
  firstLine: number
  lastLine: number
  content: string
}

export type DocumentTextTarget = { mode: "line" | "chunk"; number: number }

function textWindowKey(preview: TextPreview, target: DocumentTextTarget): ResourceKey {
  return {
    bookId: preview.bookId, fileVersion: preview.fileVersion, kind: "document-window",
    resourceId: `${target.mode}:${target.number}`, derivation: "text-window-v1",
  }
}

function documentPart(preview: TextPreview, value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value.identity) || value.identity.bookId !== preview.bookId ||
      value.identity.fileVersion !== preview.fileVersion || value.identity.kind !== preview.kind) throw protocolError()
  return value
}

function parseTextWindow(preview: TextPreview, raw: unknown): DocumentTextWindow {
  const { chunk, chunks, lines, firstLine, lastLine, content } = documentPart(preview, raw)
  if (!isPositiveInteger(chunks) || typeof chunk !== "number" || !Number.isSafeInteger(chunk) || chunk < 0 || chunk >= chunks ||
      typeof lines !== "number" || !Number.isSafeInteger(lines) || lines < 0 ||
      typeof firstLine !== "number" || !Number.isSafeInteger(firstLine) || firstLine < (lines ? 1 : 0) ||
      typeof lastLine !== "number" || !Number.isSafeInteger(lastLine) || lastLine < firstLine || lastLine > lines ||
      typeof content !== "string" || new TextEncoder().encode(content).length > 16_384) throw protocolError()
  return { chunk, chunks, lines, firstLine, lastLine, content }
}

export function fetchDocumentTextWindow(preview: TextPreview, cache: ReaderCacheRuntime, target: DocumentTextTarget, signal: AbortSignal,
  priority: ResourcePriority = "critical"): Promise<DocumentTextWindow> {
  const key = textWindowKey(preview, target)
  const id = resourceKeyId(key)
  return cache.scheduler.request(key, async jobSignal => {
    const memory = cache.memory.get(id)?.value
    const stored = target.mode === "chunk" && typeof memory !== "string" ? await cache.persistent.readResource(key).catch(() => null) : null
    jobSignal.throwIfAborted()
    if (typeof memory === "string" || stored !== null) {
      try {
        const json = typeof memory === "string" ? memory : await stored!.blob.text()
        const found = parseTextWindow(preview, JSON.parse(json) as unknown)
        cache.scheduler.recordCacheHit(key, stored ? "L3" : "L1")
        if (stored) cache.memory.set(id, json, { mediaType: "application/json" })
        return found
      } catch {
        cache.memory.delete(id)
      }
    }
    const generation = await cache.persistent.currentGeneration().catch(() => 0)
    jobSignal.throwIfAborted()
    const raw = await apiGet<unknown>(`${preview.contentHref}?${target.mode}=${target.number}`, jobSignal)
    const result = parseTextWindow(preview, raw)
    if (target.mode === "chunk" && target.number !== result.chunk) throw protocolError()
    jobSignal.throwIfAborted()
    const json = JSON.stringify(raw)
    const actualKey = textWindowKey(preview, { mode: "chunk", number: result.chunk })
    cache.memory.set(id, json, { mediaType: "application/json" })
    if (target.mode === "line") cache.memory.set(resourceKeyId(actualKey), json, { mediaType: "application/json" })
    void cache.persistent.writeResource({
      key: actualKey, blob: new Blob([json], { type: "application/json" }), mediaType: "application/json", generation,
    }).catch(() => undefined)
    return result
  }, { signal, priority })
}

export async function fetchDocumentTextExcerpt(preview: TextPreview, line: number, signal: AbortSignal): Promise<{ text: string; clipped: boolean }> {
  const result = documentPart(preview, await apiGet<unknown>(`${preview.contentHref}?excerpt=${line}`, signal))
  if (result.line !== line || typeof result.text !== "string" || result.text.length > 4000 || typeof result.clipped !== "boolean") {
    throw protocolError()
  }
  return { text: result.text, clipped: result.clipped }
}

export async function regenerateDocumentPreview(bookId: string): Promise<void> {
  await apiPost(`${previewApiPath(bookId)}/reindex`, {})
}
