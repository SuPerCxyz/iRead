import { Route, Routes, useLocation } from "react-router-dom"

import { AppShell } from "./app-shell"
import { AuthGate } from "@/features/auth/auth-gate"
import { ExcerptsPage } from "@/pages/excerpts-page"
import { BookPage } from "@/pages/book-page"
import { DocumentPreviewPage } from "@/pages/document-preview-page"
import { HomePage } from "@/pages/home-page"
import { LibraryPage } from "@/pages/library-page"
import { DownloadedBooksPage } from "@/pages/downloaded-books-page"
import { MetadataSourcesPage } from "@/pages/metadata-sources-page"
import { NotFoundPage } from "@/pages/not-found-page"
import { ReaderPage } from "@/pages/reader-page"
import { SettingsPage } from "@/pages/settings-page"
import { isShellPath, SHELL_PATHS } from "@/lib/path"
import { isDownloadedLibrary } from "@/features/offline/routes"

function LibraryRoute() {
  const { pathname, search } = useLocation()
  return isDownloadedLibrary(pathname, search) ? <DownloadedBooksPage /> : <LibraryPage />
}

export function AppRoutes() {
  // React Router 会解码路径后再匹配。先校验原始段，再为已知页面选择元素。
  const knownPath = isShellPath(useLocation().pathname)

  return (
    <Routes>
      <Route element={<AuthGate />}>
        <Route element={<AppShell />}>
          {knownPath ? <>
            <Route caseSensitive path={SHELL_PATHS.home} element={<HomePage />} />
            <Route caseSensitive path={SHELL_PATHS.library} element={<LibraryRoute />} />
            <Route caseSensitive path={SHELL_PATHS.book} element={<BookPage />} />
            <Route caseSensitive path={SHELL_PATHS.excerpts} element={<ExcerptsPage />} />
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
