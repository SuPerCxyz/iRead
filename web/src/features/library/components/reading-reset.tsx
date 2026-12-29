import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { refreshPackProgress } from "@/features/offline/pack-store"
import { localProgressRevisionStore, localReaderSnapshotStore } from "@/features/reader/session/local-snapshot"
import { ReaderProgressStore } from "@/features/reader/session/progress-store"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { fetchReaderProgress } from "@/features/reader/shell/reader-api"
import { readingQueryKeys } from "@/features/reading/query-keys"
import { apiGet, apiPost, isRecord } from "@/lib/api"

import { libraryQueryKeys } from "../query-keys"
import { AlertDialogConfirm } from "../shelves/confirm-dialog"
import { isDocumentFormat, type BookDetail } from "../types"
import { QueryError } from "./query-error"

interface ResetState {
  canUndo: boolean
  canUnread: boolean
  canReset: boolean
  fileVersion: string
  baseRevision: string
}
const labels = { unread: "标为未读", reset: "清空阅读位置", undo: "撤销位置变更" }
type Action = keyof typeof labels
interface Change { action: Action; base: ResetState }

async function apply(book: BookDetail, path: string, change: Change) {
  const id = book.bookId
  const store = new ReaderProgressStore()
  const document = isDocumentFormat(book.format)
  const key = "iread:document-position:v1:" + id
  const { fileVersion, baseRevision } = change.base
  if (fileVersion !== book.fileVersion) throw new Error("书籍版本已变化，请重新打开。")
  try {
    const raw = document ? localStorage.getItem(key) : null
    const value: unknown = JSON.parse(raw ?? "null")
    if (!document) await store.open()
    const outbox = document ? null : await store.getOutbox(id)
    if ((outbox && (outbox.state !== "idle" || outbox.pending || outbox.queued || outbox.inFlight)) ||
      (isRecord(value) && value.pending !== undefined)) throw new Error("本机有待同步的位置。请先联网打开本书，完成同步后再操作。")
    const snapshot = document ? null : await store.getSnapshot(id)
    const exit = localReaderSnapshotStore.read(id)
    const result = await apiPost<ResetState>(path, { action: change.action, fileVersion, baseRevision })
    try {
      if (document) {
        if (localStorage.getItem(key) === raw) localStorage.removeItem(key)
      } else {
        if (!await store.clearSynced(id, snapshot) || localReaderSnapshotStore.read(id)?.savedAt !== exit?.savedAt) {
          return { result, message: "服务器位置已更新，本机另有新位置，请重新打开核对。" }
        }
        localReaderSnapshotStore.remove(id)
        localProgressRevisionStore.remove(id)
        await refreshPackProgress(id, change.action === "undo" ? await fetchReaderProgress(id) : null)
      }
      return { result, message: change.action === "undo" ? "已恢复原来的阅读状态。" : "已更新阅读状态，历史记录保留。" }
    } catch {
      return { result, message: "服务器位置已更新，本机缓存暂未刷新，请联网重新打开核对。" }
    }
  } finally { store.close() }
}

export function ReadingReset({ book }: { book: BookDetail }) {
  const id = book.bookId
  const path = "/api/v1/books/" + encodeURIComponent(id) + "/reading-reset"
  const [change, setChange] = useState<Change | null>(null)
  const client = useQueryClient()
  const query = useQuery({
    queryKey: [...libraryQueryKeys.book(id), "reset"], retry: false,
    queryFn: ({ signal }) => apiGet<ResetState>(path, signal),
  })
  const mutation = useMutation({
    mutationFn: (action: Change) => apply(book, path, action),
    onSuccess: () => setChange(null),
    onSettled: () => Promise.all([readerQueryKeys.progress(id), readerQueryKeys.book(id), libraryQueryKeys.root,
      readingQueryKeys.root, ["offline-books"], ["offline-catalog"]].map(queryKey => client.invalidateQueries({ queryKey }))),
  })
  function button(action: Action) {
    return <Button variant="outline" disabled={mutation.isPending || query.isFetching} onClick={() => {
      mutation.reset()
      if (query.data) setChange({ action, base: query.data })
    }}>{labels[action]}</Button>
  }
  return <section className="iread-settings-section">
    <h3 className="iread-settings-section__title">阅读状态</h3>
    {query.isError && <QueryError title="无法读取阅读状态" error={query.error} onRetry={() => void query.refetch()} />}
    {query.data && <div className="iread-offline-actions">
      {query.data.canReset && button("reset")}
      {query.data.canUnread && button("unread")}
      {query.data.canUndo && button("undo")}
      {!query.data.canReset && !query.data.canUnread && !query.data.canUndo && <span>暂无可重置的位置或读完标记。</span>}
    </div>}
    {mutation.data && <p role="status">{mutation.data.message}</p>}
    <AlertDialogConfirm open={!!change} title={change ? labels[change.action] + "？" : ""} confirmLabel="确认变更"
      description={change?.action === "undo" ? "恢复上次操作前的位置及手动读完状态。" :
        (change?.action === "unread" ? "清空当前位置，同时撤销手动读完标记。" : "清空当前位置，保留手动读完标记。") +
        "历史统计、书签与笔记会保留。写入新进度或更改读完状态前可撤销。"}
      onOpenChange={open => { if (!open && !mutation.isPending) setChange(null) }} busy={mutation.isPending}
      error={mutation.error?.message} onConfirm={() => { if (change) mutation.mutate(change) }} />
  </section>
}
