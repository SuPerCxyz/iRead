import { useEffect, useRef, useState, useCallback } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { captureOfflineAccess } from "@/features/offline/access"
import { key, message, saveProgress, shelfKey } from "./api"
import { progressMatches, type Novel, type Progress, type Position } from "./model"

const name = (id: string) => "iread.novel-progress.v1." + id

export function readPending(id: string): Progress | null {
  try {
    const p = JSON.parse(localStorage.getItem(name(id)) || "null")
    if (p && typeof p.chapterId === "string" && typeof p.sourceId === "string" &&
      typeof p.offset === "number" && p.offset >= 0 && p.offset <= 1 && Number.isSafeInteger(p.revision)) {
      return { ...p, anchor: "" }
    }
  } catch { /* 无存储时保留内存中的待同步位置。 */ }
  return null
}

function clearPending(id: string, p: Progress) {
  try {
    const draft = readPending(id)
    if (draft && progressMatches(draft, p) && draft.revision === p.revision) localStorage.removeItem(name(id))
  } catch { /* 私密窗口可能禁用本地存储 */ }
}

function storePending(id: string, p: Progress) {
  try {
    // 不将书名、正文或锚点写入浏览器本地存储。
    localStorage.setItem(name(id), JSON.stringify({ sourceId: p.sourceId, chapterId: p.chapterId, offset: p.offset, revision: p.revision, anchor: "" }))
    return true
  } catch { return false }
}

export function useNovelProgress(book: Novel) {
  const id = book.id
  const client = useQueryClient()
  const server = useRef(book.progress)
  const [initial] = useState(() => readPending(id))
  const [access] = useState(captureOfflineAccess)
  const unsaved = initial && !progressMatches(initial, book.progress) ? initial : null
  const draft = useRef<Progress | null>(unsaved)
  const [conflict, setConflict] = useState<Progress | null>(
    unsaved && unsaved.revision !== book.progress.revision ? book.progress : null)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState<Position | null>(null)
  const pending = useRef<Promise<boolean> | null>(null)
  const timer = useRef(0)

  const persist = useCallback(async (p: Progress, replace: boolean, keepalive = false) => {
    const current = captureOfflineAccess()
    if (current.generation !== access.generation || current.changes !== access.changes) return false
    try {
      const saved = await saveProgress(id, p, keepalive)
      server.current = saved
      setAttempt(null)
      if (replace || draft.current === p) {
        if (draft.current) clearPending(id, draft.current)
        draft.current = null
      } else if (draft.current) {
        draft.current = { ...draft.current, revision: saved.revision }
        storePending(id, draft.current)
      }
      client.setQueryData<Novel>(key(id), old => old && { ...old, progress: saved, sourceId: saved.sourceId })
      void client.invalidateQueries({ queryKey: shelfKey, refetchType: "none" })
      setConflict(null); setError("")
      return true
    } catch (e) {
      if (e instanceof ApiError && e.code === "progress_conflict" && e.details.current) {
        const current = e.details.current as Progress
        if (progressMatches(p, current)) {
          server.current = current
          setAttempt(null)
          if (draft.current === p) { clearPending(id, p); draft.current = null }
          client.setQueryData<Novel>(key(id), old => old && { ...old, progress: current, sourceId: current.sourceId })
          setConflict(null); setError("")
          return true
        }
        setAttempt(replace ? p : null)
        setConflict(current)
      } else {
        if (replace) setAttempt(p)
        setError(message(e) + (draft.current ? " 当前位置待同步。" : " 原进度未更改。"))
      }
      return false
    }
  }, [access, client, id])

  const flush = useCallback(async (leaving = false): Promise<boolean> => {
    window.clearTimeout(timer.current)
    if (pending.current && !await pending.current) return false
    if (conflict) return false
    if (!draft.current) return true
    const task = persist(draft.current, false, leaving)
    pending.current = task
    try { return await task }
    finally { if (pending.current === task) pending.current = null }
  }, [conflict, persist])

  useEffect(() => {
    if (initial && progressMatches(initial, book.progress)) clearPending(id, initial)
  }, [book.progress, id, initial])

  const flushOnExit = useRef(flush)
  useEffect(() => { flushOnExit.current = flush }, [flush])
  useEffect(() => {
    const online = () => { void flushOnExit.current() }
    const leave = () => { void flushOnExit.current(true) }
    const hidden = () => { if (document.hidden) leave() }
    document.addEventListener("visibilitychange", hidden)
    window.addEventListener("online", online)
    window.addEventListener("pagehide", leave)
    return () => {
      document.removeEventListener("visibilitychange", hidden)
      window.removeEventListener("online", online)
      window.removeEventListener("pagehide", leave)
      window.clearTimeout(timer.current)
      leave()
    }
  }, [])

  const record = useCallback((position: Position) => {
    if (conflict) return
    const p = { ...server.current, ...position }
    draft.current = p
    if (!storePending(id, p)) setError("当前浏览器无法暂存离线进度，请联网同步后再离开。")
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => { void flush() }, 900)
  }, [conflict, flush, id])

  return {
    initial: unsaved, conflict, attempt, error, record, flush,
    position: useCallback(() => draft.current ?? server.current, []),
    async commit(next: Position, signal: AbortSignal) {
      if (!await flush() || signal.aborted) return false
      return persist({ ...server.current, ...next }, true)
    },
    keepLocal: async (position: Position) => {
      if (!conflict || !position.chapterId) return false
      const p = { ...server.current, ...position, revision: conflict.revision }
      return persist(p, true)
    },
    acceptRemote: () => {
      if (!conflict) return
      if (draft.current) clearPending(id, draft.current)
      draft.current = null
      server.current = conflict
      setAttempt(null)
      client.setQueryData<Novel>(key(id), old => old && { ...old, progress: conflict, sourceId: conflict.sourceId })
      setConflict(null); setError("")
    },
  }
}
