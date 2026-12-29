import { useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { matchPath, useLocation } from "react-router-dom"

import { useAuth } from "@/features/auth/context"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { OFFLINE_PROGRESS_QUEUED, ReaderProgressSync } from "@/features/reader/session/progress-outbox"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { readingQueryKeys } from "@/features/reading/query-keys"
import { SyncCenter } from "./sync-center"
import { isDownloadedLibrary } from "./routes"
import { isReaderPreview } from "@/lib/path"

export function OfflineProgressReplay() {
  const { phase, status, devNoAuth } = useAuth()
  const verified = phase === "authenticated" && status?.authenticated === true && !devNoAuth
  const client = useQueryClient()
  const { pathname, search } = useLocation()
  const previewBookId = isReaderPreview(search) ? matchPath("/read/:id", pathname)?.params.id : undefined

  useEffect(() => {
    if (!verified) return
    let active = true
    let running = false
    let requested = false
    const sync = new ReaderProgressSync({
      onEvent: event => {
        if (active) void client.invalidateQueries({ queryKey: ["offline", "pending-progress"] })
        if (event.type !== "saved") return
        void client.invalidateQueries({ queryKey: readerQueryKeys.progress(event.bookId) })
        void client.invalidateQueries({ queryKey: libraryQueryKeys.book(event.bookId) })
        void client.invalidateQueries({ queryKey: libraryQueryKeys.booksRoot })
        void client.invalidateQueries({ queryKey: libraryQueryKeys.shelvesRoot })
        void client.invalidateQueries({ queryKey: readingQueryKeys.statsRoot })
        void client.invalidateQueries({ queryKey: readingQueryKeys.recent })
      },
    })
    const flush = async () => {
      if (!active || !navigator.onLine) return
      if (running) {
        requested = true
        return
      }
      running = true
      try {
        await sync.open({ bindLifecycle: false, recover: false })
        if (active) await sync.resume({ offlineOnly: true, skipBookId: previewBookId })
      } catch {
        // 本机库或网络暂不可用时保留队列，下次联网再尝试。
      } finally {
        if (active) void client.invalidateQueries({ queryKey: ["offline", "pending-progress"] })
        running = false
        if (requested) {
          requested = false
          void flush()
        }
      }
    }
    const resume = () => { void flush() }
    window.addEventListener(OFFLINE_PROGRESS_QUEUED, resume)
    window.addEventListener("online", resume)
    window.addEventListener("pageshow", resume)
    resume()
    return () => {
      active = false
      sync.dispose()
      window.removeEventListener(OFFLINE_PROGRESS_QUEUED, resume)
      window.removeEventListener("online", resume)
      window.removeEventListener("pageshow", resume)
    }
  }, [client, previewBookId, verified])

  return verified && !isDownloadedLibrary(pathname, search) && !matchPath("/read/:id", pathname) ? <SyncCenter /> : null
}
