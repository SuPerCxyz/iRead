import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, Download } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Link, useParams, useSearchParams } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { bookDownloadUrl, fetchBookDetail } from "@/features/library/api"
import { DocumentPreviewProblem } from "@/features/library/components/document-preview-problem"
import { QueryError } from "@/features/library/components/query-error"
import { documentSession, type DocumentPosition, type PositionIssue } from "@/features/library/document-position"
import type { BookDetail } from "@/features/library/types"
import { documentPreviewQuery, type DocumentPreview, type OfficePreview } from "@/features/library/document-preview"
import { useLoginOnAuthError } from "@/features/library/hooks"
import { libraryQueryKeys } from "@/features/library/query-keys"
import { FORMAT_LABELS, isDocumentFormat } from "@/features/library/types"
import { ReaderShell } from "@/features/reader/shell/reader-shell"
import { DocumentTextReader } from "@/features/reader/shell/document-text-reader"
import type { PdfReaderManifest } from "@/features/reader/types"

function pdfManifest(preview: OfficePreview): PdfReaderManifest {
  return {
    schemaVersion: 1,
    bookId: preview.bookId,
    fileVersion: preview.previewVersion,
    indexVersion: preview.indexVersion,
    format: "pdf",
    readingCapabilities: { canRead: true, unavailableReason: "", features: [] },
    toc: [],
    formatData: {
      contentHref: preview.contentHref,
      byteSize: preview.byteSize,
      pageCount: preview.pageCount,
      etag: `"${preview.previewVersion}"`,
    },
  }
}

export function DocumentPreviewPage() {
  const { id = "" } = useParams<{ id: string }>()
  const [params] = useSearchParams()
  const bookQuery = useQuery({
    queryKey: libraryQueryKeys.book(id),
    queryFn: ({ signal }) => fetchBookDetail(id, signal),
    networkMode: "always",
    retry: false,
    refetchInterval: (query) => query.state.data?.status === "indexing" ? 1800 : false,
  })
  const book = bookQuery.data
  const options = documentPreviewQuery(book)
  const preview = useQuery({ ...options, queryKey: [...options.queryKey, "reading"],
    gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false })
  useLoginOnAuthError(bookQuery.error ?? preview.error)
  const [reload, setReload] = useState(0)
  const refreshPreview = () => void preview.refetch().then(result => {
    if (result.isSuccess) setReload(previous => previous + 1)
  })
  if (book && !preview.isError && preview.data) {
    const data = preview.data
    const at = Number(params.get("at"))
    const target = !reload && params.has("source") && params.get("version") === data.fileVersion &&
      Number(params.get("index")) === data.indexVersion &&
      Number.isSafeInteger(at) && at > 0 && (data.kind === "pdf" ? params.get("source") === "page" && at <= data.pageCount
        : params.get("source") === "line") ? at : undefined
    if (!reload && params.has("source") && !target) return <DocumentFrame book={book} id={id}>
      <p role="alert">该结果已无法定位，请更新正文索引后重试。</p>
      <Button asChild><Link to="/library?scope=text">返回正文搜索</Link></Button>
    </DocumentFrame>
    return <DocumentReader target={target} key={JSON.stringify([id, data.fileVersion, data.indexVersion, data.revision, reload])}
      book={book} preview={data} refresh={refreshPreview} />
  }

  return (
    <DocumentFrame book={book} id={id}>
      {book === undefined ? (
        bookQuery.isError ? <QueryError title="无法加载书籍" error={bookQuery.error} onRetry={() => void bookQuery.refetch()} />
          : <p role="status">正在加载书籍…</p>
      ) : !isDocumentFormat(book.format) ? <p>这本书没有文档预览。</p>
        : preview.isError ? <DocumentPreviewProblem bookId={id} error={preview.error} refresh={refreshPreview} />
        : <p role="status">正在打开文档…</p>}
    </DocumentFrame>
  )
}

function positionLabel(position: DocumentPosition | null) {
  return position?.kind === "page" ? `第 ${position.page} 页` : position ? `第 ${position.line} 行` : "无进度"
}

function DocumentReader({ book, preview, refresh, target }: { target?: number; book: BookDetail; preview: DocumentPreview; refresh: () => void }) {
  const [issue, setIssue] = useState<PositionIssue | null>(null)
  const [session] = useState(() => documentSession(preview, setIssue, target))
  const [showPending, setShowPending] = useState(session.pendingBeforeJump)
  const manifest = useMemo(() => preview.kind === "pdf" ? pdfManifest(preview) : null, [preview])
  useEffect(() => {
    session.begin()
    window.addEventListener("pagehide", session.flush)
    return () => {
      window.removeEventListener("pagehide", session.flush)
      void session.flush()
    }
  }, [session])

  return <>
    {manifest ? <ReaderShell bookId={book.bookId} preview documentPreview={{ book, manifest, refresh, session }} /> :
      preview.kind !== "pdf" ? <DocumentFrame book={book} id={book.bookId}>
        <DocumentTextReader preview={preview} refresh={refresh} session={session} />
      </DocumentFrame> : null}
    {!issue && showPending && <aside role="status" className="iread-document-sync">
      本机有待同步的位置，已优先恢复。同步完成后请重新打开搜索结果。
      <Button variant="outline" size="sm" onClick={() => setShowPending(false)}>知道了</Button>
    </aside>}
    {issue ? <aside role="alert" className="iread-document-sync">
      {issue.type === "conflict" ? <>
        <span>进度冲突。本机 {positionLabel(session.current())}，服务器 {positionLabel(issue.remote.position)}。</span>
        <Button size="sm" onClick={() => session.retry(issue.remote)}>保留本机当前位置</Button>
        <Button size="sm" variant="outline" onClick={() => { session.useRemote(issue.remote); refresh() }}>载入服务器位置</Button>
      </> : issue.type === "changed" ? <>
        <span>文档版本已更新，请重新打开。</span>
        <Button size="sm" onClick={refresh}>重新打开</Button>
      </> : <>
        <span>文档位置未同步，请检查网络后重试。</span>
        <Button size="sm" onClick={() => session.retry()}>重新同步</Button>
      </>}
    </aside> : null}
  </>
}

function DocumentFrame({ book, id, children }: { book?: BookDetail; id: string; children: React.ReactNode }) {
  return (
    <main className="iread-document-preview">
      <header className="iread-document-preview__header">
        <nav aria-label="文档操作" className="iread-document-preview__actions">
          <Button asChild variant="ghost" size="sm"><Link to={`/books/${encodeURIComponent(id)}`}>
            <ArrowLeft aria-hidden="true" />返回书籍详情
          </Link></Button>
          {book && isDocumentFormat(book.format) ? <Button asChild variant="outline" size="sm">
            <a href={bookDownloadUrl(id)}><Download aria-hidden="true" />下载原件</a>
          </Button> : null}
        </nav>
        {book && isDocumentFormat(book.format) ? <p className="iread-document-preview__format">{FORMAT_LABELS[book.format]}</p> : null}
        <h1 data-route-heading tabIndex={-1}>{book?.title ?? "文档预览"}</h1>
      </header>
      <div className="iread-document-preview__body">{children}</div>
    </main>
  )
}
