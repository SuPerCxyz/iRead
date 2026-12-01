import { ApiError, apiRequest } from "@/lib/api"

const STORAGE_PREFIX = "iread.reading-close.v1/"
const CHANGED_EVENT = "iread:reading-closes-changed"
const BOOK_ID = /^[0-9a-f]{32}$/i

export interface ReadingClose {
  bookId: string
  closedAt: string
}

const memoryQueue = new Map<string, ReadingClose>()
const observedCloses = new Map<string, ReadingClose>()
let observedSnapshot: ReadingClose[] = []

function storageKey(close: ReadingClose): string {
  return `${STORAGE_PREFIX}${close.bookId}/${close.closedAt}`
}

function closeFromKey(key: string | null): ReadingClose | null {
  if (key === null || !key.startsWith(STORAGE_PREFIX)) return null
  const [bookId, closedAt] = key.slice(STORAGE_PREFIX.length).split("/")
  if (!BOOK_ID.test(bookId) || !Number.isFinite(Date.parse(closedAt))) return null
  if (storageKey({ bookId, closedAt }) !== key) return null
  return { bookId, closedAt }
}

function observe(close: ReadingClose) {
  const previous = observedCloses.get(close.bookId)
  if (previous === undefined || Date.parse(previous.closedAt) < Date.parse(close.closedAt)) {
    observedCloses.set(close.bookId, close)
    observedSnapshot = [...observedCloses.values()]
  }
}

export function pendingReadingCloses(): ReadingClose[] {
  const events = new Map(memoryQueue)
  try {
    const storage = window.localStorage
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      const close = closeFromKey(key)
      if (key !== null && close !== null) events.set(key, close)
    }
  } catch {
    // 私密模式或存储失效时，同页仍可发送，待发事件保留在会话内存。
  }
  return [...events.values()]
}

export function knownReadingCloses(): ReadingClose[] {
  pendingReadingCloses().forEach(observe)
  return observedSnapshot
}

export function onReadingClosesChange(listener: () => void): () => void {
  const storageChanged = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(STORAGE_PREFIX)) listener()
  }
  window.addEventListener(CHANGED_EVENT, listener)
  window.addEventListener("storage", storageChanged)
  return () => {
    window.removeEventListener(CHANGED_EVENT, listener)
    window.removeEventListener("storage", storageChanged)
  }
}

export function queueReadingClose(bookId: string, keepalive: boolean) {
  if (!BOOK_ID.test(bookId)) return
  const close = { bookId, closedAt: new Date().toISOString() }
  const key = storageKey(close)
  try {
    // 每个事件单独保存，多个标签页不会互相覆盖仍在等待的事件。
    window.localStorage.setItem(key, "1")
  } catch {
    memoryQueue.set(key, close)
  }
  observe(close)
  if (keepalive) {
    // 离开文档时先尽力发送，保留待确认记录供下个活动页面安全重放。
    if (window.navigator.onLine) void sendReadingClose(close, { keepalive: true }).catch(() => {})
  } else {
    window.dispatchEvent(new Event(CHANGED_EVENT))
  }
}

export async function sendReadingClose(close: ReadingClose, options: { signal?: AbortSignal; keepalive?: boolean } = {}) {
  try {
    await apiRequest<void>(`/api/v1/books/${encodeURIComponent(close.bookId)}/last-closed`, {
      ...options,
      method: "PUT",
      body: { closedAt: close.closedAt },
      auth: false,
    })
    return "saved"
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.details.reason === "book_missing") return "missing"
    throw error
  }
}

export function acknowledgeReadingCloses(events: ReadingClose[], missingBookId?: string) {
  for (const close of events) {
    const key = storageKey(close)
    memoryQueue.delete(key)
    try {
      window.localStorage.removeItem(key)
    } catch {
      // 可安全在下次重放仍残留的相同事件。
    }
  }
  if (missingBookId !== undefined && observedCloses.delete(missingBookId)) {
    observedSnapshot = [...observedCloses.values()]
    window.dispatchEvent(new Event(CHANGED_EVENT))
  }
}
