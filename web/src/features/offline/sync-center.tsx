import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { QueryError } from "@/features/library/components/query-error"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { formatProgressPercent } from "@/features/library/types"
import { ReaderProgressSync, type ProgressConflictResolutionChoice } from "@/features/reader/session/progress-outbox"
import { ReaderProgressStore, type ProgressOutboxRecord, type ProgressOutboxState } from "@/features/reader/session/progress-store"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { readingQueryKeys } from "@/features/reading/query-keys"

import type { OfflineCatalogBook } from "./pack-store"
import { DOWNLOADED_BOOKS_PATH } from "./routes"

const statuses: Record<ProgressOutboxState, string> = {
  idle: "已同步", pending: "等待同步", syncing: "同步中", error: "同步失败", conflict: "位置冲突", "auth-required": "需要重新登录",
}
const key = ["offline", "pending-progress"] as const

async function readPending() {
  const store = new ReaderProgressStore()
  try {
    await store.open()
    return (await store.listOutbox()).filter(record => [record.pending, record.queued, record.inFlight].some(item => item?.offline))
  } finally {
    store.close()
  }
}

async function resolve({ record, choice }: { record: ProgressOutboxRecord; choice?: ProgressConflictResolutionChoice }) {
  const sync = new ReaderProgressSync()
  try {
    await sync.open({ bindLifecycle: false, recover: false })
    const id = record.bookId
    const current = await sync.store.getOutbox(id)
    if (!current || current.updatedAt !== record.updatedAt || current.state !== record.state) {
      throw new Error("进度已变化，请根据最新记录重新操作。")
    }
    if (choice) {
      const result = await sync.resolveConflict(id, choice)
      if (result.status !== "saved" && result.status !== "server-adopted") throw new Error(result.message)
      return result.message
    }
    const mutation = current.pending ?? current.inFlight
    if (mutation && (current.state === "error" || current.state === "auth-required")) {
      await sync.store.markRetryableFailure(id, mutation, current.lastError)
    }
    const result = await sync.flushBook(id)
    if (result.status !== "saved" && result.status !== "idle") throw new Error(result.message || "进度尚未同步，请稍后重试。")
    return "阅读进度已同步。"
  } finally {
    sync.dispose()
  }
}

function position(item: { progressPercent: number; locatorPayload: object } | null) {
  if (!item) return "位置未知"
  const payload = item.locatorPayload
  return "page" in payload ? `第 ${payload.page} 页` : formatProgressPercent(item.progressPercent)
}

export function SyncCenter({ books, connected = true }: { books?: OfflineCatalogBook[]; connected?: boolean }) {
  const client = useQueryClient()
  const queue = useQuery({
    queryKey: key, queryFn: readPending, networkMode: "always", retry: false, gcTime: 0,
    refetchInterval: query => query.state.data?.length ? 4000 : false,
  })
  const action = useMutation({
    mutationFn: resolve, networkMode: "always",
    onSettled: async (_, __, { record }) => {
      await Promise.all([key, readerQueryKeys.progress(record.bookId), libraryQueryKeys.book(record.bookId),
        libraryQueryKeys.booksRoot, libraryQueryKeys.shelvesRoot, readingQueryKeys.statsRoot, readingQueryKeys.recent]
        .map(queryKey => client.invalidateQueries({ queryKey })))
    },
  })
  const records = (queue.data ?? []).filter(record => connected || books?.some(pack => pack.book.bookId === record.bookId))
  if (!books) {
    const problems = records.filter(record => record.state === "conflict" || record.state === "error" || record.state === "auth-required")
    return problems.length ? <aside className="iread-document-sync" role="status">
      <span>{problems.length} 本书的离线进度需要处理。</span>
      <Button size="sm" asChild><Link to={DOWNLOADED_BOOKS_PATH}>处理同步问题</Link></Button>
    </aside> : null
  }
  return <section aria-label="阅读进度同步" className="iread-panel iread-settings-section">
    <h2 className="iread-settings-section__title">阅读进度同步</h2>
    {queue.isPending ? <p role="status">检查离线进度…</p> : null}
    {queue.isError ? <QueryError title="无法读取同步队列" error={queue.error} onRetry={() => void queue.refetch()} /> : null}
    {queue.isSuccess && !records.length ? <p>没有待同步的离线进度。</p> : null}
    {action.isError ? <p role="alert">{action.error.message}</p> : action.data ? <p role="status">{action.data}</p> : null}
    <ul className="iread-offline-library__list">
      {records.map(record => {
        const book = books.find(pack => pack.book.bookId === record.bookId)?.book
        const local = record.queued ?? record.pending ?? record.inFlight
        const remote = record.conflict?.current ?? null
        const empty = record.conflict?.currentRevision === null && record.conflict.code === "revision_conflict"
        return <li key={record.bookId}>
          <div>
            <strong>{book?.title ?? "未保留本机副本的图书"} · {statuses[record.state]}</strong>
            <p>本机 {position(local)}{record.state === "conflict" ? " · 服务器 " + (empty ? "无位置，操作前将核对清空状态" : position(remote)) : ""}</p>
            {record.lastError ? <p>{record.lastError}</p> : null}
          </div>
          <div className="iread-offline-actions">
            {connected ? <>
            <Button variant="outline" asChild><Link to={`/books/${encodeURIComponent(record.bookId)}`}>查看图书</Link></Button>
            {record.state === "conflict" ? <>
              <Button disabled={action.isPending || (!empty && local?.fileVersion !== remote?.fileVersion)}
                onClick={() => action.mutate({ record, choice: "keep-local" })}>保留本机位置</Button>
              <Button variant="outline" disabled={action.isPending || (!remote && !empty)}
                onClick={() => action.mutate({ record, choice: "use-server" })}>{empty ? "采用服务器清空状态" : "采用服务器位置"}</Button>
            </> : <Button disabled={action.isPending || record.state === "syncing"}
              onClick={() => action.mutate({ record })}>立即同步</Button>}
            </> : <span>重新连接后可同步进度。</span>}
          </div>
        </li>
      })}
    </ul>
  </section>
}
