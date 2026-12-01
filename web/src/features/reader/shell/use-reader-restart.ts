import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"

import { ApiError, isRecord } from "@/lib/api"
import { describeApiError } from "@/features/library/errors"

import { parseReaderLocation, type ReaderLocation, type ReaderManifest } from "../types"
import { isEpubReaderEngine, type ReaderEngine } from "./engine"
import { fetchReaderProgress } from "./reader-api"
import { readerQueryKeys } from "./query-keys"

interface RestartDraft {
  id: string
  position: ReaderLocation
  baseRevision: string
  fileVersion: string
}

function readDraft(key: string, id: string): RestartDraft | null {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null")
    if (!isRecord(raw) || raw.id !== id || typeof raw.fileVersion !== "string" ||
      typeof raw.baseRevision !== "string" || !/^\d+$/.test(raw.baseRevision) || !isRecord(raw.position)) return null
    return { id, fileVersion: raw.fileVersion, baseRevision: raw.baseRevision,
      position: parseReaderLocation(raw.position.locatorType, raw.position.locatorPayload, raw.position.progressPercent) }
  } catch {
    return null
  }
}

function keepDraft(key: string, draft: RestartDraft | null) {
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  } catch {
    // 存储不可用时，当前页面依然以原请求重试。
  }
}

function visibleStart(engine: ReaderEngine, manifest: ReaderManifest): ReaderLocation | null {
  if (document.visibilityState !== "visible") return null
  const position = engine.getLocation?.()
  const coverage = engine.getReadingCoverageSample?.()
  if (!position || !coverage) return null
  if (manifest.format === "epub") {
    return isEpubReaderEngine(engine) ? engine.getRestartPosition() : null
  }
  if ((position.locatorType !== "pdf-page" && position.locatorType !== "comic-page") ||
    position.locatorPayload.page !== 1 || position.locatorPayload.pageOffset !== 0 ||
    !coverage.ranges.some(([page]) => page === 1)) return null
  return position.locatorType === "pdf-page"
    ? { ...position, locatorPayload: { ...position.locatorPayload, relativeViewport: null, view: null } }
    : position
}

export function useReaderRestart({ bookId, id, pending, engine, manifest, ready, commit, onAccepted }: {
  bookId: string
  id: string | undefined
  pending: boolean
  engine: ReaderEngine | null
  manifest: ReaderManifest | null
  ready: boolean
  commit: (position: ReaderLocation, baseRevision: string, mutationId: string) => Promise<void>
  onAccepted: (id: string) => void
}) {
  const basis = useQuery({
    queryKey: [...readerQueryKeys.progress(bookId), "restart", id],
    queryFn: ({ signal }) => fetchReaderProgress(bookId, signal),
    enabled: pending,
    networkMode: "always",
    retry: false,
  })
  const key = `iread.reading-restart.v1:${bookId}`
  const draft = useRef<RestartDraft | null>(null)
  const basisRevision = basis.data === undefined ? null : basis.data?.revision ?? "0"
  const initialBasis = useRef<{ id: string; revision: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [writeError, setWriteError] = useState<unknown>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (pending && id && basisRevision !== null && initialBasis.current?.id !== id) {
      initialBasis.current = { id, revision: basisRevision }
    }
  }, [basisRevision, id, pending])

  useEffect(() => {
    if (!pending || !id || !manifest || !engine || !ready || sending || writeError || basisRevision === null) return
    let frame = 0
    const check = () => {
      const position = visibleStart(engine, manifest)
      if (!position) {
        frame = window.requestAnimationFrame(check)
        return
      }
      const previous = draft.current?.id === id ? draft.current : readDraft(key, id)
      if (previous && previous.fileVersion !== manifest.fileVersion) {
        setWriteError(new Error("原件版本已变化，请返回后重新打开。"))
        return
      }
      const request = previous ?? { id, position, fileVersion: manifest.fileVersion,
        baseRevision: initialBasis.current?.revision ?? basisRevision }
      draft.current = request
      keepDraft(key, request)
      setSending(true)
      void commit(request.position, request.baseRevision, request.id).then(() => {
        keepDraft(key, null)
        if (mounted.current) onAccepted(id)
      }, (error: unknown) => {
        if (mounted.current) setWriteError(error)
      }).finally(() => {
        if (mounted.current) setSending(false)
      })
    }
    frame = window.requestAnimationFrame(check)
    return () => window.cancelAnimationFrame(frame)
  }, [basisRevision, commit, engine, id, key, manifest, onAccepted, pending, ready, sending, writeError])

  const error = writeError ?? basis.error
  return {
    sending,
    error: error ? describeApiError(error, { fallback: "未能确认重读起点，请重试。" }) : null,
    canRetry: !(error instanceof ApiError && error.status === 409),
    retry: () => {
      if (basis.error) void basis.refetch()
      else setWriteError(null)
    },
  }
}
