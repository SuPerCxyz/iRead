import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, Download } from "lucide-react"
import { useMemo } from "react"
import { Link, useParams } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { bookDownloadUrl, fetchBookDetail } from "@/features/library/api"
import { DocumentPreviewProblem } from "@/features/library/components/document-preview-problem"
import { QueryError } from "@/features/library/components/query-error"
import { documentPreviewQuery, fetchDocumentText, type OfficePreview, type TextPreview } from "@/features/library/document-preview"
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

function DocumentText({ preview, refresh }: { preview: TextPreview; refresh: () => void }) {
  const text = useQuery({
    queryKey: [...libraryQueryKeys.book(preview.bookId), "document-text", preview.fileVersion],
    queryFn: ({ signal }) => fetchDocumentText(preview, signal),
    networkMode: "always",
    retry: false,
    gcTime: 0,
  })
  useLoginOnAuthError(text.error)

  if (text.isError) return <QueryError title="无法打开文档内容" error={text.error} onRetry={() => {
    refresh()
    void text.refetch()
  }} />
  if (text.data === undefined) return <p role="status">正在打开文档…</p>
  return <DocumentTextReader key={`${preview.bookId}:${preview.fileVersion}`} preview={preview} text={text.data} />
}

export function DocumentPreviewPage() {
  const { id = "" } = useParams<{ id: string }>()
  const bookQuery = useQuery({
    queryKey: libraryQueryKeys.book(id),
    queryFn: ({ signal }) => fetchBookDetail(id, signal),
    networkMode: "always",
    retry: false,
    refetchInterval: (query) => query.state.data?.status === "indexing" ? 1800 : false,
  })
  const book = bookQuery.data
  const preview = useQuery(documentPreviewQuery(book))
  const manifest = useMemo(() => preview.data?.kind === "pdf" ? pdfManifest(preview.data) : null, [preview.data])
  useLoginOnAuthError(bookQuery.error ?? preview.error)
  const refreshPreview = () => void preview.refetch()
  if (book && !preview.isError && manifest !== null) {
    return <ReaderShell key={`${manifest.fileVersion}:${manifest.indexVersion}`} bookId={id} preview
      documentPreview={{ book, manifest, refresh: refreshPreview }} />
  }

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
      <div className="iread-document-preview__body">
        {book === undefined ? (
          bookQuery.isError ? <QueryError title="无法加载书籍" error={bookQuery.error} onRetry={() => void bookQuery.refetch()} />
            : <p role="status">正在加载书籍…</p>
        ) : !isDocumentFormat(book.format) ? <p>这本书没有文档预览。</p>
          : preview.isError ? <DocumentPreviewProblem bookId={id} error={preview.error} refresh={refreshPreview} />
          : preview.data && preview.data.kind !== "pdf" ? <DocumentText preview={preview.data} refresh={refreshPreview} />
          : <p role="status">正在打开文档…</p>}
      </div>
    </main>
  )
}
