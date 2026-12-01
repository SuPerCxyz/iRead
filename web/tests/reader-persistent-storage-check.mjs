import assert from "node:assert/strict"

export async function checkPersistentReaderStorage(page) {
  const result = await page.evaluate(async () => {
    const { PDF_CHUNK_SIZE, ReaderPersistentCache } = await import(
      "/src/features/reader/cache/persistent-cache.ts"
    )
    const { pdfRangeKey, resourceKeyId } = await import("/src/features/reader/cache/resource-key.ts")
    const request = (operation) => new Promise((resolve, reject) => {
      operation.onsuccess = () => resolve(operation.result)
      operation.onerror = () => reject(operation.error)
    })
    const finished = (tx) => new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    const fileVersion = "a".repeat(64)
    const key = (start, length) => pdfRangeKey("book-persistent", fileVersion, start, start + length - 1)
    const now = Date.now()
    const legacyDbName = "iread-reader-cache-legacy-v1"
    const opening = indexedDB.open(legacyDbName, 1)
    opening.onupgradeneeded = () => {
      const db = opening.result
      db.createObjectStore("meta", { keyPath: "key" })
      db.createObjectStore("contentMeta", { keyPath: "key" }).createIndex("lastAccess", "lastAccess")
      db.createObjectStore("pdfChunks", { keyPath: "key" }).createIndex("lastAccess", "lastAccess")
      db.createObjectStore("manifests", { keyPath: "bookId" }).createIndex("lastAccess", "lastAccess")
    }
    const legacyDb = await request(opening)
    const seed = legacyDb.transaction(["meta", "pdfChunks", "manifests"], "readwrite")
    const seedDone = finished(seed)
    seed.objectStore("meta").put({ key: "cacheGeneration", value: 0 })
    const chunks = seed.objectStore("pdfChunks")
    const count = 256
    const bytes = new Uint8Array(PDF_CHUNK_SIZE).fill(7)
    const totalBytes = count * PDF_CHUNK_SIZE + 3
    for (let i = 0; i < count; i += 1) {
      const range = key(i * PDF_CHUNK_SIZE, PDF_CHUNK_SIZE)
      chunks.put({
        key: resourceKeyId(range), bookId: range.bookId, fileVersion, ...range.range,
        bytes, byteLength: bytes.length, totalBytes, contentType: "application/pdf",
        etag: `"${fileVersion}"`, createdAt: now, lastAccess: now, generation: 0,
      })
    }
    const tail = key(count * PDF_CHUNK_SIZE, 3)
    chunks.put({
      key: resourceKeyId(tail), bytes: new Uint8Array([1, 2, 3]), byteLength: 3,
      totalBytes, lastAccess: now, generation: 0,
    })
    chunks.put({ key: "legacy-malformed-key", bytes: new Uint8Array(2), byteLength: 2, lastAccess: now })
    seed.objectStore("manifests").put({
      bookId: "book-persistent", manifest: { body: "kept" }, bytes: 15, lastAccess: now, generation: 0,
    })
    await seedDone
    legacyDb.close()

    const legacy = new ReaderPersistentCache({ dbName: legacyDbName, tier: "mobile" })
    const originalGetAll = IDBObjectStore.prototype.getAll
    const originalGet = IDBObjectStore.prototype.get
    let singlePdfGets = 0
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === "pdfChunks" || this.name === "manifests") {
        throw new Error("Payload scanning is forbidden in L3 usage")
      }
      return originalGetAll.apply(this, args)
    }
    IDBObjectStore.prototype.get = function (...args) {
      if (this.name === "pdfChunks") singlePdfGets += 1
      return originalGet.apply(this, args)
    }
    let legacyUsage
    try {
      legacyUsage = await legacy.usage()
    } finally {
      IDBObjectStore.prototype.getAll = originalGetAll
      IDBObjectStore.prototype.get = originalGet
    }
    const old = await legacy.readPdfChunk(key(0, PDF_CHUNK_SIZE))
    const readTail = await legacy.readPdfChunk(tail)
    const unchangedVersion = (await indexedDB.databases()).find(({ name }) => name === legacyDbName)?.version
    const later = key(totalBytes, 1)
    await legacy.writePdfChunk({
      key: later, range: later.range, bytes: new Uint8Array(1), status: 206, generation: 0,
    })
    const legacySnapshot = await request(indexedDB.open(legacyDbName, 1))
    const legacyTotals = await request(legacySnapshot.transaction("meta").objectStore("meta").get("cacheBudgetUsage"))
    legacySnapshot.close()

    const putBeforeAbort = IDBObjectStore.prototype.put
    let asyncAbort = false
    let rejectedUsage
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.transaction.db.name === legacyDbName && this.name === "meta" && value.key === "cacheBudgetUsage") {
        this.transaction.addEventListener("abort", () => { asyncAbort = true }, { once: true })
        // An existing totals row makes add fail asynchronously and abort the transaction.
        return this.add(value)
      }
      return putBeforeAbort.call(this, value, ...args)
    }
    try {
      rejectedUsage = await legacy.usage().then(() => false, () => true)
    } finally {
      IDBObjectStore.prototype.put = putBeforeAbort
    }
    const recoveredUsage = await legacy.usage()
    legacy.close()

    const offlineOpening = indexedDB.open("iread-offline-books-v1", 1)
    offlineOpening.onupgradeneeded = () => {
      for (const name of ["books", "resources", "attempts"]) offlineOpening.result.createObjectStore(name)
    }
    const offline = await request(offlineOpening)
    const offlineSeed = offline.transaction("resources", "readwrite")
    const offlineDone = finished(offlineSeed)
    offlineSeed.objectStore("resources").put(new Blob(["keep downloaded bytes"]), ["downloaded", "content"])
    await offlineDone

    const originalPut = IDBObjectStore.prototype.put
    const quotaCase = async (kind) => {
      let clock = now
      const dbName = `iread-reader-cache-quota-${kind}`
      const cache = new ReaderPersistentCache({ dbName, now: () => clock })
      const other = new ReaderPersistentCache({ dbName })
      const generation = await cache.currentGeneration()
      await other.open()
      const write = (offset, length) => {
        const range = key(offset, length)
        return cache.writePdfChunk({
          key: range, range: range.range, bytes: new Uint8Array(length), status: 206, generation,
        })
      }
      await write(0, kind === "insufficient" ? 1 : 8)
      clock += 1
      await write(8, kind === "insufficient" ? 1 : 8)
      clock += 1
      let attempts = 0
      let advancing
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (this.name === "pdfChunks" && value.key === resourceKeyId(key(16, 8))) {
          attempts += 1
          if (attempts === 1 || kind === "insufficient") {
            if (kind === "generation") advancing = other.advanceGeneration()
            throw new DOMException("test storage limit", "QuotaExceededError")
          }
        }
        return originalPut.call(this, value, ...args)
      }
      let result
      try {
        result = await write(16, 8)
        await advancing
      } finally {
        IDBObjectStore.prototype.put = originalPut
      }
      const snapshot = await request(indexedDB.open(dbName, 1))
      const records = await request(snapshot.transaction("pdfChunks").objectStore("pdfChunks").getAllKeys())
      snapshot.close()
      cache.close()
      other.close()
      return { result, attempts, records }
    }
    const quota = await quotaCase("success")
    const insufficient = await quotaCase("insufficient")
    const generation = await quotaCase("generation")

    const sharedDb = "iread-reader-cache-shared-limit"
    const sharedOptions = {
      dbName: sharedDb, budget: { maxBytes: 32, maxEntries: 4, maxAgeMs: 60_000 },
    }
    const writerA = new ReaderPersistentCache(sharedOptions)
    const writerB = new ReaderPersistentCache(sharedOptions)
    await Promise.all([writerA.open(), writerB.open()])
    const sharedGeneration = await writerA.currentGeneration()
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) => {
      const range = key(index * 8, 8)
      const writer = index % 2 === 0 ? writerA : writerB
      return writer.writePdfChunk({
        key: range, range: range.range, bytes: new Uint8Array(8), status: 206, generation: sharedGeneration,
      })
    }))
    // Inspect storage before usage() can reconcile it or evict anything.
    const sharedSnapshot = await request(indexedDB.open(sharedDb, 1))
    const sharedTransaction = sharedSnapshot.transaction(["pdfChunks", "meta"])
    const [actualRecords, sharedTotals] = await Promise.all([
      request(sharedTransaction.objectStore("pdfChunks").getAll()),
      request(sharedTransaction.objectStore("meta").get("cacheBudgetUsage")),
    ])
    sharedSnapshot.close()
    const sharedCleared = await writerA.clearContent()
    const staleRange = key(128, 8)
    const staleAfterClear = await writerB.writePdfChunk({
      key: staleRange, range: staleRange.range, bytes: new Uint8Array(8), status: 206, generation: sharedGeneration,
    })
    const oldClient = await request(indexedDB.open(sharedDb, 1))
    const oldWrite = oldClient.transaction("pdfChunks", "readwrite")
    const oldWriteDone = finished(oldWrite)
    oldWrite.objectStore("pdfChunks").put({
      key: resourceKeyId(staleRange), bytes: new Uint8Array(8), byteLength: 8,
      generation: sharedCleared.generation, lastAccess: now,
    })
    await oldWriteDone
    const measuredLegacy = await writerB.usage()
    const calibrated = await request(oldClient.transaction("meta").objectStore("meta").get("cacheBudgetUsage"))
    oldClient.close()
    writerA.close()
    writerB.close()

    const batchOptions = {
      dbName: "iread-reader-cache-batch-limit",
      budget: { maxBytes: 4_096, maxEntries: 600, maxAgeMs: 60_000 },
    }
    const batched = new ReaderPersistentCache(batchOptions)
    await batched.open()
    const rawBatch = await request(indexedDB.open(batchOptions.dbName, 1))
    const seedFull = rawBatch.transaction("pdfChunks", "readwrite")
    const seedFullDone = finished(seedFull)
    for (let i = 0; i < 512; i += 1) {
      seedFull.objectStore("pdfChunks").put({
        key: resourceKeyId(key(i * 8, 8)), bytes: new Uint8Array(8), byteLength: 8,
        generation: 0, lastAccess: now + i,
      })
    }
    await seedFullDone
    await batched.usage()
    let budgetScans = 0
    const originalOpenKeyCursor = IDBIndex.prototype.openKeyCursor
    IDBIndex.prototype.openKeyCursor = function (...args) {
      if (this.objectStore.name === "pdfChunks") budgetScans += 1
      return originalOpenKeyCursor.apply(this, args)
    }
    let firstPressure, afterPressure, lastPressure
    const writeBatchChunk = (i) => {
      const range = key(i * 8, 8)
      return batched.writePdfChunk({
        key: range, range: range.range, bytes: new Uint8Array(8), status: 206, generation: 0,
      })
    }
    try {
      firstPressure = await writeBatchChunk(512)
      afterPressure = (await request(rawBatch.transaction("meta").objectStore("meta").get("cacheBudgetUsage"))).value
      for (let i = 513; i < 517; i += 1) lastPressure = await writeBatchChunk(i)
    } finally {
      IDBIndex.prototype.openKeyCursor = originalOpenKeyCursor
    }
    rawBatch.close()
    batched.close()
    const downloaded = await request(offline.transaction("resources").objectStore("resources").get(["downloaded", "content"]))
    offline.close()

    return {
      legacyUsage, legacyTotals: legacyTotals.value, expectedBytes: totalBytes + 2, expectedEntries: count + 2,
      unchangedVersion, singlePdfGets, oldRead: old?.bytes[0], tailRead: [...(readTail?.bytes ?? [])],
      abortedUsage: { asyncAbort, rejectedUsage, recovered: recoveredUsage.total },
      quota, insufficient, generation,
      quotaKeys: [resourceKeyId(key(0, 8)), resourceKeyId(key(8, 8)), resourceKeyId(key(16, 8))],
      shared: {
        totals: sharedTotals.value, successfulWrites: results.filter(entry => entry.stored).length,
        bytes: actualRecords.reduce((sum, record) => sum + record.bytes.byteLength, 0),
        entries: actualRecords.length, cleared: sharedCleared.remaining, staleAfterClear,
        calibrated: calibrated.value, measuredLegacy: measuredLegacy.total,
      },
      batch: { firstPressure, afterPressure, lastPressure, budgetScans },
      offline: await downloaded.text(),
    }
  })
  assert.equal(result.unchangedVersion, 1)
  assert.equal(result.singlePdfGets, 1, "only the malformed legacy key should read a PDF value")
  assert.deepEqual(result.legacyUsage.pdfChunks, { bytes: result.expectedBytes, entries: result.expectedEntries })
  assert.deepEqual(result.legacyUsage.manifests, { bytes: 15, entries: 1 })
  assert.deepEqual(result.legacyTotals, { bytes: result.expectedBytes + 16, entries: result.expectedEntries + 2 })
  assert.equal(result.abortedUsage.asyncAbort, true)
  assert.equal(result.abortedUsage.rejectedUsage, true)
  assert.deepEqual(result.abortedUsage.recovered, result.legacyTotals)
  assert.equal(result.oldRead, 7)
  assert.deepEqual(result.tailRead, [1, 2, 3])
  assert.equal(result.quota.attempts, 2)
  assert.equal(result.quota.result.stored, true)
  assert.deepEqual(new Set(result.quota.records), new Set(result.quotaKeys.slice(1)))
  assert.equal(result.insufficient.attempts, 1)
  assert.equal(result.insufficient.result.reason, "storage-error")
  assert.equal(result.insufficient.records.length, 2)
  assert.equal(result.generation.attempts, 1)
  assert.equal(result.generation.result.reason, "stale-generation")
  assert.deepEqual(new Set(result.generation.records), new Set(result.quotaKeys.slice(0, 2)))
  assert.ok(result.shared.successfulWrites > 4)
  assert.ok(result.shared.bytes <= 32 && result.shared.entries <= 4)
  assert.deepEqual(result.shared.totals, { bytes: result.shared.bytes, entries: result.shared.entries })
  assert.deepEqual(result.shared.cleared, { bytes: 0, entries: 0 })
  assert.equal(result.shared.staleAfterClear.reason, "stale-generation")
  assert.deepEqual(result.shared.calibrated, { bytes: 8, entries: 1 })
  assert.deepEqual(result.shared.measuredLegacy, result.shared.calibrated)
  assert.equal(result.batch.firstPressure.stored, true)
  assert.equal(result.batch.lastPressure.stored, true)
  assert.ok(result.batch.afterPressure.entries < 512 && result.batch.afterPressure.entries >= 480)
  assert.equal(result.batch.budgetScans, 0)
  assert.equal(result.offline, "keep downloaded bytes")
  console.log(`[E2E] v1 PDF usage=${result.expectedBytes}B, entries=${result.expectedEntries}, 只读 1 条旧异常记录；回收重试、空间不足与跨缓存代际通过`)
}
