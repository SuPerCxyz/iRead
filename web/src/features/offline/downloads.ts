import { useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"

import { offlineGeneration, subscribeOfflineAccess } from "./access"
import { downloadOfflineBook, offlineDownloadError, type OfflineDownloadProgress } from "./pack"
import { OFFLINE_CATALOG_CHANGED, listOfflineBooks, removeOfflineBook, type OfflineBookIdentity } from "./pack-store"

interface DownloadJob {
  book: OfflineBookIdentity
  generation: string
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

function notifyCatalog() {
  notify(true)
  try { window.localStorage.setItem(OFFLINE_CATALOG_CHANGED, crypto.randomUUID()) } catch { /* 当前标签仍会刷新实际目录。 */ }
}

export function useOfflineCatalog() {
  const generation = useSyncExternalStore(subscribeOfflineAccess, offlineGeneration, () => null)
  const revision = useSyncExternalStore(subscribe, () => catalogRevision, () => 0)
  const query = useQuery({
    queryKey: ["offline-catalog", generation, revision],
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

export async function startOfflineDownload(book: OfflineBookIdentity) {
  if (jobs.get(book.bookId)?.status === "downloading") return
  const generation = offlineGeneration()
  if (!generation) return
  const controller = new AbortController()
  const job: DownloadJob = { book, generation, controller, progress: null, status: "downloading" }
  jobs.set(book.bookId, job)
  notify()
  const current = () => jobs.get(book.bookId)?.controller === controller
  try {
    await downloadOfflineBook(book.bookId, book.fileVersion, controller.signal, progress => {
      if (!current()) return
      jobs.set(book.bookId, { ...job, progress })
      notify()
    })
    if (current()) jobs.delete(book.bookId)
    notifyCatalog()
  } catch (error) {
    if (!current()) return
    const cancelled = controller.signal.aborted
    jobs.set(book.bookId, { ...job, status: cancelled ? "cancelled" : "error",
      message: cancelled ? "已取消本次下载。" : offlineDownloadError(error) })
    notify()
  }
}

export function cancelOfflineDownload(bookId: string) {
  jobs.get(bookId)?.controller.abort()
}

export async function deleteOfflineDownload(bookId: string) {
  const generation = offlineGeneration()
  if (generation === null) throw new Error("本机离线访问已撤销")
  cancelOfflineDownload(bookId)
  await removeOfflineBook(bookId, generation)
  jobs.delete(bookId)
  notifyCatalog()
}
