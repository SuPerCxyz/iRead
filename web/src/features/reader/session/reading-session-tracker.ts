import {
  locatorPage,
  type ReaderLocation,
  type ReaderProfile,
} from "../types"

import type { ReadingSessionTransport } from "./reading-session-api"
import {
  createLocalReadingSessionQueue,
  newClientSessionId,
  type QueuedReadingSession,
  type ReadingSessionQueue,
} from "./reading-session-queue"

/**
 * 阅读会话计时。
 *
 * 计时口径：
 * - 只有页面可见、且（文档获得焦点或最近有交互）时才累计有效时长；
 * - 无交互超过 5 分钟视为空闲，停止累计，下一次交互恢复；
 * - 每 60 秒心跳结算一次，单次上报 0–1800 秒，到 1800 秒立即再结算；
 * - 页面隐藏立即结算，隐藏期间不计时；pagehide/卸载时结算并 keepalive；
 * - 同一次阅读在心跳前卸载时只结算一次；失败只记录，不阻塞阅读。
 *
 * 所有依赖均可注入，便于在 Vitest 中控制时钟与生命周期。
 */

export const READING_SESSION_HEARTBEAT_MS = 60_000
export const READING_SESSION_IDLE_MS = 5 * 60_000
export const READING_SESSION_MAX_SECONDS = 1800
export const READING_SESSION_TICK_MS = 1_000
/** 单次 tick 最多累计 5 秒，避免休眠唤醒/定时器跳跃虚增时长。 */
const MAX_TICK_DELTA_MS = 5_000

export type ReadingSessionFlushReason =
  | "heartbeat"
  | "hidden"
  | "pagehide"
  | "cap"
  | "dispose"

export interface ReadingSessionFlushOptions {
  keepalive?: boolean
}

export interface ReadingSessionVisibilityTarget {
  readonly visibilityState: DocumentVisibilityState
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

export interface ReadingSessionTrackerOptions {
  bookId: string
  profile: () => ReaderProfile
  transport: ReadingSessionTransport
  queue?: ReadingSessionQueue
  now?: () => number
  /** 心跳间隔；默认 60s，仅测试需要覆盖。 */
  heartbeatMs?: number
  setInterval?: (callback: () => void, delayMs: number) => unknown
  clearInterval?: (handle: unknown) => void
  visibilityTarget?: ReadingSessionVisibilityTarget | null
  focusState?: () => boolean
  onlineState?: () => boolean
  windowTarget?: {
    addEventListener(
      type: string,
      listener: () => void,
      options?: AddEventListenerOptions | boolean,
    ): void
    removeEventListener(
      type: string,
      listener: () => void,
      options?: AddEventListenerOptions | boolean,
    ): void
  } | null
  onEvent?: (event: string, detail?: Record<string, unknown>) => void
}

function defaultNow(): number {
  return Date.now()
}

function defaultFocus(): boolean {
  if (typeof document === "undefined") {
    return true
  }
  if (typeof document.hasFocus !== "function") {
    return true
  }
  return document.hasFocus()
}

function defaultOnline(): boolean {
  if (typeof navigator === "undefined") {
    return true
  }
  return navigator.onLine !== false
}

function defaultVisibility(): ReadingSessionVisibilityTarget | null {
  if (typeof document === "undefined") {
    return null
  }
  return document
}

function defaultWindowTarget(): NonNullable<
  ReadingSessionTrackerOptions["windowTarget"]
> | null {
  return typeof window === "undefined" ? null : window
}

export class ReadingSessionTracker {
  readonly #bookId: string
  readonly #profile: () => ReaderProfile
  readonly #transport: ReadingSessionTransport
  readonly #queue: ReadingSessionQueue
  readonly #now: () => number
  readonly #heartbeatMs: number
  readonly #setInterval: (callback: () => void, delayMs: number) => unknown
  readonly #clearInterval: (handle: unknown) => void
  readonly #visibilityTarget: ReadingSessionVisibilityTarget | null
  readonly #focusState: () => boolean
  readonly #onlineState: () => boolean
  readonly #windowTarget: NonNullable<
    ReadingSessionTrackerOptions["windowTarget"]
  > | null
  readonly #onEvent: ReadingSessionTrackerOptions["onEvent"]

  #timer: unknown = null
  #started = false
  #disposed = false
  #visible = true
  #lastTickAt = 0
  #lastInteractionAt = 0
  #reportStartAt = 0
  #accruedMs = 0
  #pagesAccumulated = 0
  #epubMoved = false
  #lastPage: number | null = null
  #lastSpineIndex: number | null = null
  #draining = false
  #bound = false

  #onVisibility: (() => void) | null = null
  #onPageHide: (() => void) | null = null
  #onPageShow: (() => void) | null = null
  #onOnline: (() => void) | null = null
  #onInteraction: (() => void) | null = null

  constructor(options: ReadingSessionTrackerOptions) {
    this.#bookId = options.bookId
    this.#profile = options.profile
    this.#transport = options.transport
    this.#queue = options.queue ?? createLocalReadingSessionQueue()
    this.#now = options.now ?? defaultNow
    this.#heartbeatMs = Math.max(
      1_000,
      options.heartbeatMs ?? READING_SESSION_HEARTBEAT_MS,
    )
    this.#setInterval =
      options.setInterval ??
      ((callback, delayMs) =>
        globalThis.setInterval(callback, delayMs))
    this.#clearInterval =
      options.clearInterval ??
      ((handle) => {
        globalThis.clearInterval(handle as ReturnType<typeof setInterval>)
      })
    this.#visibilityTarget =
      options.visibilityTarget !== undefined
        ? options.visibilityTarget
        : defaultVisibility()
    this.#focusState = options.focusState ?? defaultFocus
    this.#onlineState = options.onlineState ?? defaultOnline
    this.#windowTarget =
      options.windowTarget !== undefined
        ? options.windowTarget
        : defaultWindowTarget()
    this.#onEvent = options.onEvent
  }

  get bookId(): string {
    return this.#bookId
  }

  start(): void {
    if (this.#started || this.#disposed) {
      return
    }
    this.#started = true
    this.#bind()
    this.#lastTickAt = this.#now()
    this.#lastInteractionAt = this.#lastTickAt
    this.#reportStartAt = this.#lastTickAt
    this.#visible = this.#visibilityTarget?.visibilityState !== "hidden"
    this.#timer = this.#setInterval(() => this.#tick(), READING_SESSION_TICK_MS)
    // 上次离线留下的会话只补报未发送过的那部分；发送失败即丢弃。
    void this.#drainQueue()
    this.#emit("start", { visible: this.#visible })
  }

  /** 用户交互（翻页/滚动/点击/键盘），也由 EPUB iframe 转发。 */
  markInteraction(): void {
    if (this.#disposed) {
      return
    }
    this.#lastInteractionAt = this.#now()
  }

  /**
   * 位置变化进入会话统计：
   * - PDF/漫画累计页码差绝对值；
   * - EPUB 只折算 0/1，避免用百分比伪造页数。
   */
  observeLocation(location: ReaderLocation): void {
    if (!this.#started || this.#disposed) {
      return
    }
    this.markInteraction()
    const page = locatorPage(location)
    if (page !== null) {
      if (this.#lastPage !== null && page !== this.#lastPage) {
        this.#pagesAccumulated += Math.abs(page - this.#lastPage)
      }
      this.#lastPage = page
      return
    }
    if (location.locatorType !== "epub-cfi" && location.locatorType !== "epub-anchor") {
      return
    }
    const spineIndex = location.locatorPayload.spineIndex
    // 只按章节变化折算 0/1：章节内百分比滚动无法可靠换算成页，
    // 不做近似换算，避免虚报阅读页数。
    if (this.#lastSpineIndex !== null && spineIndex !== this.#lastSpineIndex) {
      this.#epubMoved = true
    }
    this.#lastSpineIndex = spineIndex
  }

  /** 结算当前有效时长并发起上报；返回是否真的产生了上报。 */
  async flush(
    reason: ReadingSessionFlushReason,
    options: ReadingSessionFlushOptions = {},
  ): Promise<boolean> {
    const now = this.#now()
    if (this.#disposed && reason !== "dispose" && reason !== "pagehide") {
      return false
    }
    const seconds = Math.min(
      READING_SESSION_MAX_SECONDS,
      Math.floor(Math.max(0, this.#accruedMs) / 1000),
    )
    if (seconds <= 0) {
      return false
    }
    const startedAtMs = this.#reportStartAt
    const endedAtMs = Math.max(now, startedAtMs + 1000)
    const pagesDelta = this.#epubDelta()
    const report = {
      bookId: this.#bookId,
      profile: this.#profile(),
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      durationSeconds: seconds,
      pagesDelta,
    }
    const consumedMs = seconds * 1000
    this.#accruedMs = Math.max(0, this.#accruedMs - consumedMs)
    this.#reportStartAt = now
    this.#pagesAccumulated = 0
    this.#epubMoved = false
    this.#emit("flush", {
      reason,
      durationSeconds: seconds,
      pagesDelta,
      keepalive: options.keepalive === true,
    })
    if (!this.#onlineState()) {
      this.#enqueue(report)
      this.#log("已离线，阅读会话保存在本机待补报。")
      return true
    }
    try {
      await this.#transport.send(report, {
        keepalive: options.keepalive === true,
      })
      this.#emit("sent", {
        reason,
        durationSeconds: seconds,
        pagesDelta,
      })
      return true
    } catch (error) {
      // 后端没有幂等键：发送失败不能重试，否则会重复计时。
      this.#log(`发送失败，已丢弃：${errorMessage(error)}`)
      this.#emit("failed", {
        reason,
        durationSeconds: seconds,
        message: errorMessage(error),
      })
      return false
    }
  }

  /** 停止计时并结算。切换书籍或卸载时调用。 */
  async dispose(): Promise<void> {
    if (this.#disposed) {
      return
    }
    // 先置位阻止定时器/其它 flush 重入，再允许本次 dispose 结算。
    this.#disposed = true
    if (this.#timer !== null) {
      this.#clearInterval(this.#timer)
      this.#timer = null
    }
    this.#unbind()
    const keepalive = this.#visibilityTarget?.visibilityState === "hidden"
    try {
      await this.flush("dispose", { keepalive })
    } finally {
      this.#accruedMs = 0
      this.#emit("dispose")
    }
  }

  #epubDelta(): number {
    if (this.#lastPage !== null) {
      return Math.min(100_000, this.#pagesAccumulated)
    }
    return this.#epubMoved ? 1 : 0
  }

  #tick(): void {
    if (this.#disposed) {
      return
    }
    const now = this.#now()
    const delta = Math.min(
      MAX_TICK_DELTA_MS,
      Math.max(0, now - this.#lastTickAt),
    )
    this.#lastTickAt = now
    const counting = this.#counting(now)
    if (counting) {
      this.#accruedMs += delta
    } else if (
      this.#accruedMs === 0 &&
      now - this.#lastInteractionAt > READING_SESSION_IDLE_MS
    ) {
      // 长时间空闲且没有待上报时长：前移上报窗口，恢复阅读后从新的
      // 60s 窗口开始，不补发空闲期间的短会话。
      this.#reportStartAt = now
    }
    if (this.#accruedMs >= READING_SESSION_MAX_SECONDS * 1000) {
      void this.flush("cap")
      return
    }
    if (
      this.#accruedMs > 0 &&
      now - this.#reportStartAt >= this.#heartbeatMs
    ) {
      void this.flush("heartbeat")
    }
  }

  #counting(now: number): boolean {
    // 口径：可见 + 无 5 分钟空闲 + 文档获得焦点，三者同时满足才计时。
    return (
      this.#visible &&
      now - this.#lastInteractionAt <= READING_SESSION_IDLE_MS &&
      this.#focusState()
    )
  }

  #enqueue(report: {
    bookId: string
    profile: ReaderProfile
    startedAt: string
    endedAt: string
    durationSeconds: number
    pagesDelta: number
  }): void {
    const record: QueuedReadingSession = {
      ...report,
      clientSessionId: newClientSessionId(),
      queuedAt: new Date(this.#now()).toISOString(),
    }
    if (!this.#queue.add(record)) {
      this.#log("本机阅读会话队列不可用，本次上报已丢弃。")
    }
  }

  async #drainQueue(): Promise<void> {
    if (this.#draining || this.#disposed) {
      return
    }
    this.#draining = true
    try {
      const records = this.#queue.takeAll()
      for (let index = 0; index < records.length; index += 1) {
        const record = records[index]
        if (this.#disposed) {
          // 页面在补报前被销毁：未发送的记录放回队列，下次继续。
          for (const pending of records.slice(index)) {
            this.#queue.add(pending)
          }
          return
        }
        if (!this.#onlineState()) {
          // 仍然离线：按原顺序放回，下次在线再补报。
          for (const pending of records.slice(index)) {
            this.#queue.add(pending)
          }
          return
        }
        try {
          await this.#transport.send({
            bookId: record.bookId,
            profile: record.profile,
            startedAt: record.startedAt,
            endedAt: record.endedAt,
            durationSeconds: record.durationSeconds,
            pagesDelta: record.pagesDelta,
          })
          this.#emit("backfilled", {
            clientSessionId: record.clientSessionId,
            durationSeconds: record.durationSeconds,
          })
        } catch (error) {
          this.#log(`补报失败，已丢弃：${errorMessage(error)}`)
        }
      }
    } finally {
      this.#draining = false
    }
  }

  #bind(): void {
    if (this.#bound) {
      return
    }
    this.#bound = true
    const visibility = this.#visibilityTarget
    if (visibility !== null) {
      this.#onVisibility = () => this.#handleVisibility()
      visibility.addEventListener("visibilitychange", this.#onVisibility)
    }
    const target = this.#windowTarget
    if (target !== null) {
      this.#onPageHide = () => {
        this.#visible = false
        void this.flush("pagehide", { keepalive: true })
      }
      target.addEventListener("pagehide", this.#onPageHide)
      // bfcache 恢复可能不触发 visibilitychange：同步恢复计时窗口。
      this.#onPageShow = () => {
        if (this.#visibilityTarget?.visibilityState === "hidden") {
          return
        }
        this.#visible = true
        const now = this.#now()
        this.#lastTickAt = now
        this.#lastInteractionAt = now
        this.#reportStartAt = now
        void this.#drainQueue()
        this.#emit("resume")
      }
      target.addEventListener("pageshow", this.#onPageShow)
      this.#onOnline = () => {
        void this.#drainQueue()
      }
      target.addEventListener("online", this.#onOnline)
      this.#onInteraction = () => this.markInteraction()
      for (const type of [
        "pointerdown",
        "keydown",
        "wheel",
        "touchstart",
        "scroll",
      ]) {
        target.addEventListener(type, this.#onInteraction, {
          capture: true,
          passive: true,
        })
      }
    }
  }

  #unbind(): void {
    if (!this.#bound) {
      return
    }
    this.#bound = false
    const visibility = this.#visibilityTarget
    if (visibility !== null && this.#onVisibility !== null) {
      visibility.removeEventListener("visibilitychange", this.#onVisibility)
    }
    const target = this.#windowTarget
    if (target !== null) {
      if (this.#onPageHide !== null) {
        target.removeEventListener("pagehide", this.#onPageHide)
      }
      if (this.#onPageShow !== null) {
        target.removeEventListener("pageshow", this.#onPageShow)
      }
      if (this.#onOnline !== null) {
        target.removeEventListener("online", this.#onOnline)
      }
      if (this.#onInteraction !== null) {
        for (const type of [
          "pointerdown",
          "keydown",
          "wheel",
          "touchstart",
          "scroll",
        ]) {
          target.removeEventListener(type, this.#onInteraction, {
            capture: true,
          })
        }
      }
    }
    this.#onVisibility = null
    this.#onPageHide = null
    this.#onPageShow = null
    this.#onOnline = null
    this.#onInteraction = null
  }

  #handleVisibility(): void {
    const hidden = this.#visibilityTarget?.visibilityState === "hidden"
    if (hidden) {
      if (!this.#visible) {
        return
      }
      this.#visible = false
      // 隐藏后不再计时；已累计的部分立即结算一次，避免丢失。
      void this.flush("hidden", { keepalive: true })
      return
    }
    if (this.#visible) {
      return
    }
    this.#visible = true
    const now = this.#now()
    this.#lastTickAt = now
    this.#lastInteractionAt = now
    this.#reportStartAt = now
    this.#emit("resume")
  }

  #emit(event: string, detail?: Record<string, unknown>): void {
    this.#onEvent?.(event, detail)
  }

  #log(message: string): void {
    console.warn(`[iRead] ${message}`)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
