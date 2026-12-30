import { lazy } from "react"
import { Route, Routes, useLocation } from "react-router-dom"

import { AppShell } from "./app-shell"
import { AuthGate } from "@/features/auth/auth-gate"
import { DownloadedBooksPage } from "@/pages/downloaded-books-page"
import { HomePage } from "@/pages/home-page"
import { LibraryPage } from "@/pages/library-page"
import { NotFoundPage } from "@/pages/not-found-page"
import { isShellPath, SHELL_PATHS } from "@/lib/path"
import { isDownloadedLibrary } from "@/features/offline/routes"

const NovelShelf = lazy(() => import("@/features/novels/shelf"))
const NovelDetail = lazy(() => import("@/features/novels/detail"))
const NovelReader = lazy(() => import("@/features/novels/reader"))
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
  const { pathname } = useLocation()
  const knownPath = isShellPath(pathname)

  return (
    <Routes>
      <Route element={<AuthGate />}>
        <Route element={<AppShell />}>
          {knownPath ? <>
            <Route caseSensitive path={SHELL_PATHS.home} element={<HomePage />} />
            <Route caseSensitive path={SHELL_PATHS.library} element={<LibraryRoute />} />
            <Route caseSensitive path={SHELL_PATHS.novels} element={<NovelShelf />} />
            <Route caseSensitive path={SHELL_PATHS.novel} element={<NovelDetail key={pathname} />} />
            <Route caseSensitive path={SHELL_PATHS.book} element={<BookPage />} />
            <Route caseSensitive path={SHELL_PATHS.excerpts} element={<ExcerptsPage />} />
            <Route caseSensitive path={SHELL_PATHS.settings} element={<SettingsPage />} />
            <Route caseSensitive path={SHELL_PATHS.metadataSources} element={<MetadataSourcesPage />} />
          </> : null}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        {knownPath ? <>
          <Route caseSensitive path={SHELL_PATHS.documentPreview} element={<DocumentPreviewPage />} />
          <Route caseSensitive path={SHELL_PATHS.novelReader} element={<NovelReader key={pathname} />} />
          <Route caseSensitive path={SHELL_PATHS.reader} element={<ReaderPage />} />
        </> : null}
      </Route>
    </Routes>
  )
}
