import { readingTool } from "@/features/hub/routes"
import { ArrowLeft, PanelLeft, Upload } from "lucide-react"
import type { ReactNode } from "react"
import { useLocation, useMatch } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { useSidebar } from "@/components/ui/sidebar"
import { libraryReturnPath } from "@/features/library/filters"
import { isDownloadedLibrary } from "@/features/offline/routes"
import { uploadSummary } from "@/features/uploads/model"
import { useUploads } from "@/features/uploads/context"
import { METADATA_SOURCES_PATH, SHELL_PATHS, normalizePathname } from "@/lib/path"

import { AccountMenu } from "./account-menu"
import { useAppDrawer } from "./use-app-drawer"
import { AppBreadcrumbs } from "./breadcrumbs"
import { useBottomNavigation } from "./use-bottom-navigation"
import { useReturnNavigation } from "./use-return-navigation"

export function AppTopbar({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const location = useLocation()
  const detailRoute = useMatch({ path: SHELL_PATHS.book, caseSensitive: true })
  const pathname = normalizePathname(location.pathname)
  const params = new URLSearchParams(location.search)
  const textSearchRoute = pathname === SHELL_PATHS.library && params.get("scope") === "text"
  const organizeRoute = pathname === SHELL_PATHS.library && params.has("manage")
  const downloadedRoute = isDownloadedLibrary(location.pathname, location.search)
  const metadataRoute = pathname === METADATA_SOURCES_PATH
  const navigationState = location.state as { fromLibrary?: unknown } | null
  const fromLibrary = typeof navigationState?.fromLibrary === "string"
    ? navigationState.fromLibrary
    : ""
  const tool = readingTool(pathname, location.search)
  const returnFallback = tool ? tool.parent : organizeRoute
    ? libraryReturnPath(location.search)
    : textSearchRoute && fromLibrary
      ? "/library?" + fromLibrary
      : metadataRoute
        ? SHELL_PATHS.settings
        : SHELL_PATHS.library
  const returnNavigation = useReturnNavigation(returnFallback)
  const showReturn = tool !== null || detailRoute !== null || textSearchRoute || organizeRoute || downloadedRoute || metadataRoute
  const bottomNavigationOnly = useBottomNavigation()
  const { isMobile, openMobile, setOpenMobile } = useSidebar()
  const drawer = useAppDrawer()
  const showSidebar = drawer && !showReturn && !bottomNavigationOnly

  return (
    <header className={compact ? "iread-topbar iread-library-topbar" : "iread-topbar"}>
      <div className="iread-topbar__start">
        {showReturn ? (
          <Button type="button" variant="ghost" size="icon"
            className={detailRoute !== null ? "iread-topbar__back iread-topbar__detail-back" : "iread-topbar__back"}
            aria-label={returnNavigation.label} title={returnNavigation.label} onClick={returnNavigation.goBack}>
            <ArrowLeft aria-hidden="true" />
          </Button>
        ) : showSidebar ? (
          <Button type="button" variant="ghost" size="icon" data-slot="sidebar-trigger" className="iread-sidebar-trigger"
            aria-label="切换导航" aria-haspopup="dialog" aria-expanded={openMobile} onClick={() => setOpenMobile(true)}>
            <PanelLeft aria-hidden="true" />
          </Button>
        ) : null}
        {showReturn || showSidebar ? <Separator orientation="vertical" className="iread-topbar__separator" /> : null}
        <AppBreadcrumbs />
      </div>
      <div className="iread-topbar__end">
        {children}
        <AppTopbarUpload compact={isMobile || compact} />
        <AccountMenu />
      </div>
    </header>
  )
}

function AppTopbarUpload({ compact = false }: { compact?: boolean }) {
  const { openUpload, items, rejections } = useUploads()
  const progress = uploadSummary(items)
  const failed = progress.failed + progress.attention + rejections.length
  const count = failed || progress.uploading + progress.indexing
  return (
    <Button type="button" size={compact ? "icon" : "sm"} variant={compact ? "ghost" : "outline"}
      className="iread-topbar__upload" aria-label="上传图书" title={compact ? "上传图书" : undefined}
      onClick={openUpload}>
      <Upload aria-hidden="true" />
      {count > 0 && <span className="iread-upload-count" data-error={failed > 0}
        title={failed ? `${count} 项待处理` : `${count} 项正在上传或整理`}>{count > 99 ? "99+" : count}</span>}
      {compact ? null : <span className="iread-topbar__upload-label">上传</span>}
    </Button>
  )
}
