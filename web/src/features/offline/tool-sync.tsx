import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { markColors, annotationKey, excerptKey, readingEntriesKey, type ReaderAnnotation } from "@/features/reader/reading-tools"
import { chapterFavoritesKey, type ChapterRecord } from "@/features/reader/reading-entries"
import { readerQueryKeys } from "@/features/reader/shell/query-keys"

import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { readTools, type OfflineBook } from "./pack-store"
import { deleteOfflineDownload } from "./downloads"
import { syncTools, type ToolConflict } from "./tool-edits"

function chapterDescription(item: ChapterRecord | null) {
  return [item?.saved && "收藏", item?.note].filter(Boolean).join(" · ") || "未保留收藏和笔记"
}

function describe(item: ReaderAnnotation | null) {
  if (!item) return "不存在"
  return [item.highlighted && markColors[item.color ?? "yellow"] + "高亮", item.saved && "收藏", item.note].filter(Boolean).join(" · ") || "已移除"
}

export function ToolSync({ pack, connected }: { pack: OfflineBook; connected: boolean }) {
  const client = useQueryClient()
  const [conflict, setConflict] = useState<ToolConflict | null>(null)
  const sync = useMutation({
    networkMode: "always",
    mutationFn: (keepLocal?: boolean) => syncTools(pack,
      conflict && keepLocal !== undefined ? { conflict, keepLocal } : undefined),
    onSuccess: setConflict,
    onError: () => setConflict(null),
    onSettled: async () => {
      const id = pack.book.bookId
      await Promise.all([annotationKey(id), chapterFavoritesKey(id), readerQueryKeys.bookmarksRoot(id), readingEntriesKey, excerptKey]
        .map(queryKey => client.invalidateQueries({ queryKey })))
    },
  })
  if (!pack.pendingEdits) return sync.isSuccess ? <p role="status">书签与标注已同步。</p> : null
  return <div className="iread-settings-section">
    <p role="status">待同步书签与标注 {pack.pendingEdits} 条{connected ? "" : "，请先重新连接。"}</p>
    {sync.isError && <p role="alert">{sync.error.message || "同步失败，请重试。"} 未决修改仍在本机。</p>}
    {connected && (conflict?.type === "bookmark" ? <>
      <strong>删除书签冲突</strong>
      <p>本机已删除 · {conflict.local.label}</p>
      <p>服务器已修改 · {conflict.remote.label}</p>
      <div className="iread-offline-actions">
        <Button disabled={sync.isPending} onClick={() => sync.mutate(true)}>仍然删除</Button>
        <Button disabled={sync.isPending} variant="outline" onClick={() => sync.mutate(false)}>保留服务器书签</Button>
      </div>
    </> : conflict?.type === "chapter" ? <>
      <strong>章节记录冲突 · {conflict.local.title}</strong>
      <p>本机 · {chapterDescription(conflict.local)}</p>
      <p>服务器 · {chapterDescription(conflict.remote)}</p>
      <div className="iread-offline-actions">
        <Button disabled={sync.isPending} onClick={() => sync.mutate(true)}>保留本机章节记录</Button>
        <Button disabled={sync.isPending} variant="outline" onClick={() => sync.mutate(false)}>采用服务器章节记录</Button>
      </div>
    </> : conflict ? <>
      <strong>标注冲突 · {conflict.local.quote}</strong>
      <p>本机 · {describe(conflict.local)}</p>
      <p>服务器 · {describe(conflict.remote)}</p>
      <div className="iread-offline-actions">
        <Button disabled={sync.isPending} onClick={() => sync.mutate(true)}>保留本机标注</Button>
        <Button disabled={sync.isPending} variant="outline" onClick={() => sync.mutate(false)}>采用服务器标注</Button>
      </div>
    </> : <Button disabled={sync.isPending} variant="outline" onClick={() => sync.mutate(undefined)}>
      {sync.isPending ? "正在同步…" : "同步书签与标注"}
    </Button>)}
    <PendingFiles pack={pack} busy={sync.isPending} />
  </div>
}

function PendingFiles({ pack, busy }: { pack: OfflineBook; busy: boolean }) {
  const [revision, setRevision] = useState<number | null>(null)
  const files = useMutation({
    networkMode: "always",
    mutationFn: async (action: "export" | "confirm" | "discard") => {
      if (action === "discard" && revision !== null) {
        await deleteOfflineDownload(pack.book.bookId, { id: pack.id, revision })
        return
      }
      const snapshot = await readTools(pack)
      if (action === "confirm") { setRevision(snapshot.revision); return }
      const { added, deleted, changed, chapterChanges } = snapshot
      const { title, fileVersion, bookId } = pack.book
      const link = document.createElement("a")
      link.href = URL.createObjectURL(new Blob([JSON.stringify({ title, fileVersion, bookId, added, deleted, changed, chapterChanges }, null, 2)],
        { type: "application/json" }))
      link.download = "offline-edits-" + bookId + ".json"
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    },
  })
  return <details>
    <summary>无法同步时保留副本或放弃修改</summary>
    <p>导出的文件包含书签位置、所选原文及笔记，请妥善保管。当前仅支持手动查阅。</p>
    <Button variant="outline" size="sm" disabled={busy || files.isPending} onClick={() => files.mutate("export")}>导出未决修改</Button>
    <Button variant="ghost" size="sm" disabled={busy || files.isPending} onClick={() => files.mutate("confirm")}>放弃修改并移除副本</Button>
    {files.isError && revision === null && <p role="alert">{files.error.message}</p>}
    <AlertDialogConfirm open={revision !== null} title="永久放弃这本书的未同步修改？" busy={files.isPending}
      description={`《${pack.book.title}》本机副本及其未同步书签、标注、笔记将被删除，无法撤销。服务器原件保留。`}
      onOpenChange={open => { if (!open && !files.isPending) setRevision(null) }}
      onConfirm={() => files.mutate("discard")} confirmLabel="永久放弃并移除" error={files.error?.message} />
  </details>
}
