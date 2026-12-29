import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { fetchBookListPage } from "@/features/library/api"
import { QueryError } from "@/features/library/components/query-error"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { FORMAT_LABELS, type BookSummary } from "@/features/library/types"
import { refreshPackProgress } from "@/features/offline/pack-store"
import { localProgressRevisionStore, localReaderSnapshotStore } from "@/features/reader/session/local-snapshot"
import { fetchReaderProgress } from "@/features/reader/shell/reader-api"
import { ReaderProgressStore } from "@/features/reader/session/progress-store"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"
import { readingQueryKeys } from "@/features/reading/query-keys"
import { ApiError, apiPost } from "@/lib/api"
import { countUnsyncedProgressRecords } from "./cache/pending-progress"

interface Comparison {
  token: string
  localPage: number
  remotePage: number
  pageCount: number
  canPull: boolean
  canPush: boolean
  reason: string
}

type Action = "pull" | "push"

async function ensureSynced(id: string) {
  const store = new ReaderProgressStore()
  try {
    await store.open()
    const record = await store.getOutbox(id)
    if (record && countUnsyncedProgressRecords([record])) throw new Error("这本书有未同步的位置，请先完成同步再交换进度。")
    const snapshot = await store.getSnapshot(id)
    const savedAt = localReaderSnapshotStore.read(id)?.savedAt
    return async () => {
      const latest = new ReaderProgressStore()
      try {
        await latest.open()
        if (localReaderSnapshotStore.read(id)?.savedAt !== savedAt || !await latest.clearSynced(id, snapshot)) return false
        if (localReaderSnapshotStore.read(id)?.savedAt !== savedAt) return false
        localReaderSnapshotStore.remove(id)
        localProgressRevisionStore.remove(id)
        await refreshPackProgress(id, await fetchReaderProgress(id))
        return true
      } catch { return false } finally { latest.close() }
    }
  } finally { store.close() }
}

export function DeviceExchange({ id, document, refresh }: { id: string; document: string; refresh: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState("")
  const [search, setSearch] = useState<string | null>(null)
  const [target, setTarget] = useState<BookSummary | null>(null)
  const [preview, setPreview] = useState<Comparison | null>(null)
  const [action, setAction] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const client = useQueryClient()
  const books = useInfiniteQuery({
    queryKey: ["exchange-books", search], enabled: open && search !== null, gcTime: 0, retry: false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => fetchBookListPage({ q: search ?? "", cursor: pageParam }, signal),
    getNextPageParam: page => page.nextCursor,
  })
  function reset() {
    setTarget(null)
    setPreview(null)
    setMessage("")
    setError("")
  }
  async function exchange(book: BookSummary, operation: Action | "preview") {
    if (operation !== "preview" && (!preview || book !== target)) return
    setBusy(true)
    setTarget(book)
    setError("")
    setMessage("")
    try {
      const updateLocal = operation === "preview" ? null : await ensureSynced(book.bookId)
      const result = await apiPost<Comparison>("/api/v1/devices/" + encodeURIComponent(id) + "/exchange", {
        document, bookId: book.bookId, action: operation, token: operation === "preview" ? undefined : preview?.token,
      })
      setPreview(result)
      if (operation !== "preview") {
        setMessage(operation === "pull" ? "已将设备页码写入 iRead。" : "已将 iRead 页码发送到设备同步服务。")
        if (operation === "pull" && !await updateLocal?.()) {
          setMessage("服务器位置已更新，本机缓存暂未刷新，请联网重新打开核对。")
        }
        await Promise.all([refresh(), ...[readerQueryKeys.progress(book.bookId), readerQueryKeys.book(book.bookId),
          libraryQueryKeys.root, readingQueryKeys.root].map(queryKey => client.invalidateQueries({ queryKey }))])
      }
    } catch (cause) {
      setPreview(null)
      setError(cause instanceof ApiError && cause.status === 409 ? "位置已变化，请重新预览并核对。" :
        cause instanceof Error ? cause.message : "无法确认进度，请重新预览。")
    } finally {
      setAction(null)
      setBusy(false)
    }
  }
  const source = action === "pull" ? "KOReader" : "iRead"
  const destination = action === "pull" ? "iRead" : "KOReader"
  return <>
    <Button size="sm" variant="outline" disabled={busy} onClick={() => { reset(); setOpen(!open) }}>
      {open ? "关闭进度比对" : "匹配图书并比对"}
    </Button>
    {open && <section className="iread-settings-section">
      <p>请选择同一原件。仅支持 PDF、CBZ 和 CBR 的页码映射，不迁移页内偏移。</p>
      <form className="iread-offline-actions" onSubmit={event => { event.preventDefault(); reset(); setSearch(keyword.trim()) }}>
        <Input placeholder="书名或作者" aria-label="查找对应书籍" value={keyword} disabled={busy}
          onChange={event => { setKeyword(event.target.value); setSearch(null); reset() }} />
        <Button size="sm" disabled={busy}>查找书籍</Button>
      </form>
      {search !== null && <>
        {books.isPending && <p role="status">正在查找…</p>}
        {books.isError && <QueryError error={books.error} title="无法查找图书" onRetry={() => void books.refetch()} />}
        {books.isSuccess && !books.data.pages[0]?.books.length && <p>没有匹配的图书。</p>}
        {!target && <>
          {books.data?.pages.flatMap(page => page.books).map(book =>
            <Button key={book.bookId} className="iread-device-book" variant="outline" size="sm" disabled={busy} onClick={() => void exchange(book, "preview")}>
              {book.title} · {FORMAT_LABELS[book.format]}
            </Button>)}
          {books.hasNextPage && <Button size="sm" disabled={books.isFetching} onClick={() => void books.fetchNextPage()}>继续查找</Button>}
        </>}
      </>}
      {target && <>
        <strong>{target.title} · {FORMAT_LABELS[target.format]}</strong>
        {busy && <p role="status">正在核对位置…</p>}
        {preview && <>
          <p>iRead 第 {preview.localPage || "—"} 页 · KOReader 第 {preview.remotePage || "—"} 页 · 全书 {preview.pageCount || "—"} 页</p>
          {preview.reason && <p>{preview.reason}</p>}
          <div className="iread-offline-actions">
            {preview.canPull && <Button size="sm" disabled={busy} onClick={() => setAction("pull")}>采用 KOReader 页码</Button>}
            {preview.canPush && <Button size="sm" disabled={busy} onClick={() => setAction("push")}>发送 iRead 页码</Button>}
          </div>
        </>}
        <div className="iread-offline-actions">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void exchange(target, "preview")}>重新比对</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>重新选书</Button>
        </div>
      </>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <AlertDialogConfirm open={!!action} title={"更新 " + destination + " 进度？"} busy={busy} confirmLabel="确认更新页码"
        description={`请确认《${target?.title}》与设备文档 ${document} 是同一原件。将以 ${source} 第 ${action === "pull" ? preview?.remotePage : preview?.localPage} 页替换 ${destination} 的当前位置。`}
        onConfirm={() => { if (action && target) void exchange(target, action) }} onOpenChange={value => { if (!value && !busy) setAction(null) }} />
    </section>}
  </>
}
