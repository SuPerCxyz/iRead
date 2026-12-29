import { useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { useAuth } from "@/features/auth/context"
import { formatByteSize } from "@/features/library/types"

import { supportsOfflineBooks } from "./access"
import { cancelOfflineDownload, deleteOfflineDownload, startOfflineDownload, useOfflineCatalog, useOfflineJobs } from "./downloads"
import { offlineDownloadError } from "./pack"
import type { OfflineBookIdentity } from "./pack-store"
import { DOWNLOADED_BOOKS_PATH, offlineBookPath } from "./routes"

export function BookOfflinePanel({ book }: { book: OfflineBookIdentity }) {
  const { phase, devNoAuth } = useAuth()
  const { generation, query } = useOfflineCatalog()
  const job = useOfflineJobs().find(item => item.book.bookId === book.bookId && item.book.fileVersion === book.fileVersion)
  const [deleteState, setDeleteState] = useState<"idle" | "removing" | "removed" | "error">("idle")
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const entry = query.data?.find(item => item.book.bookId === book.bookId)
  const complete = entry?.complete && entry.book.fileVersion === book.fileVersion
  const progress = job?.progress
  const pending = job?.status === "downloading"
  const canDownload = phase === "authenticated" && !devNoAuth && generation !== null && book.readingCapabilities.canRead
  const offlineSupported = supportsOfflineBooks()

  async function remove() {
    setDeleteState("removing")
    setDeleteError(null)
    try {
      await deleteOfflineDownload(book.bookId)
      setDeleteState("removed")
    } catch (error) {
      setDeleteState("error")
      setDeleteError(offlineDownloadError(error))
    }
  }

  return (
    <section className="iread-book__section" data-book-offline>
      <h3 tabIndex={-1} data-book-offline-heading>离线下载</h3>
      {!offlineSupported ? (
        <p>整本离线需要 HTTPS 或 localhost 的受信地址。当前地址仍可在线阅读。</p>
      ) : devNoAuth || generation === null ? (
        <p>离线下载需要在线登录管理员会话。</p>
      ) : query.isPending && !pending ? (
        <p role="status">正在检查本机下载状态…</p>
      ) : query.isError && !pending ? (
        <p role="alert">无法读取本机下载状态。<Button type="button" size="sm" variant="ghost" onClick={() => void query.refetch()}>重试</Button></p>
      ) : (
        <>
          <p role="status">
            {pending ? progress ? `已保存 ${progress.pieces} / ${progress.totalPieces} 项，${formatByteSize(progress.bytes)}` : "正在读取当前原件清单…" :
              complete ? `已下载到本机 · ${formatByteSize(entry.bytes)}` :
              entry ? "本机副本不完整或版本已变化。" : deleteState === "removed" ? "已移除本机副本。" : "尚未下载到本机。"}
          </p>
          {pending && progress ? (
            <Progress value={progress.pieces * 100 / progress.totalPieces}
              aria-valuenow={Math.round(progress.pieces * 100 / progress.totalPieces)} aria-label="离线下载进度" />
          ) : null}
          {job?.message ? <p role={job.status === "error" ? "alert" : "status"}>{job.message}</p> : null}
          {deleteError ? <p role="alert">{deleteError}</p> : null}
          {entry?.pendingEdits ? <p>有尚未同步的标注或书签。请先在已下载中同步或导出。</p> : null}
          <div className="iread-offline-actions">
            {pending ? <Button type="button" variant="outline" onClick={() => cancelOfflineDownload(book.bookId)}>取消下载</Button> :
              !complete && canDownload ? <Button type="button" disabled={deleteState === "removing" || !!entry?.pendingEdits || pending} onClick={() => {
                setDeleteState("idle")
                void startOfflineDownload(book)
              }}>{job?.message || entry ? "重新下载" : "下载到本机"}</Button> : null}
            {entry ? <Button type="button" variant="outline" disabled={deleteState === "removing" || !!entry?.pendingEdits || pending} onClick={() => void remove()}>
              {deleteState === "removing" ? "正在移除…" : "移除本机副本"}
            </Button> : null}
            {complete ? <Button asChild variant="outline"><Link to={offlineBookPath(book.bookId)}
              state={{ from: `/books/${encodeURIComponent(book.bookId)}`, scrollY: 0 }}>打开已下载图书</Link></Button> : null}
            <Button asChild variant="ghost"><Link to={DOWNLOADED_BOOKS_PATH}>查看已下载</Link></Button>
          </div>
        </>
      )}
    </section>
  )
}
