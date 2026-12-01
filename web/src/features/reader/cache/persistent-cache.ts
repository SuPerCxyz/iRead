import type { CacheLayerBudget, CacheTier } from "./budgets"
import { cacheBudgetForTier, detectCacheTier, PDF_CHUNK_SIZE } from "./budgets"
import {
  parseResourceKeyId,
  resourceKeyId,
  type ResourceKey,
  type ResourceRange,
} from "./resource-key"

export { PDF_CHUNK_SIZE } from "./budgets"

/**
 * L3 受限持久缓存。
 *
 * - CacheStorage：EPUB 章节/资源、漫画页等完整 200 响应。
 * - IndexedDB：PDF 64KiB Range 块、manifest/meta、内容元数据账本。
 * - cacheGeneration：清理时先推进 generation，旧任务写入被拒绝；
 *   写入完成后再次核对，避免清理与迟到写入竞态。
 *
 * 这里不使用 TanStack Query 的持久化缓存，也不把 Query 结果当资源缓存。
 */

export const READER_CACHE_DB_NAME = "iread-reader-cache"
export const READER_CACHE_DB_VERSION = 1
export const READER_CACHE_META_STORE = "meta"
export const READER_CACHE_CONTENT_STORE = "contentMeta"
export const READER_CACHE_PDF_STORE = "pdfChunks"
export const READER_CACHE_MANIFEST_STORE = "manifests"
export const CACHE_GENERATION_KEY = "cacheGeneration"
const CACHE_BUDGET_USAGE_KEY = "cacheBudgetUsage"

export const CONTENT_CACHE_PREFIX = "iread-content-"
export const CONTENT_CACHE_NAME = "iread-content-v1"
export const PDF_CACHE_PREFIX = "iread-pdf-"

/**
 * 预算检查节流：PDF 首次填充会写入上千个 64KiB 块，若每块都整库
 * getAll() 会退化为 O(n²)。账本增量维护，淘汰按块数/时间触发。
 */
const BUDGET_WRITE_INTERVAL = 32
const BUDGET_TIME_INTERVAL_MS = 2_000
const BUDGET_LEDGER_RESEED_MS = 5 * 60_000
const QUOTA_RECOVERY_ENTRY_LIMIT = 32
/** 访问时间最多每 30s 回写一次；同时不超过层 TTL 的 1/10。 */
const BUDGET_ACCESS_TOUCH_MAX_MS = 30_000

export interface ResourceCacheEntry {
  blob: Blob
  mediaType: string
  etag: string
  generation: number
  storedAt: number
}

export interface PdfChunkEntry {
  bytes: Uint8Array
  totalBytes: number | null
  contentType: string
  etag: string
  generation: number
  storedAt: number
}

export type CacheWriteReason =
  | "stale-generation"
  | "invalid-key"
  | "invalid-chunk"
  | "not-partial-response"
  | "storage-error"

export type CacheWriteResult =
  | { stored: true; bytes: number; generation: number }
  | { stored: false; reason: CacheWriteReason; error?: string }

export interface CacheLayerUsage {
  bytes: number
  entries: number
}

export interface PersistentCacheUsage {
  content: CacheLayerUsage
  pdfChunks: CacheLayerUsage
  manifests: CacheLayerUsage
  total: CacheLayerUsage
  cacheStorageNames: string[]
  generation: number
}

export interface CacheClearFailure {
  area:
    | "cache-storage"
    | "indexeddb"
    | "generation"
    | "memory"
    | "render"
  name: string
  message: string
  retryable: boolean
}

export interface CacheClearResult {
  ok: boolean
  generation: number
  clearedBytes: number
  clearedEntries: number
  remaining: CacheLayerUsage
  failures: CacheClearFailure[]
}

export interface PersistentCacheOptions {
  tier?: CacheTier
  budget?: CacheLayerBudget
  dbName?: string
  factory?: IDBFactory
  cacheStorage?: CacheStorage
  now?: () => number
}

interface ContentMetaRecord {
  key: string
  bookId: string
  fileVersion: string
  kind: string
  resourceId: string
  mediaType: string
  bytes: number
  etag: string
  createdAt: number
  lastAccess: number
  generation: number
}

interface PdfChunkRecord {
  key: string
  bookId: string
  fileVersion: string
  start: number
  end: number
  bytes: Uint8Array
  byteLength: number
  totalBytes: number | null
  contentType: string
  etag: string
  createdAt: number
  lastAccess: number
  generation: number
}

interface ManifestRecord {
  bookId: string
  fileVersion: string
  format: string
  manifest: unknown
  bytes: number
  createdAt: number
  lastAccess: number
  generation: number
}

interface MetaRecord {
  key: string
  value: number
}

class PersistentBudgetExceeded extends Error {}

interface BudgetEntry {
  store: typeof READER_CACHE_CONTENT_STORE | typeof READER_CACHE_PDF_STORE | typeof READER_CACHE_MANIFEST_STORE
  key: string
  bytes: number
  lastAccess: number
}

const BUDGET_STORES = [
  READER_CACHE_CONTENT_STORE,
  READER_CACHE_PDF_STORE,
  READER_CACHE_MANIFEST_STORE,
]
const BUDGET_TRANSACTION_STORES = [READER_CACHE_META_STORE, ...BUDGET_STORES]

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB 请求失败。"))
    }
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      resolve()
    }
    tx.onerror = () => {
      reject(tx.error ?? new Error("IndexedDB 事务失败。"))
    }
    tx.onabort = () => {
      reject(tx.error ?? new Error("IndexedDB 事务已中止。"))
    }
  })
  // The original caller may still be awaiting an individual request.
  void done.catch(() => undefined)
  return done
}

function readPdfBudgetEntries(store: IDBObjectStore): Promise<BudgetEntry[]> {
  return new Promise((resolve, reject) => {
    // Key cursors expose the old v1 index keys without cloning PDF bytes.
    const entries: BudgetEntry[] = []
    const request = store.index("lastAccess").openKeyCursor()
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor === null) {
        resolve(entries)
        return
      }
      const key = cursor.primaryKey
      const lastAccess = cursor.key
      if (typeof key !== "string" || typeof lastAccess !== "number") {
        cursor.continue()
        return
      }
      const parsed = parseResourceKeyId(key)
      const range = parsed?.kind === "pdf-range" ? parsed.range : undefined
      const bytes = range === undefined ? 0 : range.end - range.start + 1
      if (bytes > 0 && bytes <= PDF_CHUNK_SIZE) {
        entries.push({ store: READER_CACHE_PDF_STORE, key, bytes, lastAccess })
        cursor.continue()
        return
      }

      // Recover the size of a legacy malformed key one record at a time.
      const legacy = store.get(key)
      legacy.onerror = () => reject(legacy.error)
      legacy.onsuccess = () => {
        const record = legacy.result as PdfChunkRecord | undefined
        const bytes = record?.bytes?.byteLength ?? record?.byteLength
        if (bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0) {
          entries.push({
            store: READER_CACHE_PDF_STORE,
            key,
            bytes,
            lastAccess,
          })
        }
        cursor.continue()
      }
    }
  })
}

function readManifestBudgetEntries(store: IDBObjectStore): Promise<BudgetEntry[]> {
  return new Promise((resolve, reject) => {
    const entries: BudgetEntry[] = []
    const request = store.openCursor()
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor === null) {
        resolve(entries)
        return
      }
      const record = cursor.value as ManifestRecord
      entries.push({
        store: READER_CACHE_MANIFEST_STORE,
        key: record.bookId,
        bytes: record.bytes,
        lastAccess: record.lastAccess,
      })
      cursor.continue()
    }
  })
}

async function collectBudgetEntries(tx: IDBTransaction): Promise<BudgetEntry[]> {
  const [content, chunks, manifests] = await Promise.all([
    requestToPromise<ContentMetaRecord[]>(tx.objectStore(READER_CACHE_CONTENT_STORE).getAll()),
    readPdfBudgetEntries(tx.objectStore(READER_CACHE_PDF_STORE)),
    readManifestBudgetEntries(tx.objectStore(READER_CACHE_MANIFEST_STORE)),
  ])
  return [
    ...content.map((record): BudgetEntry => ({
      store: READER_CACHE_CONTENT_STORE, key: record.key,
      bytes: record.bytes, lastAccess: record.lastAccess,
    })),
    ...chunks,
    ...manifests,
  ]
}

function contentRequest(cacheKey: string): Request {
  return new Request(
    `https://iread.invalid/content/${encodeURIComponent(cacheKey)}`,
    { method: "GET" },
  )
}

function isCacheStorageName(name: string): boolean {
  return (
    name.startsWith(CONTENT_CACHE_PREFIX) ||
    name.startsWith(PDF_CACHE_PREFIX)
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function jsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength
  } catch {
    return 0
  }
}

function budgetEntryKey(
  store: BudgetEntry["store"],
  key: string,
): string {
  return `${store}\u0000${key}`
}

export class ReaderPersistentCache {
  readonly #tier: CacheTier
  readonly #budget: CacheLayerBudget
  readonly #dbName: string
  readonly #factory: IDBFactory | null
  readonly #cacheStorage: CacheStorage | null
  readonly #now: () => number
  #db: IDBDatabase | null = null
  #opening: Promise<void> | null = null
  #generation = 0
  #closed = false
  /** 预算账本：装载一次后按写入增量维护，避免每次写入整库扫描。 */
  #ledger: Map<string, BudgetEntry> | null = null
  #ledgerBytes = 0
  #ledgerLoadedAt = 0
  #ledgerLoading: Promise<void> | null = null
  #budgetWrites = 0
  #lastBudgetCheck = 0
  #budgetQueue: Promise<unknown> = Promise.resolve()

  constructor(options: PersistentCacheOptions = {}) {
    this.#tier = options.tier ?? detectCacheTier()
    this.#budget =
      options.budget ?? cacheBudgetForTier(this.#tier).l3
    this.#dbName = options.dbName ?? READER_CACHE_DB_NAME
    this.#factory =
      options.factory ??
      (typeof indexedDB === "undefined" ? null : indexedDB)
    this.#cacheStorage =
      options.cacheStorage ??
      (typeof caches === "undefined" ? null : caches)
    this.#now = options.now ?? (() => Date.now())
  }

  get tier(): CacheTier {
    return this.#tier
  }

  get dbName(): string {
    return this.#dbName
  }

  get generation(): number {
    return this.#generation
  }

  async open(): Promise<void> {
    if (this.#closed) {
      throw new Error("阅读缓存已关闭。")
    }
    if (this.#db !== null) {
      return
    }
    if (this.#factory === null) {
      throw new Error("当前环境不支持 IndexedDB。")
    }
    if (this.#opening !== null) {
      return this.#opening
    }
    this.#opening = this.#openInternal()
    try {
      await this.#opening
    } finally {
      this.#opening = null
    }
  }

  async #openInternal(): Promise<void> {
    const factory = this.#factory
    if (factory === null) {
      throw new Error("当前环境不支持 IndexedDB。")
    }
    const request = factory.open(
      this.#dbName,
      READER_CACHE_DB_VERSION,
    )
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(READER_CACHE_META_STORE)) {
        db.createObjectStore(READER_CACHE_META_STORE, {
          keyPath: "key",
        })
      }
      if (!db.objectStoreNames.contains(READER_CACHE_CONTENT_STORE)) {
        const store = db.createObjectStore(
          READER_CACHE_CONTENT_STORE,
          { keyPath: "key" },
        )
        store.createIndex("lastAccess", "lastAccess")
        store.createIndex("book", ["bookId", "fileVersion"])
      }
      if (!db.objectStoreNames.contains(READER_CACHE_PDF_STORE)) {
        const store = db.createObjectStore(READER_CACHE_PDF_STORE, {
          keyPath: "key",
        })
        store.createIndex("lastAccess", "lastAccess")
        store.createIndex("book", ["bookId", "fileVersion"])
      }
      if (!db.objectStoreNames.contains(READER_CACHE_MANIFEST_STORE)) {
        const store = db.createObjectStore(
          READER_CACHE_MANIFEST_STORE,
          { keyPath: "bookId" },
        )
        store.createIndex("lastAccess", "lastAccess")
      }
    }
    const db = await requestToPromise(request)
    this.#db = db
    db.onversionchange = () => {
      db.close()
      this.#db = null
    }
    const tx = db.transaction(READER_CACHE_META_STORE, "readwrite")
    const store = tx.objectStore(READER_CACHE_META_STORE)
    const existing = await requestToPromise<MetaRecord | undefined>(
      store.get(CACHE_GENERATION_KEY),
    )
    if (existing === undefined) {
      const initial: MetaRecord = {
        key: CACHE_GENERATION_KEY,
        value: 0,
      }
      store.put(initial)
      this.#generation = 0
    } else if (
      typeof existing.value === "number" &&
      Number.isFinite(existing.value) &&
      existing.value >= 0
    ) {
      this.#generation = Math.floor(existing.value)
    }
    await transactionDone(tx)
  }

  close(): void {
    this.#closed = true
    this.#db?.close()
    this.#db = null
    this.#ledger = null
    this.#ledgerBytes = 0
    this.#ledgerLoadedAt = 0
  }

  dispose(): void {
    this.close()
  }

  async #requireDb(): Promise<IDBDatabase> {
    await this.open()
    if (this.#db === null) {
      throw new Error("阅读缓存数据库不可用。")
    }
    return this.#db
  }

  async currentGeneration(): Promise<number> {
    const db = await this.#requireDb()
    const tx = db.transaction(READER_CACHE_META_STORE, "readonly")
    const store = tx.objectStore(READER_CACHE_META_STORE)
    const record = await requestToPromise<MetaRecord | undefined>(
      store.get(CACHE_GENERATION_KEY),
    )
    await transactionDone(tx)
    if (
      record !== undefined &&
      typeof record.value === "number" &&
      Number.isFinite(record.value) &&
      record.value >= 0
    ) {
      this.#generation = Math.floor(record.value)
    }
    return this.#generation
  }

  async advanceGeneration(): Promise<number> {
    const db = await this.#requireDb()
    const tx = db.transaction(READER_CACHE_META_STORE, "readwrite")
    const store = tx.objectStore(READER_CACHE_META_STORE)
    const record = await requestToPromise<MetaRecord | undefined>(
      store.get(CACHE_GENERATION_KEY),
    )
    const next =
      Math.max(
        this.#generation,
        record !== undefined && typeof record.value === "number"
          ? Math.floor(record.value)
          : 0,
      ) + 1
    store.put({ key: CACHE_GENERATION_KEY, value: next } satisfies MetaRecord)
    await transactionDone(tx)
    this.#generation = next
    return next
  }

  async readResource(
    key: ResourceKey,
  ): Promise<ResourceCacheEntry | null> {
    if (key.kind === "pdf-range") {
      return null
    }
    let keyId: string
    try {
      keyId = resourceKeyId(key)
    } catch {
      return null
    }
    const db = await this.#requireDb()
    const generation = await this.currentGeneration()
    const cache = await this.#requireContentCache()
    const meta = await this.#readContentMeta(db, keyId)
    if (
      meta === null ||
      meta.generation !== generation ||
      this.#now() - meta.lastAccess > this.#budget.maxAgeMs
    ) {
      if (meta !== null) {
        await this.#deleteContentEntry(db, cache, meta, generation)
      } else {
        this.#removeLedgerEntry(READER_CACHE_CONTENT_STORE, keyId)
      }
      return null
    }
    const request = contentRequest(keyId)
    const response = await cache.match(request)
    if (response === undefined) {
      await this.#updateContentMeta(db, meta, generation)
      this.#removeLedgerEntry(READER_CACHE_CONTENT_STORE, keyId)
      return null
    }
    if (
      response.headers.get("X-Iread-Cache-Key") !== keyId ||
      response.headers.get("X-Iread-Generation") !==
        String(generation)
    ) {
      await this.#deleteContentEntry(db, cache, meta, generation)
      return null
    }
    const blob = await response.blob()
    const now = this.#now()
    if (now - meta.lastAccess > this.#accessTouchIntervalMs()) {
      void this.#updateContentMeta(db, meta, generation, now).catch(() => undefined)
    }
    this.#touchLedger(READER_CACHE_CONTENT_STORE, keyId, now)
    return {
      blob,
      mediaType:
        response.headers.get("X-Iread-Media-Type") ??
        meta.mediaType,
      etag: response.headers.get("X-Iread-ETag") ?? meta.etag,
      generation: meta.generation,
      storedAt: meta.createdAt,
    }
  }

  async writeResource(input: {
    key: ResourceKey
    blob: Blob
    mediaType: string
    etag?: string
    /** 必须在发起网络请求前取得；清理推进 generation 后旧值会被拒绝。 */
    generation: number
  }): Promise<CacheWriteResult> {
    if (input.key.kind === "pdf-range") {
      return { stored: false, reason: "invalid-key" }
    }
    let keyId: string
    try {
      keyId = resourceKeyId(input.key)
    } catch (error) {
      return {
        stored: false,
        reason: "invalid-key",
        error: errorMessage(error),
      }
    }
    const db = await this.#requireDb()
    const generation = await this.currentGeneration()
    if (input.generation !== generation) {
      return { stored: false, reason: "stale-generation" }
    }
    const cache = await this.#requireContentCache()
    const request = contentRequest(keyId)
    const now = this.#now()
    const entry: BudgetEntry = {
      store: READER_CACHE_CONTENT_STORE, key: keyId,
      bytes: input.blob.size, lastAccess: now,
    }
    const headers = new Headers({
      "Content-Type": input.mediaType,
      "X-Iread-Cache-Key": keyId,
      "X-Iread-Generation": String(generation),
      "X-Iread-Media-Type": input.mediaType,
    })
    if (input.etag !== undefined && input.etag.length > 0) {
      headers.set("X-Iread-ETag", input.etag)
    }
    const record: ContentMetaRecord = {
      key: keyId,
      bookId: input.key.bookId,
      fileVersion: input.key.fileVersion,
      kind: input.key.kind,
      resourceId: input.key.resourceId,
      mediaType: input.mediaType,
      bytes: input.blob.size,
      etag: input.etag ?? "",
      createdAt: now,
      lastAccess: now,
      generation,
    }
    try {
      const stored = await this.#retryQuota(db, entry, generation, async () => {
        if (await this.currentGeneration() !== generation) return false
        await cache.put(request, new Response(input.blob, { status: 200, headers }))
        try {
          // 清理也可能发生在 CacheStorage 写入期间。
          if (await this.#putCacheRecord(db, entry, record)) return true
        } catch (error) {
          await cache.delete(request).catch(() => undefined)
          throw error
        }
        await cache.delete(request).catch(() => undefined)
        return false
      })
      if (!stored) return { stored: false, reason: "stale-generation" }
    } catch (error) {
      return {
        stored: false,
        reason: "storage-error",
        error: errorMessage(error),
      }
    }
    await this.#recordWrite(db, entry)
    return {
      stored: true,
      bytes: input.blob.size,
      generation,
    }
  }

  async readPdfChunk(key: ResourceKey): Promise<PdfChunkEntry | null> {
    if (key.kind !== "pdf-range" || key.range === undefined) {
      return null
    }
    let keyId: string
    try {
      keyId = resourceKeyId(key)
    } catch {
      return null
    }
    const db = await this.#requireDb()
    const tx = db.transaction([READER_CACHE_META_STORE, READER_CACHE_PDF_STORE], "readonly")
    const store = tx.objectStore(READER_CACHE_PDF_STORE)
    const [generation, record] = await Promise.all([
      this.#transactionGeneration(tx),
      requestToPromise<PdfChunkRecord | undefined>(store.get(keyId)),
      transactionDone(tx),
    ])
    if (record === undefined) return null
    const now = this.#now()
    const expired = record.generation !== generation || now - record.lastAccess > this.#budget.maxAgeMs
    if (expired || now - record.lastAccess > this.#accessTouchIntervalMs()) {
      void this.#updatePdfAccess(db, keyId, key.fileVersion, generation, now).catch(() => undefined)
    }
    if (expired) return null
    this.#touchLedger(READER_CACHE_PDF_STORE, keyId, now)
    return {
      bytes: record.bytes,
      totalBytes: record.totalBytes,
      contentType: record.contentType,
      etag: record.etag,
      generation: record.generation,
      storedAt: record.createdAt,
    }
  }

  async #updatePdfAccess(
    db: IDBDatabase, key: string, fileVersion: string, generation: number, now: number,
  ): Promise<void> {
    const tx = db.transaction([READER_CACHE_META_STORE, READER_CACHE_PDF_STORE], "readwrite")
    const store = tx.objectStore(READER_CACHE_PDF_STORE)
    const done = transactionDone(tx)
    const current = await this.#transactionGeneration(tx)
    if (current !== generation) {
      await done
      return
    }
    const record = await requestToPromise<PdfChunkRecord | undefined>(store.get(key))
    if (record !== undefined && record.fileVersion === fileVersion) {
      // Always check the current row inside the write transaction, never put
      // the earlier read snapshot back after a concurrent delete or version change.
      if (record.generation !== generation || now - record.lastAccess > this.#budget.maxAgeMs) {
        await this.#removeCacheRecord(tx, store, key, record.byteLength)
        await done
        this.#removeLedgerEntry(READER_CACHE_PDF_STORE, key)
        return
      } else if (now - record.lastAccess > this.#accessTouchIntervalMs()) {
        store.put({ ...record, lastAccess: now })
      }
    }
    await done
  }

  async writePdfChunk(input: {
    key: ResourceKey
    range: ResourceRange
    bytes: Uint8Array
    status: number
    totalBytes?: number
    contentType?: string
    etag?: string
    /** 必须在发起 Range 请求前取得。 */
    generation: number
  }): Promise<CacheWriteResult> {
    const keyRange = input.key.range
    if (
      input.key.kind !== "pdf-range" ||
      keyRange === undefined ||
      keyRange.start !== input.range.start ||
      keyRange.end !== input.range.end
    ) {
      return { stored: false, reason: "invalid-key" }
    }
    if (input.status !== 206) {
      // 不把 200 完整响应缓存成可续读的 Range 块。
      return { stored: false, reason: "not-partial-response" }
    }
    const expected = input.range.end - input.range.start + 1
    if (
      input.range.start < 0 ||
      input.range.end < input.range.start ||
      input.bytes.byteLength !== expected ||
      input.bytes.byteLength > PDF_CHUNK_SIZE
    ) {
      return { stored: false, reason: "invalid-chunk" }
    }
    let keyId: string
    try {
      keyId = resourceKeyId(input.key)
    } catch (error) {
      return {
        stored: false,
        reason: "invalid-key",
        error: errorMessage(error),
      }
    }
    const db = await this.#requireDb()
    const now = this.#now()
    const record: PdfChunkRecord = {
      key: keyId,
      bookId: input.key.bookId,
      fileVersion: input.key.fileVersion,
      start: input.range.start,
      end: input.range.end,
      bytes: input.bytes,
      byteLength: input.bytes.byteLength,
      totalBytes: input.totalBytes ?? null,
      contentType: input.contentType ?? "",
      etag: input.etag ?? "",
      createdAt: now,
      lastAccess: now,
      generation: input.generation,
    }
    return this.#writeBudgetRecord(db, record, {
      store: READER_CACHE_PDF_STORE,
      key: keyId,
      bytes: input.bytes.byteLength,
      lastAccess: now,
    })
  }

  async readManifest<T = unknown>(
    bookId: string,
    fileVersion: string,
  ): Promise<T | null> {
    const db = await this.#requireDb()
    const tx = db.transaction([READER_CACHE_META_STORE, READER_CACHE_MANIFEST_STORE], "readwrite")
    const store = tx.objectStore(READER_CACHE_MANIFEST_STORE)
    const generation = await this.#transactionGeneration(tx)
    const record = await requestToPromise<ManifestRecord | undefined>(
      store.get(bookId),
    )
    const now = this.#now()
    if (
      record === undefined ||
      record.fileVersion !== fileVersion ||
      record.generation !== generation ||
      now - record.lastAccess > this.#budget.maxAgeMs
    ) {
      if (record !== undefined &&
          (record.generation !== generation || now - record.lastAccess > this.#budget.maxAgeMs)) {
        await this.#removeCacheRecord(tx, store, bookId, record.bytes)
      }
      await transactionDone(tx)
      this.#removeLedgerEntry(READER_CACHE_MANIFEST_STORE, bookId)
      return null
    }
    if (now - record.lastAccess > this.#accessTouchIntervalMs()) {
      store.put({ ...record, lastAccess: now })
    }
    await transactionDone(tx)
    this.#touchLedger(READER_CACHE_MANIFEST_STORE, bookId, now)
    return record.manifest as T
  }

  async writeManifest(input: {
    bookId: string
    fileVersion: string
    format: string
    manifest: unknown
    /** 必须在取得 manifest 前捕获。 */
    generation: number
  }): Promise<CacheWriteResult> {
    const db = await this.#requireDb()
    const now = this.#now()
    const bytes = jsonBytes(input.manifest)
    const record: ManifestRecord = {
      bookId: input.bookId,
      fileVersion: input.fileVersion,
      format: input.format,
      manifest: input.manifest,
      bytes,
      createdAt: now,
      lastAccess: now,
      generation: input.generation,
    }
    return this.#writeBudgetRecord(db, record, {
      store: READER_CACHE_MANIFEST_STORE,
      key: input.bookId,
      bytes,
      lastAccess: now,
    })
  }

  async usage(): Promise<PersistentCacheUsage> {
    const db = await this.#requireDb()
    const generation = await this.currentGeneration()
    const layers = await this.#queueBudget(async () => {
      if (!(await this.#rebuildLedger(db, true))) {
        throw new Error("暂时无法读取浏览器缓存用量。")
      }
      await this.#enforceBudgetLocked(db)
      const byStore = {
        [READER_CACHE_CONTENT_STORE]: { bytes: 0, entries: 0 },
        [READER_CACHE_PDF_STORE]: { bytes: 0, entries: 0 },
        [READER_CACHE_MANIFEST_STORE]: { bytes: 0, entries: 0 },
      }
      for (const entry of this.#ledger?.values() ?? []) {
        const usage = byStore[entry.store]
        usage.bytes += entry.bytes
        usage.entries += 1
      }
      return byStore
    })
    const contentUsage = layers[READER_CACHE_CONTENT_STORE]
    const pdfUsage = layers[READER_CACHE_PDF_STORE]
    const manifestUsage = layers[READER_CACHE_MANIFEST_STORE]
    return {
      content: contentUsage,
      pdfChunks: pdfUsage,
      manifests: manifestUsage,
      total: {
        bytes:
          contentUsage.bytes +
          pdfUsage.bytes +
          manifestUsage.bytes,
        entries:
          contentUsage.entries +
          pdfUsage.entries +
          manifestUsage.entries,
      },
      cacheStorageNames: await this.#contentCacheNames(),
      generation,
    }
  }

  /**
   * 清理所有可重建阅读缓存：先推进 generation，再删除应用管理的
   * CacheStorage 与内容 store。进度 outbox/设备偏好不在本类范围内。
   */
  async clearContent(options: {
    freeze?: () => void | Promise<void>
    reason?: string
  } = {}): Promise<CacheClearResult> {
    const failures: CacheClearFailure[] = []
    let beforeBytes = 0
    let beforeEntries = 0
    try {
      const before = await this.usage()
      beforeBytes = before.total.bytes
      beforeEntries = before.total.entries
    } catch (error) {
      failures.push({
        area: "indexeddb",
        name: "usage",
        message: errorMessage(error),
        retryable: true,
      })
    }

    if (options.freeze !== undefined) {
      try {
        await options.freeze()
      } catch (error) {
        failures.push({
          area: "indexeddb",
          name: "freeze",
          message: errorMessage(error),
          retryable: true,
        })
      }
    }

    let generation = this.#generation
    try {
      generation = await this.advanceGeneration()
    } catch (error) {
      failures.push({
        area: "generation",
        name: CACHE_GENERATION_KEY,
        message: errorMessage(error),
        retryable: true,
      })
    }

    if (this.#cacheStorage !== null) {
      let names: string[] = []
      try {
        names = (await this.#cacheStorage.keys()).filter(isCacheStorageName)
      } catch (error) {
        failures.push({
          area: "cache-storage",
          name: "keys",
          message: errorMessage(error),
          retryable: true,
        })
      }
      for (const name of names) {
        try {
          const deleted = await this.#cacheStorage.delete(name)
          if (!deleted) {
            failures.push({
              area: "cache-storage",
              name,
              message: "缓存未被删除。",
              retryable: true,
            })
          }
        } catch (error) {
          failures.push({
            area: "cache-storage",
            name,
            message: errorMessage(error),
            retryable: true,
          })
        }
      }
    }

    try {
      const db = await this.#requireDb()
      const tx = db.transaction(BUDGET_TRANSACTION_STORES, "readwrite")
      tx.objectStore(READER_CACHE_CONTENT_STORE).clear()
      tx.objectStore(READER_CACHE_PDF_STORE).clear()
      tx.objectStore(READER_CACHE_MANIFEST_STORE).clear()
      tx.objectStore(READER_CACHE_META_STORE).put({
        key: CACHE_BUDGET_USAGE_KEY, value: { bytes: 0, entries: 0 },
      })
      await transactionDone(tx)
    } catch (error) {
      failures.push({
        area: "indexeddb",
        name: "content",
        message: errorMessage(error),
        retryable: true,
      })
    }
    // 无论清理是否部分失败，都丢弃旧账本；下次使用时从实际 store 重建。
    await this.#queueBudget(async () => {
      this.#ledger = null
      this.#ledgerBytes = 0
      this.#ledgerLoadedAt = 0
      this.#budgetWrites = 0
      this.#lastBudgetCheck = 0
    }).catch(() => undefined)

    let remaining: CacheLayerUsage = { bytes: 0, entries: 0 }
    try {
      const after = await this.usage()
      remaining = after.total
    } catch (error) {
      failures.push({
        area: "indexeddb",
        name: "usage-after-clear",
        message: errorMessage(error),
        retryable: true,
      })
    }

    return {
      ok: failures.length === 0,
      generation,
      clearedBytes: Math.max(0, beforeBytes - remaining.bytes),
      clearedEntries: Math.max(
        0,
        beforeEntries - remaining.entries,
      ),
      remaining,
      failures,
    }
  }

  async #contentCacheNames(): Promise<string[]> {
    if (this.#cacheStorage === null) {
      return []
    }
    try {
      return (await this.#cacheStorage.keys()).filter(isCacheStorageName)
    } catch {
      return []
    }
  }

  async #requireContentCache(): Promise<Cache> {
    if (this.#cacheStorage === null) {
      throw new Error("当前环境不支持 CacheStorage。")
    }
    return this.#cacheStorage.open(CONTENT_CACHE_NAME)
  }

  async #readContentMeta(
    db: IDBDatabase,
    key: string,
  ): Promise<ContentMetaRecord | null> {
    const tx = db.transaction(READER_CACHE_CONTENT_STORE, "readonly")
    const store = tx.objectStore(READER_CACHE_CONTENT_STORE)
    const record = await requestToPromise<ContentMetaRecord | undefined>(
      store.get(key),
    )
    await transactionDone(tx)
    return record ?? null
  }

  async #updateContentMeta(
    db: IDBDatabase,
    expected: ContentMetaRecord,
    generation: number,
    lastAccess?: number,
  ): Promise<boolean> {
    const tx = db.transaction([READER_CACHE_META_STORE, READER_CACHE_CONTENT_STORE], "readwrite")
    const store = tx.objectStore(READER_CACHE_CONTENT_STORE)
    const done = transactionDone(tx)
    const current = await this.#transactionGeneration(tx)
    const record = await requestToPromise<ContentMetaRecord | undefined>(store.get(expected.key))
    if (record === undefined || current !== generation ||
        record.generation !== expected.generation || record.createdAt !== expected.createdAt) {
      await done
      return false
    }
    if (lastAccess === undefined) {
      await this.#removeCacheRecord(tx, store, record.key, record.bytes)
    } else if (lastAccess > record.lastAccess) {
      store.put({ ...record, lastAccess })
    }
    await done
    return true
  }

  async #deleteContentEntry(
    db: IDBDatabase,
    cache: Cache,
    meta: ContentMetaRecord,
    generation: number,
  ): Promise<void> {
    if (await this.#updateContentMeta(db, meta, generation)) {
      if (await this.currentGeneration() === generation) {
        await cache.delete(contentRequest(meta.key)).catch(() => undefined)
      }
      this.#removeLedgerEntry(READER_CACHE_CONTENT_STORE, meta.key)
    }
  }

  async #transactionGeneration(tx: IDBTransaction): Promise<number> {
    const record = await requestToPromise<MetaRecord | undefined>(
      tx.objectStore(READER_CACHE_META_STORE).get(CACHE_GENERATION_KEY),
    )
    return typeof record?.value === "number" ? Math.floor(record.value) : this.#generation
  }

  async #sharedBudget(tx: IDBTransaction): Promise<CacheLayerUsage | undefined> {
    const record = await requestToPromise<{ value: CacheLayerUsage } | undefined>(
      tx.objectStore(READER_CACHE_META_STORE).get(CACHE_BUDGET_USAGE_KEY),
    )
    return record?.value
  }

  #setSharedBudget(tx: IDBTransaction, value: CacheLayerUsage): IDBRequest<IDBValidKey> {
    return tx.objectStore(READER_CACHE_META_STORE).put({ key: CACHE_BUDGET_USAGE_KEY, value })
  }

  async #existingSize(store: IDBObjectStore, key: string, pdfBytes: number): Promise<number | undefined> {
    if (store.name === READER_CACHE_PDF_STORE) {
      // A canonical PDF key fixes the range length, so replacement needs no blob read.
      const found = await requestToPromise(store.getKey(key))
      return found === undefined ? undefined : pdfBytes
    }
    const record = await requestToPromise<{ bytes: number } | undefined>(store.get(key))
    return record?.bytes
  }

  async #removeCacheRecord(
    tx: IDBTransaction,
    store: IDBObjectStore,
    key: string,
    bytes: number,
  ): Promise<void> {
    const totals = await this.#sharedBudget(tx)
    store.delete(key)
    if (totals !== undefined) {
      this.#setSharedBudget(tx, {
        bytes: Math.max(0, totals.bytes - bytes),
        entries: Math.max(0, totals.entries - 1),
      })
    }
  }

  async #putCacheRecord(
    db: IDBDatabase,
    entry: BudgetEntry,
    record: ContentMetaRecord | PdfChunkRecord | ManifestRecord,
  ): Promise<boolean> {
    const tx = db.transaction(BUDGET_TRANSACTION_STORES, "readwrite")
    const done = transactionDone(tx)
    try {
      const current = await this.#transactionGeneration(tx)
      if (record.generation !== current) {
        await done
        return false
      }
      // A legacy v1 database has no usage row. Seed it once under the same
      // transaction as the first write so different tabs cannot race a baseline.
      let totals = await this.#sharedBudget(tx)
      if (totals === undefined) {
        const existing = await collectBudgetEntries(tx)
        totals = {
          bytes: existing.reduce((total, item) => total + item.bytes, 0),
          entries: existing.length,
        }
      }
      const store = tx.objectStore(entry.store)
      const previousBytes = await this.#existingSize(store, entry.key, entry.bytes)
      const next = {
        bytes: totals.bytes - (previousBytes ?? 0) + entry.bytes,
        entries: totals.entries + (previousBytes === undefined ? 1 : 0),
      }
      if (next.bytes > this.#budget.maxBytes || next.entries > this.#budget.maxEntries) {
        throw new PersistentBudgetExceeded("阅读缓存达到容量上限。")
      }
      await Promise.all([
        requestToPromise(store.put(record)),
        requestToPromise(this.#setSharedBudget(tx, next)),
      ])
      await done
      return true
    } catch (error) {
      // An aborted quota transaction can reject both its write and completion.
      await done.catch(() => undefined)
      throw error
    }
  }

  async #writeBudgetRecord(
    db: IDBDatabase,
    record: PdfChunkRecord | ManifestRecord,
    entry: BudgetEntry,
  ): Promise<CacheWriteResult> {
    const generation = record.generation
    try {
      const written = await this.#retryQuota(db, entry, generation, () =>
        this.#putCacheRecord(db, entry, record),
      )
      if (!written) return { stored: false, reason: "stale-generation" }
    } catch (error) {
      return { stored: false, reason: "storage-error", error: errorMessage(error) }
    }
    // The response no longer occupies a PDF write slot once IndexedDB commits.
    if (entry.store === READER_CACHE_PDF_STORE) {
      void this.#recordWrite(db, entry)
    } else {
      await this.#recordWrite(db, entry)
    }
    return { stored: true, bytes: entry.bytes, generation }
  }

  async #retryQuota(
    db: IDBDatabase,
    entry: BudgetEntry,
    generation: number,
    write: () => Promise<boolean>,
  ): Promise<boolean> {
    try {
      return await write()
    } catch (error) {
      const overBudget = error instanceof PersistentBudgetExceeded
      if (!overBudget && (!(error instanceof DOMException) || error.name !== "QuotaExceededError")) throw error
      const recovered = await this.#queueBudget(() =>
        this.#reclaimQuota(db, entry, generation, overBudget),
      ).catch(() => false)
      if (await this.currentGeneration() !== generation) return false
      if (!recovered) throw error
      return write()
    }
  }

  async #reclaimQuota(
    db: IDBDatabase,
    incoming: BudgetEntry,
    generation: number,
    overBudget: boolean,
  ): Promise<boolean> {
    if (incoming.bytes > this.#budget.maxBytes) return false
    const meta = db.transaction(READER_CACHE_META_STORE, "readonly")
    const [current, shared] = await Promise.all([
      this.#transactionGeneration(meta),
      this.#sharedBudget(meta),
      transactionDone(meta),
    ])
    if (current !== generation || !(await this.#ensureLedger(db))) return false
    let totals = shared
    if (this.#now() - this.#ledgerLoadedAt >= BUDGET_LEDGER_RESEED_MS) {
      if (!(await this.#rebuildLedger(db, true))) return false
      totals = { bytes: this.#ledgerBytes, entries: this.#ledger?.size ?? 0 }
    }

    const cache = await this.#requireContentCache().catch(() => null)
    const pickCandidates = () => this.#oldestBudgetEntries()
      .filter((entry) => (overBudget || entry.bytes > 0) &&
        (entry.store !== incoming.store || entry.key !== incoming.key) &&
        (entry.store !== READER_CACHE_CONTENT_STORE || cache !== null))
      .slice(0, QUOTA_RECOVERY_ENTRY_LIMIT)
    const existing = this.#ledger?.get(budgetEntryKey(incoming.store, incoming.key))
    const requiredBytes = overBudget
      ? Math.max(0, (totals?.bytes ?? this.#ledgerBytes) - (existing?.bytes ?? 0) + incoming.bytes - this.#budget.maxBytes)
      : Math.max(1, incoming.bytes)
    const requiredEntries = overBudget
      ? Math.max(0, (totals?.entries ?? this.#ledger?.size ?? 0) + (existing === undefined ? 1 : 0) - this.#budget.maxEntries)
      : 0
    if (requiredBytes === 0 && requiredEntries === 0) return true

    let candidates = pickCandidates()
    const byteCount = (items: BudgetEntry[]) => items.reduce((total, entry) => total + entry.bytes, 0)
    if (candidates.length < requiredEntries || byteCount(candidates) < requiredBytes) {
      if (!(await this.#rebuildLedger(db))) return false
      candidates = pickCandidates()
    }
    const availableBytes = byteCount(candidates)
    if (candidates.length < requiredEntries || availableBytes < requiredBytes) return false
    // Leave headroom at the configured cap so sequential reads need one LRU
    // pass per group of blocks. Physical quota errors reclaim only the write's bytes.
    const batchBytes = Math.min(QUOTA_RECOVERY_ENTRY_LIMIT * PDF_CHUNK_SIZE, Math.floor(this.#budget.maxBytes / 100))
    const batchEntries = Math.min(QUOTA_RECOVERY_ENTRY_LIMIT, Math.floor(this.#budget.maxEntries / 100))
    const wantedBytes = overBudget && requiredBytes > 0
      ? Math.min(availableBytes, Math.max(requiredBytes, batchBytes)) : requiredBytes
    const wantedEntries = overBudget && requiredEntries > 0
      ? Math.min(candidates.length, Math.max(requiredEntries, batchEntries)) : requiredEntries
    let freed = 0
    let deleted = 0
    for (const entry of candidates) {
      if (await this.#evictBudgetEntry(db, entry, generation, cache).catch(() => false)) {
        freed += entry.bytes
        deleted += 1
        if (freed >= wantedBytes && deleted >= wantedEntries) return true
      }
    }
    return freed >= requiredBytes && deleted >= requiredEntries
  }

  #oldestBudgetEntries(): BudgetEntry[] {
    return [...(this.#ledger?.values() ?? [])].sort((a, b) => a.lastAccess - b.lastAccess)
  }

  async #evictBudgetEntry(
    db: IDBDatabase,
    entry: BudgetEntry,
    generation: number,
    cache: Cache | null,
  ): Promise<boolean> {
    const tx = db.transaction([READER_CACHE_META_STORE, entry.store], "readwrite")
    const done = transactionDone(tx)
    const store = tx.objectStore(entry.store)
    const current = await this.#transactionGeneration(tx)
    if (current !== generation) {
      await done
      return false
    }
    const bytes = await this.#existingSize(store, entry.key, entry.bytes)
    if (bytes === undefined) {
      await done
      this.#removeLedgerEntry(entry.store, entry.key)
      return false
    }
    await this.#removeCacheRecord(tx, store, entry.key, bytes)
    await done
    this.#removeLedgerEntry(entry.store, entry.key)
    if (entry.store === READER_CACHE_CONTENT_STORE && cache !== null) {
      return await this.currentGeneration() === generation && await cache.delete(contentRequest(entry.key))
    }
    return true
  }

  /**
   * 读取三个 store 的预算元数据；只在装载/重建内存账本时调用。
   * 失败返回 null，预算检查按尽力而为处理。
   */
  async #readBudgetEntries(
    db: IDBDatabase,
    reconcileShared = false,
  ): Promise<BudgetEntry[] | null> {
    try {
      const tx = reconcileShared
        ? db.transaction(BUDGET_TRANSACTION_STORES, "readwrite")
        : db.transaction(BUDGET_STORES, "readonly")
      const done = transactionDone(tx)
      const projected = collectBudgetEntries(tx).then(async (entries) => {
        if (reconcileShared) {
          // An already-open, older client may still write v1 without the totals.
          // Calibrate and publish under one transaction with all managed stores.
          await requestToPromise(this.#setSharedBudget(tx, {
            bytes: entries.reduce((total, entry) => total + entry.bytes, 0),
            entries: entries.length,
          }))
        }
        return entries
      })
      const [entries] = await Promise.all([projected, done])
      return entries
    } catch {
      return null
    }
  }

  #replaceLedger(entries: BudgetEntry[]): void {
    const ledger = new Map<string, BudgetEntry>()
    let bytes = 0
    for (const entry of entries) {
      ledger.set(budgetEntryKey(entry.store, entry.key), entry)
      bytes += entry.bytes
    }
    this.#ledger = ledger
    this.#ledgerBytes = bytes
    this.#ledgerLoadedAt = this.#now()
  }

  async #ensureLedger(db: IDBDatabase): Promise<boolean> {
    if (this.#ledger !== null) {
      return true
    }
    if (this.#ledgerLoading === null) {
      this.#ledgerLoading = (async () => {
        const entries = await this.#readBudgetEntries(db)
        if (entries !== null && this.#ledger === null) {
          this.#replaceLedger(entries)
        }
      })()
    }
    const loading = this.#ledgerLoading
    try {
      await loading
    } finally {
      if (this.#ledgerLoading === loading) {
        this.#ledgerLoading = null
      }
    }
    return this.#ledger !== null
  }

  async #rebuildLedger(db: IDBDatabase, reconcileShared = false): Promise<boolean> {
    const entries = await this.#readBudgetEntries(db, reconcileShared)
    if (entries === null) {
      return false
    }
    this.#replaceLedger(entries)
    return true
  }

  /**
   * 账本更新与淘汰串行执行，避免并发写入/重建互相覆盖计数。
   */
  #queueBudget<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#budgetQueue.then(operation, operation)
    this.#budgetQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  #upsertLedger(entry: BudgetEntry): void {
    const ledger = this.#ledger
    if (ledger === null) {
      return
    }
    const key = budgetEntryKey(entry.store, entry.key)
    const existing = ledger.get(key)
    this.#ledgerBytes += entry.bytes - (existing?.bytes ?? 0)
    ledger.set(key, entry)
  }

  #touchLedger(
    store: BudgetEntry["store"],
    key: string,
    lastAccess: number,
  ): void {
    const entry = this.#ledger?.get(budgetEntryKey(store, key))
    if (entry !== undefined) {
      entry.lastAccess = lastAccess
    }
  }

  #removeLedgerEntry(
    store: BudgetEntry["store"],
    key: string,
  ): void {
    const ledger = this.#ledger
    if (ledger === null) {
      return
    }
    const entryKey = budgetEntryKey(store, key)
    const entry = ledger.get(entryKey)
    if (entry === undefined) {
      return
    }
    ledger.delete(entryKey)
    this.#ledgerBytes = Math.max(0, this.#ledgerBytes - entry.bytes)
  }

  /** 读命中最多按层 TTL 的 1/10、且不超过 30s 回写一次 lastAccess。 */
  #accessTouchIntervalMs(): number {
    const maxAge = this.#budget.maxAgeMs
    if (!Number.isFinite(maxAge) || maxAge <= 0) {
      return 0
    }
    return Math.min(
      BUDGET_ACCESS_TOUCH_MAX_MS,
      Math.floor(maxAge / 10),
    )
  }

  /**
   * 写入成功后增量更新账本，并按块数/时间节流执行预算淘汰，
   * 不再在每个 64KiB 块后整库 getAll()。
   */
  async #recordWrite(
    db: IDBDatabase,
    entry: BudgetEntry,
  ): Promise<void> {
    try {
      await this.#queueBudget(async () => {
        if (!(await this.#ensureLedger(db))) {
          return
        }
        this.#upsertLedger(entry)
        this.#budgetWrites += 1
        const now = this.#now()
        const ledger = this.#ledger
        const overBudget =
          ledger !== null &&
          (this.#ledgerBytes > this.#budget.maxBytes ||
            ledger.size > this.#budget.maxEntries)
        if (
          overBudget ||
          this.#budgetWrites >= BUDGET_WRITE_INTERVAL ||
          now - this.#lastBudgetCheck >= BUDGET_TIME_INTERVAL_MS
        ) {
          await this.#enforceBudgetLocked(db)
        }
      })
    } catch {
      // 预算记账失败不阻塞缓存写入；下次写入或 usage() 会重试。
    }
  }

  #hasExpiredEntries(
    ledger: Map<string, BudgetEntry>,
    now: number,
  ): boolean {
    for (const entry of ledger.values()) {
      if (now - entry.lastAccess > this.#budget.maxAgeMs) {
        return true
      }
    }
    return false
  }

  async #enforceBudgetLocked(db: IDBDatabase): Promise<void> {
    const now = this.#now()
    this.#lastBudgetCheck = now
    this.#budgetWrites = 0
    if (!(await this.#ensureLedger(db))) {
      return
    }
    // 账本可能落后于其它标签页；定期重建，避免长期漏记。
    if (now - this.#ledgerLoadedAt >= BUDGET_LEDGER_RESEED_MS) {
      if (!(await this.#rebuildLedger(db, true))) {
        return
      }
    }
    const ledger = this.#ledger
    if (ledger === null) {
      return
    }
    if (
      !this.#hasExpiredEntries(ledger, now) &&
      this.#ledgerBytes <= this.#budget.maxBytes &&
      ledger.size <= this.#budget.maxEntries
    ) {
      return
    }
    const entries = this.#oldestBudgetEntries()
    const cache =
      this.#cacheStorage === null
        ? null
        : await this.#requireContentCache().catch(() => null)
    const generation = await this.currentGeneration()
    for (const entry of entries) {
      const isExpired =
        now - entry.lastAccess > this.#budget.maxAgeMs
      if (
        !isExpired &&
        this.#ledgerBytes <= this.#budget.maxBytes &&
        ledger.size <= this.#budget.maxEntries
      ) {
        break
      }
      try {
        await this.#evictBudgetEntry(db, entry, generation, cache)
      } catch {
        // 单条淘汰失败不阻塞其它条目；下次写入再重试。
      }
    }
  }
}
