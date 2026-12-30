import { ApiError, isRecord } from "@/lib/api"

import type { ReadingSessionReport, ReadingSessionTransport } from "./reading-session-api"

// 每分钟结算，容纳约一天的离线阅读。旧片段没有幂等键，仍只尝试一次。
export const READING_SESSION_QUEUE_KEY = "iread.reading-session-outbox.v1"
export const READING_SESSION_QUEUE_LIMIT = 1440
const queueListeners = new Set<() => void>()

export interface QueuedReadingSession extends ReadingSessionReport {
  clientSessionId: string
  queuedAt: string
}

export interface ReadingSessionQueue {
  add(record: QueuedReadingSession): boolean
  pending(): QueuedReadingSession[]
  remove(ids: Set<string>): boolean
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
    runId,
    startPage,
    endPage,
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
  const knownPage = (page: unknown) =>
    typeof page === "number" && Number.isInteger(page) && page > 0 && page <= 2147483647 ? page : null
  return {
    ...(typeof runId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(runId)
      ? { runId, startPage: knownPage(startPage), endPage: knownPage(endPage) }
      : {}),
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
      const saved = write(records)
      if (saved) for (const notify of queueListeners) notify()
      return saved
    },
    pending: read,
    remove(ids) {
      return write(read().filter(item => !ids.has(item.clientSessionId)))
    },
  }
}

// 每批串行补发，按已确认 ID 一次清理，保留补发期间新增的片段。
const batchSize = 10
export async function replayReadingSessions(
  queue: ReadingSessionQueue,
  transport: ReadingSessionTransport,
  active: () => boolean,
  confirmed: (records: QueuedReadingSession[]) => void,
) {
  const records = queue.pending().slice(0, batchSize)
  const completed = new Set<string>()
  const accepted: QueuedReadingSession[] = []
  let failed = false
  for (const record of records) {
    if (!active()) break
    // 旧数据无法幂等重发，先成功移除再尝试一次。
    if (!record.runId && !queue.remove(new Set([record.clientSessionId]))) {
      failed = true
      break
    }
    try {
      await transport.send(record)
      accepted.push(record)
    } catch (error) {
      if (!(error instanceof ApiError && [400, 404, 422].includes(error.status))) {
        failed = true
        break
      }
    }
    if (record.runId) completed.add(record.clientSessionId)
  }
  if (completed.size && !queue.remove(completed)) failed = true
  if (accepted.length) confirmed(accepted)
  return failed ? "retry" : records.length === batchSize ? "more" : "done"
}

// 读页与书架共用补发策略。服务暂不可用时退避四次，再等联网、重开或新片段。
export function startSessionReplay(
  queue: ReadingSessionQueue,
  transport: ReadingSessionTransport,
  online: () => boolean,
  confirmed: (records: QueuedReadingSession[]) => void,
) {
  let active = true
  let running = false
  let requested = false
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const ready = () => active && online()
  const schedule = (delay: number) => {
    clearTimeout(timer)
    if (ready()) timer = setTimeout(() => void run(), delay)
  }
  async function run() {
    if (!ready()) return
    if (running) {
      requested = true
      return
    }
    running = true
    const result = await replayReadingSessions(queue, transport, ready, confirmed)
    running = false
    if (result === "retry") {
      if (failures < 4) schedule(2000 * 2 ** failures++)
    } else {
      failures = 0
      if (result === "more" || requested) schedule(1000)
    }
    requested = false
  }
  const notify = () => {
    failures = 0
    if (running) requested = true
    else schedule(2000)
  }
  const resume = () => {
    clearTimeout(timer)
    failures = 0
    void run()
  }
  queueListeners.add(notify)
  resume()
  return {
    resume,
    stop() {
      active = false
      clearTimeout(timer)
      queueListeners.delete(notify)
    },
  }
}
