import { reflowableFormat } from "@/features/library/formats"
import { fetchBookDetail } from "@/features/library/api"
import { fetchReaderManifest, fetchReaderProgress } from "@/features/reader/shell/reader-api"
import type { ReaderManifest } from "@/features/reader/types"
import { prepareReaderAssets } from "@/pwa/reader-assets"
import { ApiError } from "@/lib/api"

import { authorizedBookFetch, offlineGeneration } from "./access"
import { checkDownloadBudget, downloadBudget } from "./budget"
import { downloadBookFonts } from "./book-fonts"
import { fontBytes, beginOfflineAttempt, listOfflineBooks, recordInspection, discardOfflineResources, publishOfflineBook, readOfflineResource, recoverOfflineDownloads, saveOfflineResource, type OfflineAttempt, type OfflineBook } from "./pack-store"

const PDF_CHUNK = 1_048_576
import { downloadTools } from "./tool-edits"

const downloadLock = "iread-offline-download-v1"

interface OfflinePart {
  id: string
  href: string
  size: number
  mediaType: string
  range?: { start: number; end: number; total: number; etag: string }
}

export interface OfflineDownloadProgress {
  pieces: number
  totalPieces: number
  bytes: number
}

function versionPath(manifest: ReaderManifest) {
  return `/api/v1/books/${encodeURIComponent(manifest.bookId)}/versions/${encodeURIComponent(manifest.fileVersion)}`
}

function pdfURL(manifest: Extract<ReaderManifest, { format: "pdf" }>) {
  const url = new URL(manifest.formatData.contentHref, window.location.origin)
  if (url.origin !== window.location.origin || url.pathname !== versionPath(manifest) + "/content" || url.search || url.hash) {
    throw new Error("PDF 的原件地址与版本不匹配")
  }
  return url.pathname
}

function inventory(manifest: ReaderManifest): OfflinePart[] {
  const base = versionPath(manifest)
  if (manifest.format === "pdf") {
    const href = pdfURL(manifest)
    const { byteSize: total, etag } = manifest.formatData
    if (!Number.isSafeInteger(total) || total <= 0 || etag !== `"${manifest.fileVersion}"`) {
      throw new Error("PDF 清单缺少可用的版本和文件大小")
    }
    return Array.from({ length: Math.ceil(total / PDF_CHUNK) }, (_, index) => {
      const start = index * PDF_CHUNK
      const end = Math.min(total, start + PDF_CHUNK) - 1
      return { id: String(index), href, size: end - start + 1, mediaType: "application/pdf", range: { start, end, total, etag } }
    })
  }

  if (manifest.format === "epub") {
    const resources = manifest.formatData.resources
    if (manifest.formatData.spine.length === 0 || manifest.formatData.spine.some(section => !Object.hasOwn(resources, section.resourceId))) {
      throw new Error("EPUB 缺少实际章节资源")
    }
    return Object.entries(resources).map(([id, resource]) => ({
      id, href: `${base}/resources/${encodeURIComponent(id)}`, size: resource.size, mediaType: resource.mediaType,
    }))
  }

  const { pages, pageCount } = manifest.formatData
  if (pages.length !== pageCount || pageCount === 0 || pages.some((page, index) => page.page !== index + 1)) {
    throw new Error("漫画清单缺少实际页面")
  }
  return pages.map(page => {
    const variant = page.availableVariants.includes("original") ? "original" : "screen"
    return { id: page.resourceId, href: `${base}/resources/${encodeURIComponent(page.resourceId)}?variant=${variant}`,
      size: variant === "original" ? page.size : 0, mediaType: page.mediaType }
  })
}

export async function inspectOfflineBook(pack: OfflineBook, signal: AbortSignal) {
  if (pack.invalidated) return false
  const parts = inventory(pack.manifest)
  let bytes = 0, valid = pack.resourceCount === parts.length
  for (const part of parts) {
    signal.throwIfAborted()
    const body = await readOfflineResource(pack, part.id)
    if (!body || (part.size > 0 && part.size !== body.size)) { valid = false; break }
    bytes += body.size
  }
  signal.throwIfAborted()
  valid = valid && bytes + fontBytes(pack.fonts) === pack.bytes
  await recordInspection(pack, !valid)
  return valid
}

async function fetchPart(part: OfflinePart, signal: AbortSignal) {
  const headers = new Headers({ Accept: part.mediaType || "*/*" })
  if (part.range) headers.set("Range", `bytes=${part.range.start}-${part.range.end}`)
  const response = await authorizedBookFetch(part.href, { credentials: "same-origin", cache: "no-store", redirect: "error",
    headers, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) })

  if (response.status === 401) throw new ApiError(401, "unauthenticated", "登录状态已失效。", "", {})
  const range = part.range
  if (response.status !== (range ? 206 : 200) || range && (
    response.headers.get("ETag") !== range.etag ||
    response.headers.get("Content-Range") !== `bytes ${range.start}-${range.end}/${range.total}`
  )) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`书籍资源未能完整下载（HTTP ${response.status}）`)
  }
  const body = await response.blob()
  if ((part.size > 0 && part.size !== body.size) || (range && !body.type.startsWith("application/pdf"))) {
    throw new Error("实际下载字节与原件清单不匹配")
  }
  return body
}

async function transferBook(attempt: OfflineAttempt, version: string | null, signal: AbortSignal,
  onProgress: (progress: OfflineDownloadProgress) => void) {
  const { id, bookId, generation } = attempt
  signal.throwIfAborted()
  const [book, manifest, progress] = await Promise.all([
    fetchBookDetail(bookId, signal), fetchReaderManifest(bookId, signal), fetchReaderProgress(bookId, signal),
  ])
  // 修复失效副本时以在线详情为准，传输和发布仍须校验同一版本。
  version ??= book.fileVersion
  if (book.fileVersion !== version || manifest.fileVersion !== version || book.bookId !== manifest.bookId ||
      (reflowableFormat(book.format) ? "epub" : book.format) !== manifest.format || !manifest.readingCapabilities.canRead) throw new Error("当前原件已变化或不可读取")
  const parts = inventory(manifest)
  if (parts.length === 0 || new Set(parts.map(part => part.id)).size !== parts.length) throw new Error("书籍资源清单有缺项或重复")
  const expected = parts.reduce((sum, part) => sum + part.size, 0)
  const limit = downloadBudget()
  if (limit) {
    const others = (await listOfflineBooks(generation)).filter(item => item.book.bookId !== bookId)
    checkDownloadBudget(limit, others.reduce((sum, item) => sum + item.bytes, 0), expected)
  }
  const capacity = await navigator.storage?.estimate?.().catch(() => null)
  if (capacity?.quota && capacity.usage !== undefined && expected > capacity.quota - capacity.usage) {
    throw new DOMException("本机剩余空间不足", "QuotaExceededError")
  }

  const fail = new AbortController()
  const transferSignal = AbortSignal.any([signal, fail.signal])
  let pieces = 0, bytes = 0, index = 0
  onProgress({ pieces, totalPieces: parts.length, bytes })
  try {
    await prepareReaderAssets(manifest.format === "pdf" || manifest.format === "epub" ? manifest.format : "comic", transferSignal)
    const workers = Array.from({ length: Math.min(3, parts.length) }, async () => {
      try {
        while (index < parts.length) {
          transferSignal.throwIfAborted()
          if (offlineGeneration() !== generation) throw new Error("本机离线访问已撤销")
          const part = parts[index++]
          const body = await fetchPart(part, transferSignal)
          transferSignal.throwIfAborted()
          await saveOfflineResource(attempt, part.id, body)
          pieces++
          bytes += body.size
          onProgress({ pieces, totalPieces: parts.length, bytes })
        }
      } catch (error) {
        fail.abort(error)
        throw error
      }
    })
    await Promise.allSettled(workers)
    transferSignal.throwIfAborted()
    // 避免最后一个资源到账后切换的原件被误标为当前版本。
    const current = await fetchBookDetail(bookId, transferSignal)
    if (current.fileVersion !== version) throw new Error("下载期间原件已变化，请重试")
    const { title, originalFileName, fileVersion, format, status, byteSize, readingCapabilities } = current
    const pack: OfflineBook = { id, generation, manifest, publishedAt: Date.now(),
      book: { bookId, title, originalFileName, fileVersion, format, status, byteSize, readingCapabilities },
      progress: progress?.fileVersion === version ? progress : null, resourceCount: parts.length, bytes }
    const snapshot = await downloadTools(pack, transferSignal)
    const files = await downloadBookFonts(pack, transferSignal)
    await publishOfflineBook(pack, transferSignal, snapshot, files)
    return pack
  } catch (error) {
    fail.abort(error)
    throw error
  }
}

export async function downloadOfflineBook(bookId: string, version: string | null, signal: AbortSignal,
  onProgress: (progress: OfflineDownloadProgress) => void) {
  const generation = offlineGeneration()
  if (!generation) throw new Error("请联网登录后准备离线下载")
  if (!navigator.serviceWorker.controller) throw new Error("离线组件尚未就绪，请重新打开页面后重试")
  const attempt: OfflineAttempt = { id: crypto.randomUUID(), bookId, generation }
  const execute = async () => {
    await beginOfflineAttempt(attempt, signal)
    try {
      return await transferBook(attempt, version, signal, onProgress)
    } catch (error) {
      await discardOfflineResources(attempt).catch(() => undefined)
      throw error
    }
  }
  if (!navigator.locks) return execute()
  return navigator.locks.request(downloadLock, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error("另一下载正在进行，稍后可重试")
    await recoverOfflineDownloads()
    return execute()
  })
}

export function offlineDownloadError(error: unknown): string {
  if (error instanceof DOMException && error.name === "QuotaExceededError") return "本机空间不足。可以移除不需要的下载后再试。"
  if (error instanceof ApiError && error.status === 401) return "登录状态已失效，请重新登录。"
  return error instanceof Error && error.message ? error.message : "下载失败，请重试。"
}

async function offlinePdf(pack: OfflineBook, request: Request) {
  if (pack.manifest.format !== "pdf") return new Response(null, { status: 404 })
  const { byteSize: length, etag } = pack.manifest.formatData
  const headers = new Headers({ "Content-Type": "application/pdf", "Accept-Ranges": "bytes", ETag: etag })
  if (request.method === "HEAD") {
    headers.set("Content-Length", String(length))
    return new Response(null, { headers })
  }
  const range = request.headers.get("Range")?.match(/^bytes=(\d+)-(\d+)$/)
  const start = Number(range?.[1]), end = Number(range?.[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= length || end >= length) {
    headers.set("Content-Range", `bytes */${length}`)
    return new Response(null, { status: 416, headers })
  }
  const bodies: Blob[] = []
  for (let index = Math.floor(start / PDF_CHUNK); index <= Math.floor(end / PDF_CHUNK); index++) {
    request.signal.throwIfAborted()
    const body = await readOfflineResource(pack, String(index))
    const offset = index * PDF_CHUNK
    if (!body || body.size !== Math.min(PDF_CHUNK, length - offset)) return new Response(null, { status: 404 })
    bodies.push(body.slice(Math.max(0, start - offset), Math.min(body.size, end + 1 - offset)))
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${length}`)
  headers.set("Content-Length", String(end - start + 1))
  return new Response(new Blob(bodies), { status: 206, headers })
}

export function offlineBookFetch(pack: OfflineBook): typeof fetch {
  const base = versionPath(pack.manifest)
  return async (input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(input, window.location.origin), init)
    request.signal.throwIfAborted()
    if (offlineGeneration() !== pack.generation) return new Response(null, { status: 401 })
    const url = new URL(request.url)
    if (url.origin !== window.location.origin || request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 404 })
    }
    if (pack.manifest.format === "pdf" && url.pathname === pdfURL(pack.manifest)) return offlinePdf(pack, request)
    const prefix = base + "/resources/"
    if (!url.pathname.startsWith(prefix)) return new Response(null, { status: 404 })
    const id = decodeURIComponent(url.pathname.slice(prefix.length))
    const body = await readOfflineResource(pack, id)
    if (!body) return new Response(null, { status: 404 })
    return new Response(request.method === "HEAD" ? null : body,
      { headers: { "Content-Type": body.type || "application/octet-stream", "Content-Length": String(body.size) } })
  }
}
