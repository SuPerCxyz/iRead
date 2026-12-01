import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { matchPath, useLocation } from "react-router-dom"

import { useAuth } from "@/features/auth/context"
import { isReaderPreview } from "@/lib/path"

import { readingQueryKeys } from "./query-keys"
import { acknowledgeReadingCloses, onReadingClosesChange, pendingReadingCloses, sendReadingClose, type ReadingClose } from "./reading-closes"

export function ReadingCloseSync() {
  const { phase } = useAuth()
  const queryClient = useQueryClient()
  const { pathname, search } = useLocation()
  const previewBookId = isReaderPreview(search) ? matchPath("/read/:id", pathname)?.params.id : undefined

  useEffect(() => {
    if (phase !== "authenticated") return
    let active = true
    let running = false
    let requested = false
    let retryMs = 1000
    let timer: number | undefined
    let request: AbortController | undefined
    const eligibleCloses = () => pendingReadingCloses().filter(close => close.bookId !== previewBookId)

    function schedule(delay: number) {
      window.clearTimeout(timer)
      if (active && window.navigator.onLine) {
        timer = window.setTimeout(() => { void flush() }, delay)
      }
    }

    function resume() {
      retryMs = 1000
      if (running) requested = true
      else schedule(0)
    }

    async function flush() {
      if (!active || !window.navigator.onLine) return
      running = true
      const byBook = new Map<string, ReadingClose[]>()
      for (const close of eligibleCloses()) {
        const events = byBook.get(close.bookId)
        if (events) events.push(close)
        else byBook.set(close.bookId, [close])
      }

      let confirmed = false
      let failed = false
      for (const [bookId, events] of byBook) {
        if (!active || !window.navigator.onLine) break
        const latest = events.reduce((a, b) => Date.parse(a.closedAt) >= Date.parse(b.closedAt) ? a : b)
        const controller = new AbortController()
        request = controller
        const timeout = window.setTimeout(() => controller.abort(), 10_000)
        try {
          const result = await sendReadingClose(latest, { signal: controller.signal })
          if (!active) break
          acknowledgeReadingCloses(events, result === "missing" ? bookId : undefined)
          confirmed = true
        } catch {
          failed = true
        } finally {
          window.clearTimeout(timeout)
          request = undefined
        }
      }

      running = false
      if (!active) return
      if (confirmed) void queryClient.invalidateQueries({ queryKey: readingQueryKeys.recent })
      const nextDelay = requested || !failed ? 0 : retryMs
      requested = false
      retryMs = failed ? Math.min(retryMs * 2, 30_000) : 1000
      if (eligibleCloses().length > 0) schedule(nextDelay)
    }

    const unsubscribe = onReadingClosesChange(resume)
    window.addEventListener("online", resume)
    window.addEventListener("pageshow", resume)
    resume()
    return () => {
      active = false
      request?.abort()
      window.clearTimeout(timer)
      unsubscribe()
      window.removeEventListener("online", resume)
      window.removeEventListener("pageshow", resume)
    }
  }, [phase, previewBookId, queryClient])

  return null
}
