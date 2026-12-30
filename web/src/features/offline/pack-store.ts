import type { BookDetail } from "@/features/library/types"
import type { ReaderManifest, ReaderProgress, ReaderProfile } from "@/features/reader/types"

import type { ToolSnapshot } from "./tool-edits"
import { offlineGeneration } from "./generation"
import { checkDownloadBudget, downloadBudget } from "./budget"

export type OfflineBookIdentity = Pick<BookDetail,
  "bookId" | "title" | "fileVersion" | "format" | "status" | "originalFileName" | "byteSize" | "readingCapabilities">

export interface OfflineFonts {
  profiles: Partial<Record<ReaderProfile, Record<string, string | boolean>>>
  sizes: Record<string, number>
}

export type FontFiles = Map<string, { bytes: ArrayBuffer; type: string }>

export interface OfflineBook {
  fonts?: OfflineFonts
  id: string
  generation: string
  book: OfflineBookIdentity
  manifest: ReaderManifest
  progress: ReaderProgress | null
  resourceCount: number
  bytes: number
  publishedAt: number
  invalidated?: boolean
  damaged?: boolean
  pendingEdits?: number
}

export interface OfflineAttempt {
  id: string
  bookId: string
  generation: string
}

export type OfflineCatalogBook = OfflineBook & { complete: boolean }

const DATABASE = "iread-offline-books-v1"
const BOOKS = "books"
const DATA = "resources"
const ATTEMPTS = "attempts"
export const OFFLINE_CATALOG_CHANGED = "iread.offline-catalog.v1"
let opening: Promise<IDBDatabase> | null = null

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result)
    value.onerror = () => reject(value.error ?? new Error("无法读取本机书包"))
  })
}

function finished(transaction: IDBTransaction): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error("本机书包操作已中断"))
  })
  void done.catch(() => undefined)
  return done
}

function database(): Promise<IDBDatabase> {
  if (opening !== null) return opening
  const open = indexedDB.open(DATABASE, 1)
  open.onupgradeneeded = () => {
    open.result.createObjectStore(BOOKS)
    open.result.createObjectStore(DATA)
    open.result.createObjectStore(ATTEMPTS)
  }
  opening = request(open).then(db => {
    db.onversionchange = () => { db.close(); opening = null }
    db.onclose = () => { opening = null }
    return db
  }, error => {
    opening = null
    throw error
  })
  return opening
}

function resourcesOf(id: string) {
  // 书包 ID 单独分组，范围覆盖所有 [id, resource] 键。
  return IDBKeyRange.bound([id], [id, []], false, true)
}

export async function beginOfflineAttempt(attempt: OfflineAttempt, signal: AbortSignal) {
  const db = await database()
  const transaction = db.transaction([ATTEMPTS, DATA], "readwrite")
  const done = finished(transaction)
  const attempts = transaction.objectStore(ATTEMPTS)
  const previous: OfflineAttempt | undefined = await request(attempts.get(attempt.bookId))
  signal.throwIfAborted()
  if (offlineGeneration() !== attempt.generation) throw new Error("本机离线访问已撤销")
  attempts.put(attempt, attempt.bookId)
  if (previous) transaction.objectStore(DATA).delete(resourcesOf(previous.id))
  await done
}

function resourceBlob(value: unknown) {
  // 兼容已发布的 Blob 版书包。WebKit 私密上下文不支持将 Blob 直接写入 IndexedDB。
  if (value instanceof Blob) return value
  if (value && typeof value === "object" && "bytes" in value && value.bytes instanceof ArrayBuffer &&
      "type" in value && typeof value.type === "string") return new Blob([value.bytes], { type: value.type })
  return null
}

export async function saveOfflineResource(attempt: OfflineAttempt, name: string, value: Blob) {
  const resource = { bytes: await value.arrayBuffer(), type: value.type }
  const db = await database()
  const transaction = db.transaction([ATTEMPTS, DATA], "readwrite")
  const done = finished(transaction)
  const current: OfflineAttempt | undefined = await request(transaction.objectStore(ATTEMPTS).get(attempt.bookId))
  if (current?.id !== attempt.id || offlineGeneration() !== attempt.generation) throw new Error("本次下载已取消")
  transaction.objectStore(DATA).put(resource, [attempt.id, name])
  await done
}

export async function readOfflineResource(pack: OfflineBook, name: string): Promise<Blob | null> {
  if (offlineGeneration() !== pack.generation) throw new Error("本机离线访问已撤销")
  const db = await database()
  const tx = db.transaction([BOOKS, DATA])
  const [current, result] = await Promise.all([
    request<OfflineBook | undefined>(tx.objectStore(BOOKS).get(pack.book.bookId)),
    request<unknown>(tx.objectStore(DATA).get([pack.id, name])),
  ])
  if (offlineGeneration() !== pack.generation) throw new Error("本机离线访问已撤销")
  if (current?.id !== pack.id || current.invalidated) return null
  return resourceBlob(result)
}

export async function discardOfflineResources(attempt: OfflineAttempt) {
  const db = await database()
  const transaction = db.transaction([ATTEMPTS, DATA], "readwrite")
  const done = finished(transaction)
  const attempts = transaction.objectStore(ATTEMPTS)
  const current: OfflineAttempt | undefined = await request(attempts.get(attempt.bookId))
  if (current?.id === attempt.id) attempts.delete(attempt.bookId)
  transaction.objectStore(DATA).delete(resourcesOf(attempt.id))
  await done
}

// 仅在持有应用的下载锁时调用，清理被关页中断的其他未发布资源。
export async function recoverOfflineDownloads() {
  const db = await database()
  const transaction = db.transaction([ATTEMPTS, DATA], "readwrite")
  const done = finished(transaction)
  const attempts = transaction.objectStore(ATTEMPTS)
  const data = transaction.objectStore(DATA)
  const staged: OfflineAttempt[] = await request(attempts.getAll())
  for (const attempt of staged) {
    attempts.delete(attempt.bookId)
    data.delete(resourcesOf(attempt.id))
  }
  await done
}

export async function publishOfflineBook(pack: OfflineBook, signal: AbortSignal, snapshot?: ToolSnapshot, fontFiles?: FontFiles) {
  const db = await database()
  const transaction = db.transaction([BOOKS, DATA, ATTEMPTS], "readwrite")
  const done = finished(transaction)
  const books = transaction.objectStore(BOOKS)
  const data = transaction.objectStore(DATA)
  const attempts = transaction.objectStore(ATTEMPTS)
  const key = pack.book.bookId
  try {
    const [previous, count, current] = await Promise.all([
      request<OfflineBook | undefined>(books.get(key)),
      request(data.count(resourcesOf(pack.id))),
      request<OfflineAttempt | undefined>(attempts.get(key)),
    ])
    signal.throwIfAborted()
    if (current?.id !== pack.id || current.generation !== pack.generation) throw new Error("本次下载已取消")
    if (offlineGeneration() !== pack.generation) throw new Error("本机离线访问已撤销")
    if (count !== pack.resourceCount) throw new Error("下载资源未完整保存")
    if (previous?.generation === pack.generation && previous.pendingEdits) throw new Error("请先在已下载中同步本机书签与标注。")
    const limit = downloadBudget()
    if (limit) {
      const all = await request<OfflineBook[]>(books.getAll())
      const others = all.filter(item => item.generation === pack.generation && item.book.bookId !== key)
      const usage = await Promise.all(others.map(item => resourceUsage(data, item)))
      checkDownloadBudget(limit, usage.reduce((sum, item) => sum + item.bytes, 0), pack.bytes)
      signal.throwIfAborted()
      if (offlineGeneration() !== pack.generation) throw new Error("本机离线访问已撤销")
    }
    if (snapshot) data.put(snapshot, "tools:" + pack.id)
    if (fontFiles) writeFonts(data, pack.id, fontFiles)
    if (previous) {
      data.delete("tools:" + previous.id)
      data.delete(fontKeys(previous.id))
    }
    books.put(pack, key)
    attempts.delete(key)
    if (previous && previous.id !== pack.id) data.delete(resourcesOf(previous.id))
  } catch (error) {
    try { transaction.abort() } catch { /* 写失败时事务可能已自行中止。 */ }
    await done.catch(() => undefined)
    throw error
  }
  await done
}

function measureResources(store: IDBObjectStore, range: IDBKeyRange) {
  return new Promise<number>((resolve, reject) => {
    let total = 0
    const cursor = store.openCursor(range)
    cursor.onerror = () => reject(cursor.error)
    cursor.onsuccess = () => {
      if (!cursor.result) { resolve(total); return }
      total += resourceBlob(cursor.result.value)?.size ?? 0
      cursor.result.continue()
    }
  })
}

// 下载前、目录展示与最终发布事务使用一致口径。缺少资源时逐项重测，避免高估占用。
async function resourceUsage(data: IDBObjectStore, book: OfflineBook) {
  const keys = resourcesOf(book.id)
  const hasAllResources = await request(data.count(keys)) === book.resourceCount
  const hasAllFonts = !book.fonts || await request(data.count(fontKeys(book.id))) === Object.keys(book.fonts.sizes).length
  const bytes = hasAllResources && hasAllFonts && Number.isSafeInteger(book.bytes) && book.bytes >= 0
    ? book.bytes
    : await measureResources(data, keys) + await measureResources(data, fontKeys(book.id))
  return { bytes, hasAllResources }
}

export async function recordInspection(pack: OfflineBook, damaged: boolean) {
  const db = await database()
  const tx = db.transaction(BOOKS, "readwrite")
  const done = finished(tx)
  const books = tx.objectStore(BOOKS)
  const current = await request<OfflineBook | undefined>(books.get(pack.book.bookId))
  if (current?.id !== pack.id || current.generation !== offlineGeneration()) throw new Error("本机副本已变化，请重新检查。")
  if (!!current.damaged !== damaged) books.put({ ...current, damaged }, pack.book.bookId)
  await done
}

export async function listOfflineBooks(generation: string): Promise<OfflineCatalogBook[]> {
  const db = await database()
  const tx = db.transaction([BOOKS, DATA])
  const books: OfflineBook[] = await request(tx.objectStore(BOOKS).getAll())
  const data = tx.objectStore(DATA)
  const own = await Promise.all(books.filter(book => book.generation === generation).map(async book => {
    const { bytes, hasAllResources } = await resourceUsage(data, book)
    return { ...book, bytes, complete: !book.damaged && !book.invalidated && book.book.fileVersion === book.manifest.fileVersion && hasAllResources }
  }))
  return offlineGeneration() === generation ? own : []
}

export async function openOfflineBook(bookId: string, generation: string): Promise<OfflineBook | null> {
  if (offlineGeneration() !== generation) return null
  const db = await database()
  const transaction = db.transaction([BOOKS, DATA])
  const pack: OfflineBook | undefined = await request(transaction.objectStore(BOOKS).get(bookId))
  if (!pack || pack.damaged || pack.invalidated || pack.generation !== generation || pack.book.fileVersion !== pack.manifest.fileVersion) return null
  const count = await request(transaction.objectStore(DATA).count(resourcesOf(pack.id)))
  return offlineGeneration() === generation && count === pack.resourceCount ? pack : null
}

export async function observeOfflineBookVersion(bookId: string, actualVersion: string | null, generation: string, startedAt: number) {
  if (offlineGeneration() !== generation) return
  const db = await database()
  const tx = db.transaction(BOOKS, "readwrite")
  const done = finished(tx)
  const books = tx.objectStore(BOOKS)
  const pack: OfflineBook | undefined = await request(books.get(bookId))
  const invalidated = pack && !pack.invalidated && pack.generation === generation && pack.publishedAt <= startedAt &&
    pack.book.fileVersion !== actualVersion && offlineGeneration() === generation
  if (invalidated) books.put({ ...pack, invalidated: true }, bookId)
  await done
  if (invalidated) {
    window.dispatchEvent(new Event(OFFLINE_CATALOG_CHANGED))
    try { window.localStorage.setItem(OFFLINE_CATALOG_CHANGED, crypto.randomUUID()) } catch { /* 当前标签已经刷新。 */ }
  }
}

export async function removeOfflineBook(bookId: string, generation: string, discard?: { id: string; revision: number }, expectedId?: string) {
  const db = await database()
  const transaction = db.transaction([BOOKS, DATA, ATTEMPTS], "readwrite")
  const done = finished(transaction)
  const books = transaction.objectStore(BOOKS)
  const attempts = transaction.objectStore(ATTEMPTS)
  const [pack, attempt] = await Promise.all([
    request<OfflineBook | undefined>(books.get(bookId)),
    request<OfflineAttempt | undefined>(attempts.get(bookId)),
  ])
  if (expectedId && (pack?.id !== expectedId || attempt || generation !== offlineGeneration())) {
    throw new Error("副本已变化或正在重新下载，请重新选择。")
  }
  if (pack?.generation === generation) {
    if (discard) {
      const snapshot = await request<ToolSnapshot | undefined>(transaction.objectStore(DATA).get("tools:" + pack.id))
      if (pack.id !== discard.id || snapshot?.revision !== discard.revision || offlineGeneration() !== generation) {
        throw new Error("副本或本机修改已变化，请重新核对。")
      }
    } else if (offlineGeneration() === generation && pack.pendingEdits) throw new Error("请先同步本机书签与标注，再移除副本。")
    transaction.objectStore(DATA).delete("tools:" + pack.id)
    transaction.objectStore(DATA).delete(fontKeys(pack.id))
    books.delete(bookId)
    transaction.objectStore(DATA).delete(resourcesOf(pack.id))
  }
  if (attempt?.generation === generation) {
    attempts.delete(bookId)
    transaction.objectStore(DATA).delete(resourcesOf(attempt.id))
  }
  await done
}

export async function clearOfflineGeneration(generation: string) {
  const db = await database()
  const tx = db.transaction([BOOKS, ATTEMPTS])
  const [books, attempts] = await Promise.all([
    request<OfflineBook[]>(tx.objectStore(BOOKS).getAll()),
    request<OfflineAttempt[]>(tx.objectStore(ATTEMPTS).getAll()),
  ])
  const ids = new Set([...books.filter(pack => pack.generation === generation).map(pack => pack.book.bookId),
    ...attempts.filter(attempt => attempt.generation === generation).map(attempt => attempt.bookId)])
  for (const id of ids) await removeOfflineBook(id, generation)
}

// 与书包资源共用事务。独立字符串键不计入资源分块，也不参与每次资源读取。
export async function readTools(pack: OfflineBook): Promise<ToolSnapshot> {
  const db = await database()
  const tx = db.transaction([BOOKS, DATA])
  const [current, snapshot] = await Promise.all([
    request<OfflineBook | undefined>(tx.objectStore(BOOKS).get(pack.book.bookId)),
    request<ToolSnapshot | undefined>(tx.objectStore(DATA).get("tools:" + pack.id)),
  ])
  if (current?.id !== pack.id || offlineGeneration() !== pack.generation) throw new Error("离线副本已更新或授权已撤销。")
  return snapshot ?? { revision: 0, annotations: [], bookmarks: [], changed: [], added: [], deleted: [] }
}

export async function writeTools(pack: OfflineBook, snapshot: ToolSnapshot) {
  const db = await database()
  const tx = db.transaction([BOOKS, DATA], "readwrite")
  const done = finished(tx)
  const books = tx.objectStore(BOOKS)
  const data = tx.objectStore(DATA)
  const key = "tools:" + pack.id
  const [current, previous] = await Promise.all([
    request<OfflineBook | undefined>(books.get(pack.book.bookId)),
    request<ToolSnapshot | undefined>(data.get(key)),
  ])
  if (current?.id !== pack.id || offlineGeneration() !== pack.generation) throw new Error("离线副本已更新或授权已撤销。")
  if ((previous?.revision ?? 0) !== snapshot.revision) throw new Error("本机内容已变化，请重新打开核对。")
  const pendingEdits = snapshot.changed.length + snapshot.added.length + snapshot.deleted.length + (snapshot.chapterChanges?.length ?? 0)
  data.put({ ...snapshot, revision: snapshot.revision + 1 }, key)
  books.put({ ...current, pendingEdits }, pack.book.bookId)
  await done
  snapshot.revision++
  window.dispatchEvent(new Event(OFFLINE_CATALOG_CHANGED))
  try { window.localStorage.setItem(OFFLINE_CATALOG_CHANGED, crypto.randomUUID()) } catch { /* 仍可在本标签同步 */ }
}

export async function refreshPackProgress(bookId: string, progress: ReaderProgress | null) {
  const generation = offlineGeneration()
  if (!generation) return
  const db = await database()
  const tx = db.transaction(BOOKS, "readwrite")
  const done = finished(tx)
  const books = tx.objectStore(BOOKS)
  const pack = await request<OfflineBook | undefined>(books.get(bookId))
  if (pack?.generation === generation && generation === offlineGeneration()) {
    books.put({ ...pack, progress: progress?.fileVersion === pack.book.fileVersion ? progress : null }, bookId)
  }
  await done
}

// 字体为可选资源。用独立键保存，字体缺失不会使正文分块计数失效。
function fontKeys(id: string) {
  return IDBKeyRange.bound("font:" + id + ":", "font:" + id + ":~")
}

function writeFonts(data: IDBObjectStore, id: string, files: FontFiles) {
  for (const [font, file] of files) data.put(file, "font:" + id + ":" + font)
}

export function fontBytes(fonts?: OfflineFonts) {
  return Object.values(fonts?.sizes ?? {}).reduce((sum, size) => sum + size, 0)
}

export async function readOfflineFont(pack: OfflineBook, id: string) {
  if (offlineGeneration() !== pack.generation) return null
  const db = await database()
  const tx = db.transaction([BOOKS, DATA])
  const [current, result] = await Promise.all([
    request<OfflineBook | undefined>(tx.objectStore(BOOKS).get(pack.book.bookId)),
    request<unknown>(tx.objectStore(DATA).get("font:" + pack.id + ":" + id)),
  ])
  if (offlineGeneration() !== pack.generation || current?.id !== pack.id || current.invalidated ||
    !current.fonts?.sizes[id]) return null
  return resourceBlob(result)
}

export async function removeOfflineFont(id: string) {
  if (typeof indexedDB === "undefined") return
  const db = await database()
  const tx = db.transaction([BOOKS, DATA], "readwrite")
  const done = finished(tx)
  const books = tx.objectStore(BOOKS)
  const packs = await request<OfflineBook[]>(books.getAll())
  for (const pack of packs) {
    const size = pack.fonts?.sizes[id]
    if (!pack.fonts || !size) continue
    delete pack.fonts.sizes[id]
    pack.bytes -= size
    tx.objectStore(DATA).delete("font:" + pack.id + ":" + id)
    books.put(pack, pack.book.bookId)
  }
  await done
  window.dispatchEvent(new Event(OFFLINE_CATALOG_CHANGED))
}

export async function replaceOfflineFonts(pack: OfflineBook, fonts: OfflineFonts, files: FontFiles, signal: AbortSignal) {
  const db = await database()
  const tx = db.transaction([BOOKS, DATA], "readwrite")
  const done = finished(tx)
  const books = tx.objectStore(BOOKS)
  const data = tx.objectStore(DATA)
  const current = await request<OfflineBook | undefined>(books.get(pack.book.bookId))
  if (!current || current.id !== pack.id || current.invalidated || current.damaged ||
    JSON.stringify(pack.fonts) !== JSON.stringify(current.fonts)) return
  const bytes = current.bytes - fontBytes(current.fonts) + fontBytes(fonts)
  const limit = downloadBudget()
  if (limit && bytes > current.bytes) {
    const others = (await request<OfflineBook[]>(books.getAll())).filter(item =>
      item.generation === pack.generation && item.id !== pack.id)
    const usage = await Promise.all(others.map(item => resourceUsage(data, item)))
    checkDownloadBudget(limit, usage.reduce((sum, item) => sum + item.bytes, 0), bytes)
  }
  if (signal.aborted || offlineGeneration() !== pack.generation) return
  data.delete(fontKeys(pack.id))
  writeFonts(data, pack.id, files)
  books.put({ ...current, fonts, bytes }, current.book.bookId)
  await done
  window.dispatchEvent(new Event(OFFLINE_CATALOG_CHANGED))
}
