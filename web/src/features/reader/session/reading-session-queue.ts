import { isRecord } from "@/lib/api"

import type { ReaderProfile } from "../types"

/**
 * 离线阅读会话队列。
 *
 * 服务端不提供幂等键且 sessionId 由服务端生成，因此这里只保存
 * “尚未发送过”的会话：补报前先整体取出并清空队列，再逐个发送；
 * 发送失败直接记录并丢弃，绝不重新入队。这样同一段阅读最多发送
 * 一次，不会因为重试而重复计时。
 */

export const READING_SESSION_QUEUE_KEY = "iread.reading-session-outbox.v1"
export const READING_SESSION_QUEUE_LIMIT = 20

export interface QueuedReadingSession {
  clientSessionId: string
  queuedAt: string
  bookId: string
  profile: ReaderProfile
  startedAt: string
  endedAt: string
  durationSeconds: number
  pagesDelta: number
}

export interface ReadingSessionQueue {
  add(record: QueuedReadingSession): boolean
  takeAll(): QueuedReadingSession[]
}

export function newClientSessionId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID()
  }
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

function isValidTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
}

function parseQueuedSession(value: unknown): QueuedReadingSession | null {
  if (!isRecord(value)) {
    return null
  }
  const {
    clientSessionId,
    queuedAt,
    bookId,
    profile,
    startedAt,
    endedAt,
    durationSeconds,
    pagesDelta,
  } = value
  if (
    typeof clientSessionId !== "string" ||
    clientSessionId.length === 0 ||
    !isValidTime(queuedAt) ||
    typeof bookId !== "string" ||
    bookId.length === 0 ||
    (profile !== "web" && profile !== "mobile") ||
    !isValidTime(startedAt) ||
    !isValidTime(endedAt) ||
    typeof durationSeconds !== "number" ||
    !Number.isInteger(durationSeconds) ||
    durationSeconds < 0 ||
    durationSeconds > 1800 ||
    typeof pagesDelta !== "number" ||
    !Number.isInteger(pagesDelta) ||
    pagesDelta < 0 ||
    pagesDelta > 100_000
  ) {
    return null
  }
  return {
    clientSessionId,
    queuedAt,
    bookId,
    profile,
    startedAt,
    endedAt,
    durationSeconds,
    pagesDelta,
  }
}

/** 显式 Storage 便于单测；默认使用 window.localStorage。 */
export function createLocalReadingSessionQueue(
  storage?: Storage | null,
): ReadingSessionQueue {
  const resolveStorage = (): Storage | null => {
    if (storage !== undefined) {
      return storage
    }
    if (typeof window === "undefined") {
      return null
    }
    try {
      return window.localStorage
    } catch {
      return null
    }
  }

  const read = (): QueuedReadingSession[] => {
    const target = resolveStorage()
    if (target === null) {
      return []
    }
    let parsed: unknown
    try {
      const raw = target.getItem(READING_SESSION_QUEUE_KEY)
      if (raw === null || raw.length === 0) {
        return []
      }
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
    if (!Array.isArray(parsed)) {
      return []
    }
    const records: QueuedReadingSession[] = []
    for (const item of parsed) {
      const record = parseQueuedSession(item)
      if (record !== null) {
        records.push(record)
      }
    }
    return records
  }

  const write = (records: QueuedReadingSession[]): boolean => {
    const target = resolveStorage()
    if (target === null) {
      return false
    }
    try {
      if (records.length === 0) {
        target.removeItem(READING_SESSION_QUEUE_KEY)
      } else {
        target.setItem(
          READING_SESSION_QUEUE_KEY,
          JSON.stringify(records.slice(-READING_SESSION_QUEUE_LIMIT)),
        )
      }
      return true
    } catch {
      // 配额已满或被禁用：不能阻塞阅读。
      return false
    }
  }

  return {
    add(record) {
      const records = read()
      if (
        records.some(
          (item) => item.clientSessionId === record.clientSessionId,
        )
      ) {
        return true
      }
      records.push(record)
      return write(records)
    },
    takeAll() {
      const records = read()
      if (records.length === 0) {
        write([])
        return records
      }
      // 先清空再返回：清空失败时不能发送，否则下次启动会重复上报。
      return write([]) ? records : []
    },
  }
}
