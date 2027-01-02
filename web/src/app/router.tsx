import { lazy, useMemo } from "react"
import { Navigate, Route, Routes, useLocation, useMatch } from "react-router-dom"

import { AppShell } from "./app-shell"
import { AuthGate } from "@/features/auth/auth-gate"
import { DownloadedBooksPage } from "@/pages/downloaded-books-page"
import { HomePage } from "@/pages/home-page"
import { LibraryPage } from "@/pages/library-page"
import { NotFoundPage } from "@/pages/not-found-page"
import { useAuth } from "@/features/auth/context"
import { newClientSessionId } from "@/features/reader/session/reading-session-queue"
import { ReadingRunContext } from "@/features/reader/session/reading-run"
import { isReaderPreview, isShellPath, SHELL_PATHS } from "@/lib/path"
import { isDownloadedLibrary } from "@/features/offline/routes"

import { legacyDestination, readingTool } from "@/features/hub/routes"

const ReadingToolPage = lazy(() => import("@/pages/reading-tool-page"))
const OrganizePage = lazy(() => import("@/pages/organize-page").then(module => ({ default: module.OrganizePage })))
const TextSearchPage = lazy(() => import("@/pages/text-search-page").then(module => ({ default: module.TextSearchPage })))
const ExcerptsPage = lazy(() => import("@/pages/excerpts-page").then(module => ({ default: module.ExcerptsPage })))
const BookPage = lazy(() => import("@/pages/book-page").then(module => ({ default: module.BookPage })))
const DocumentPreviewPage = lazy(() => import("@/pages/document-preview-page").then(module => ({ default: module.DocumentPreviewPage })))
const MetadataSourcesPage = lazy(() => import("@/pages/metadata-sources-page").then(module => ({ default: module.MetadataSourcesPage })))
const ReaderPage = lazy(() => import("@/pages/reader-page").then(module => ({ default: module.ReaderPage })))
const SettingsPage = lazy(() => import("@/pages/settings-page").then(module => ({ default: module.SettingsPage })))

function LibraryRoute() {
  const { pathname, search } = useLocation()
  if (new URLSearchParams(search).get("scope") === "text") return <TextSearchPage key={search} />
  if (new URLSearchParams(search).has("manage")) return <OrganizePage key={search} />
  return isDownloadedLibrary(pathname, search) ? <DownloadedBooksPage /> : <LibraryPage />
}

export function AppRoutes() {
  // React Router 会解码路径后再匹配。先校验原始段，再为已知页面选择元素。
  const { pathname, search } = useLocation()
  const { phase } = useAuth()
  const reader = useMatch(SHELL_PATHS.reader)
  const readingBook = phase === "login" || phase === "setup" || isReaderPreview(search)
    ? undefined : reader?.params.id
  const runId = useMemo(() => readingBook ? newClientSessionId() : undefined, [readingBook])
  const knownPath = isShellPath(pathname)
  const tool = readingTool(pathname, search)
  const subpage = tool && <ReadingToolPage tool={tool} />

  return (
    <Routes>
      <Route element={<ReadingRunContext.Provider value={runId}><AuthGate /></ReadingRunContext.Provider>}>
        <Route element={<AppShell />}>
          {knownPath ? <>
            <Route caseSensitive path={SHELL_PATHS.home} element={new URLSearchParams(search).get("tab") === "daily" ? <Navigate replace to={"/library" + search} /> : <HomePage />} />
            <Route caseSensitive path={SHELL_PATHS.discover} element={<Navigate replace to={legacyDestination(search)} />} />
            <Route caseSensitive path={SHELL_PATHS.library} element={subpage ?? <LibraryRoute />} />
            <Route caseSensitive path={SHELL_PATHS.book} element={subpage ?? <BookPage />} />
            <Route caseSensitive path={SHELL_PATHS.excerpts} element={subpage ?? <ExcerptsPage />} />
            <Route caseSensitive path={SHELL_PATHS.settings} element={<SettingsPage />} />
            <Route caseSensitive path={SHELL_PATHS.metadataSources} element={<MetadataSourcesPage />} />
          </> : null}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        {knownPath ? <>
          <Route caseSensitive path={SHELL_PATHS.documentPreview} element={<DocumentPreviewPage />} />
          <Route caseSensitive path={SHELL_PATHS.reader} element={<ReaderPage />} />
        </> : null}
      </Route>
    </Routes>
  )
}
