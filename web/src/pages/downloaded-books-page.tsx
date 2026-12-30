import { ToolSync } from "@/features/offline/tool-sync"
import { useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { useAuth } from "@/features/auth/context"
import { FORMAT_LABELS, formatByteSize } from "@/features/library/types"
import { SyncCenter } from "@/features/offline/sync-center"
import { DownloadManagement } from "@/features/offline/download-management"
import { OfflineDownloadUsage } from "@/features/offline/download-usage"
import { cancelOfflineDownload, deleteOfflineDownload, startOfflineDownload, useOfflineCatalog, useOfflineJobs } from "@/features/offline/downloads"
import { offlineDownloadError } from "@/features/offline/pack"
import { DOWNLOADED_BOOKS_PATH, offlineBookPath } from "@/features/offline/routes"

export function DownloadedBooksPage() {
  const { phase, logout, busy, refresh } = useAuth()
  const catalog = useOfflineCatalog()
  const { generation, query } = catalog
  const jobs = useOfflineJobs()
  const [removing, setRemoving] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)
  const books = query.data ?? []
  const connected = phase === "authenticated"

  async function remove(bookId: string) {
    setRemoving(bookId)
    setNotice(null)
    try {
      await deleteOfflineDownload(bookId)
      setNotice({ text: "已移除本机副本。", error: false })
    } catch (error) {
      setNotice({ text: offlineDownloadError(error), error: true })
    } finally {
      setRemoving(null)
    }
  }

  return (
    <main className="iread-page iread-offline-library" data-standalone={!connected || undefined}>
      <div className="iread-page__content">
        <header className="iread-offline-library__header">
          <h1 className={connected ? "iread-sr-only" : undefined} data-route-heading tabIndex={-1}>已下载</h1>
          {connected ? <Button asChild variant="outline"><Link to="/library">返回书库</Link></Button> : (
            <div className="iread-offline-actions">
              <Button type="button" variant="outline" onClick={() => void refresh({ background: true })}>重新连接</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void logout()}>退出登录</Button>
            </div>
          )}
        </header>
        <section className="iread-panel iread-download-status" aria-label="本机下载概览">
          <OfflineDownloadUsage catalog={catalog} />
          {query.isSuccess && generation && <>
            <p>可离线阅读 {books.filter(book => book.complete).length} 本 · 待修复 {books.filter(book => !book.complete).length} 本 · 待同步修改 {books.filter(book => book.pendingEdits).length} 本</p>
            <p className="iread-settings-note">修复会重新下载原件。新副本准备好之前，本机旧副本会保留。请先处理待同步修改。</p>
          </>}
        </section>
        {generation && query.isSuccess && <DownloadManagement key={generation} books={books} />}
        {generation && query.isSuccess ? <SyncCenter connected={connected} books={books} /> : null}
        {generation !== null ? (
            <>
              {query.isSuccess && books.length === 0 && jobs.length === 0 ?
                <p className="iread-panel">此浏览器还没有下载图书。可在任一本可读图书的文件页下载。</p> : null}
              {notice ? <p role={notice.error ? "alert" : "status"}>{notice.text}</p> : null}
              {jobs.length ? <ul className="iread-offline-library__list">
                {jobs.map(job => (
                  <li key={job.book.bookId}>
                    <div>
                      <strong>{job.book.title}</strong>
                      {job.progress && <progress aria-label="下载进度" value={job.progress.pieces} max={job.progress.totalPieces} />}
                      <p role={job.status === "error" ? "alert" : "status"}>{job.progress ? `已保存 ${job.progress.pieces} / ${job.progress.totalPieces} 项` :
                        job.message ?? "正在下载到本机…"}</p>
                    </div>
                    {job.status === "downloading" ? <Button type="button" variant="outline" onClick={() => cancelOfflineDownload(job.book.bookId)}>取消下载</Button> :
                      connected ? <Button type="button" variant="outline" onClick={() => void startOfflineDownload(job.book, job.repair)}>重试</Button> : null}
                  </li>
                ))}
              </ul> : null}
              {books.length ? <ul className="iread-offline-library__list">
                {books.map(pack => (
                  <li key={pack.book.bookId}>
                    <div>
                      <strong>{pack.book.title}</strong>
                      <p>{FORMAT_LABELS[pack.book.format]} · <span data-offline-pack-bytes={pack.bytes}>{formatByteSize(pack.bytes)}</span>
                        {pack.invalidated ? " · 原件已变化，请重新下载" : pack.complete ? null : " · 本机副本不完整"}</p>
                      <ToolSync key={pack.id} pack={pack} connected={connected} />
                    </div>
                    <div className="iread-offline-actions">
                      {pack.complete ? <Button asChild><Link to={offlineBookPath(pack.book.bookId)}
                        state={{ from: DOWNLOADED_BOOKS_PATH, scrollY: 0 }}>打开</Link></Button> : null}
                      {!pack.complete && !pack.pendingEdits && connected && !jobs.some(job => job.book.bookId === pack.book.bookId) ?
                        <Button disabled={removing !== null} onClick={() => void startOfflineDownload(pack.book, true)}>
                          {pack.invalidated ? "下载最新版本" : "修复本机副本"}
                        </Button> : null}
                      <Button type="button" variant="outline" disabled={removing !== null} onClick={() => void remove(pack.book.bookId)}>
                        {removing === pack.book.bookId ? "正在移除…" : "移除本机副本"}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul> : null}
            </>
          ) : null}
      </div>
    </main>
  )
}
