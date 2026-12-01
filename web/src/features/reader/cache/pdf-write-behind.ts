import type { ReaderPersistentCache } from "./persistent-cache"

/** 分块以 64 KiB 为上限，最多暂存 4 MiB，仅四个同时提交。 */
export const PDF_WRITE_BEHIND_LIMIT = 64
const PDF_WRITE_CONCURRENCY = 4

type PdfChunkWriteInput = Omit<
  Parameters<ReaderPersistentCache["writePdfChunk"]>[0],
  "generation"
> & {
  /**
   * 在发起 Range 请求时就开始读取 generation，但不阻塞字节返回；
   * 真正写入前再等待结果，写入层仍会校验 generation 是否前进。
   */
  generation: number | Promise<number>
}

export interface PdfWriteBehindStats {
  pending: number
  stored: number
  failed: number
  dropped: number
}

const writeBehindQueues = new WeakMap<
  ReaderPersistentCache,
  PdfChunkWriteBehind
>()

/**
 * PDF Range 块的持久化写队列。
 *
 * PDF.js 只关心拿到的字节；IndexedDB 写入是尽力而为的旁路。若每次读取
 * 都 `await writePdfChunk`，缓存层的预算整理或慢磁盘会直接拖住首开。
 * 这里限制同时挂起的写入数量，超出时丢弃新写入（内存缓存仍然有效），
 * 写入失败或 generation 过期也只记入统计，不影响本次读取。
 */
export class PdfChunkWriteBehind {
  readonly #persistent: ReaderPersistentCache
  readonly #limit: number
  readonly #queued: PdfChunkWriteInput[] = []
  readonly #idleWaiters: Array<() => void> = []
  #active = 0
  #stored = 0
  #failed = 0
  #dropped = 0
  #accepting = true

  constructor(
    persistent: ReaderPersistentCache,
    limit = PDF_WRITE_BEHIND_LIMIT,
  ) {
    this.#persistent = persistent
    this.#limit = Math.max(1, limit)
  }

  /** 入队并立即返回；队列饱和时丢弃本次写入并返回 false。 */
  enqueue(input: PdfChunkWriteInput): boolean {
    if (!this.#accepting || this.#active + this.#queued.length >= this.#limit) {
      this.#dropped += 1
      return false
    }
    this.#queued.push(input)
    this.#pump()
    return true
  }

  #pump(): void {
    while (this.#active < PDF_WRITE_CONCURRENCY && this.#queued.length > 0) {
      const item = this.#queued.shift()
      if (item === undefined) break
      this.#active += 1
      void this.#run(item).finally(() => {
        this.#active -= 1
        this.#pump()
      })
    }
    if (this.#active === 0 && this.#queued.length === 0) {
      for (const resolve of this.#idleWaiters.splice(0)) {
        resolve()
      }
    }
  }

  stats(): PdfWriteBehindStats {
    return {
      pending: this.#active + this.#queued.length,
      stored: this.#stored,
      failed: this.#failed,
      dropped: this.#dropped,
    }
  }

  seal(): void {
    this.#accepting = false
  }

  discardQueued(): void {
    this.#dropped += this.#queued.length
    this.#queued.length = 0
  }

  /** 等待当前队列清空；测试或卸载前的可选钩子。 */
  async idle(): Promise<void> {
    if (this.#active === 0 && this.#queued.length === 0) {
      return
    }
    await new Promise<void>((resolve) => {
      this.#idleWaiters.push(resolve)
    })
  }

  async #run(input: PdfChunkWriteInput): Promise<void> {
    try {
      const { generation, ...rest } = input
      const result = await this.#persistent.writePdfChunk({
        ...rest,
        generation: await generation,
      })
      if (result.stored) {
        this.#stored += 1
        return
      }
      // generation 前进后旧块被拒绝是正常淘汰，不计为失败。
      if (result.reason !== "stale-generation") {
        this.#failed += 1
      }
    } catch {
      this.#failed += 1
    }
  }
}

/** 同一持久缓存实例共享一个有界写队列。 */
export function pdfChunkWriteBehind(
  persistent: ReaderPersistentCache,
): PdfChunkWriteBehind {
  let queue = writeBehindQueues.get(persistent)
  if (queue === undefined) {
    queue = new PdfChunkWriteBehind(persistent)
    writeBehindQueues.set(persistent, queue)
  }
  return queue
}

const PDF_WRITE_CLOSE_TIMEOUT_MS = 1_000

export function closeAfterPdfChunkWrites(cache: ReaderPersistentCache): void {
  const queue = writeBehindQueues.get(cache)
  if (queue === undefined || queue.stats().pending === 0) {
    queue?.seal()
    cache.close()
    return
  }
  queue.seal()
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    queue.discardQueued()
    cache.close()
  }
  const timeout = setTimeout(close, PDF_WRITE_CLOSE_TIMEOUT_MS)
  void queue.idle().then(close)
}
