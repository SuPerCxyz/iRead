import { useCallback } from "react"
import { createPath, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from "react-router-dom"

import { ReaderShell } from "@/features/reader/shell/reader-shell"
import type { OfflineOutlet } from "@/features/offline/offline-gate"
import { isRecord } from "@/lib/api"
import { isReaderPreview } from "@/lib/path"
import { requestsOfflineBook } from "@/features/offline/routes"

export function ReaderPage() {
  const { id } = useParams<{ id: string }>()
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const offline = useOutletContext<OfflineOutlet | null>()
  const state = isRecord(location.state) ? location.state : null
  const preview = isReaderPreview(params)
  const offlineRequested = requestsOfflineBook(location.search)
  const pack = offline?.offlineBook
  const offlineBook = offlineRequested && pack?.book.bookId === id ? pack : undefined
  const restartId = !preview && typeof state?.restart === "string" ? state.restart : undefined
  const clearRestart = useCallback(() => {
    if (!state) return
    const next = { ...state }
    delete next.restart
    navigate(createPath(location), { replace: true, state: next })
  }, [location, navigate, state])
  const annotation = Number(params.get("annotation"))
  const chapter = Number(params.get("chapter"))

  if (id === undefined || id.length === 0) {
    return (
      <main className="iread-reader-shell">
        <div className="iread-reader-shell__stage">
          <div className="iread-reader-shell__placeholder">
            <h1 className="iread-reader-shell__title" data-route-heading tabIndex={-1}>
              阅读器
            </h1>
            <p>缺少书籍编号，无法打开阅读器。</p>
          </div>
        </div>
      </main>
    )
  }

  const annotationId = !preview && Number.isSafeInteger(annotation) && annotation > 0 ? annotation : null
  return <ReaderShell key={`${id}:${offlineBook?.id ?? (preview ? "preview" : "reading")}`} bookId={id} preview={preview}
    searchTarget={!preview && !offlineBook && !annotationId && !chapter && params.has("source") ? params : undefined}
    offlineBook={offlineBook} offlineRequested={offlineRequested} annotationId={offlineBook ? null : annotationId}
    chapterId={!preview && !offlineBook && annotationId === null && Number.isSafeInteger(chapter) && chapter > 0 ? chapter : null}
    restartId={offlineBook ? undefined : restartId} onRestartAccepted={clearRestart} />
}
