import { ReaderProgressStore } from "@/features/reader/session/progress-store"
import { useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { offlineGeneration, subscribeOfflineAccess } from "./access"
import { downloadOfflineBook, offlineDownloadError, type OfflineDownloadProgress } from "./pack"
import { OFFLINE_CATALOG_CHANGED, listOfflineBooks, removeOfflineBook, type OfflineBookIdentity, type OfflineCatalogBook } from "./pack-store"

interface DownloadJob {
  book: OfflineBookIdentity
  generation: string
  repair: boolean
  controller: AbortController
  progress: OfflineDownloadProgress | null
  status: "downloading" | "cancelled" | "error"
  message?: string
}

const jobs = new Map<string, DownloadJob>()
const listeners = new Set<() => void>()
const emptyJobs: DownloadJob[] = []
let snapshot = emptyJobs
let catalogRevision = 0

function catalogChanged(event: Event) {
  if (event instanceof StorageEvent && event.key !== OFFLINE_CATALOG_CHANGED) return
  notify(true)
}

function notify(catalogChanged = false) {
  snapshot = [...jobs.values()]
  if (catalogChanged) catalogRevision++
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener("storage", catalogChanged)
    window.addEventListener(OFFLINE_CATALOG_CHANGED, catalogChanged)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      window.removeEventListener("storage", catalogChanged)
      window.removeEventListener(OFFLINE_CATALOG_CHANGED, catalogChanged)
    }
  }
}

export function refreshOfflineCatalog() {
  notify(true)
  try { window.localStorage.setItem(OFFLINE_CATALOG_CHANGED, crypto.randomUUID()) } catch { /* 当前标签仍会刷新实际目录。 */ }
}

export function useOfflineCatalog() {
  const generation = useSyncExternalStore(subscribeOfflineAccess, offlineGeneration, () => null)
  const revision = useSyncExternalStore(subscribe, () => catalogRevision, () => 0)
  const query = useQuery({
    queryKey: ["offline-catalog", generation, revision],
    placeholderData: (previous, query) => query?.queryKey[1] === generation ? previous : undefined,
    queryFn: () => generation ? listOfflineBooks(generation) : Promise.resolve([]),
    enabled: generation !== null,
    retry: false, networkMode: "always",
  })
  const bytes = query.data?.reduce((sum, pack) => sum + pack.bytes, 0)
  return { generation, query, bytes }
}

export function useOfflineJobs() {
  const generation = useSyncExternalStore(subscribeOfflineAccess, offlineGeneration, () => null)
  return useSyncExternalStore(subscribe, () => snapshot, () => emptyJobs).filter(job => job.generation === generation)
}

export async function startOfflineDownload(book: OfflineBookIdentity, repair = false) {
  if (jobs.get(book.bookId)?.status === "downloading") return
  const generation = offlineGeneration()
  if (!generation) return
  const controller = new AbortController()
  const job: DownloadJob = { book, generation, repair, controller, progress: null, status: "downloading" }
  jobs.set(book.bookId, job)
  notify()
  const current = () => jobs.get(book.bookId)?.controller === controller
  try {
    await downloadOfflineBook(book.bookId, repair ? null : book.fileVersion, controller.signal, progress => {
      if (!current()) return
      jobs.set(book.bookId, { ...job, progress })
      notify()
    })
    if (current()) jobs.delete(book.bookId)
    refreshOfflineCatalog()
    return "已下载"
  } catch (error) {
    if (!current()) return
    const cancelled = controller.signal.aborted
    jobs.set(book.bookId, { ...job, status: cancelled ? "cancelled" : "error",
      message: cancelled ? "已取消本次下载。" : offlineDownloadError(error) })
    notify()
    return cancelled ? "已取消" : offlineDownloadError(error)
  }
}

export function cancelOfflineDownload(bookId: string) {
  jobs.get(bookId)?.controller.abort()
}

export async function deleteOfflineDownload(bookId: string, discard?: { id: string; revision: number }, expectedId?: string) {
  const generation = offlineGeneration()
  if (generation === null) throw new Error("本机离线访问已撤销")
  const store = new ReaderProgressStore()
  try {
    await store.open()
    const queue = await store.getOutbox(bookId)
    if (queue && (queue.pending || queue.queued || queue.inFlight || queue.state !== "idle")) {
      throw new Error("该书有待同步的阅读位置，请先同步。")
    }
  } finally { store.close() }
  if (!expectedId) cancelOfflineDownload(bookId)
  await removeOfflineBook(bookId, generation, discard, expectedId)
  jobs.delete(bookId)
  if (!expectedId) refreshOfflineCatalog()
}

export async function cleanSelectedDownloads(items: OfflineCatalogBook[]) {
  let removed = 0
  const failures: string[] = []
  try {
    for (const item of items) {
      try {
        await deleteOfflineDownload(item.book.bookId, undefined, item.id)
        removed++
      } catch (error) {
        failures.push(item.book.title + " · " + offlineDownloadError(error))
      }
    }
  } finally { refreshOfflineCatalog() }
  return `已清理 ${removed} 本。` + (failures.length ? `保留 ${failures.length} 本。` + failures.slice(0, 3).join("；") : "")
}
