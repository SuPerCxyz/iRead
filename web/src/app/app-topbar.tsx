import { ArrowLeft, PanelLeft, Upload } from "lucide-react"
import type { ReactNode } from "react"
import { useMatch } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { useSidebar } from "@/components/ui/sidebar"
import { uploadSummary } from "@/features/uploads/model"
import { useUploads } from "@/features/uploads/context"
import { SHELL_PATHS } from "@/lib/path"

import { AccountMenu } from "./account-menu"
import { useAppDrawer } from "./use-app-drawer"
import { AppBreadcrumbs } from "./breadcrumbs"
import { useIPhoneBottomNavigation } from "./use-iphone-bottom-navigation"
import { useReturnNavigation } from "./use-return-navigation"

export function AppTopbar({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const detailRoute = useMatch({ path: SHELL_PATHS.book, caseSensitive: true })
  const bookReturn = useReturnNavigation()
  const bottomNavigationOnly = useIPhoneBottomNavigation()
  const { isMobile, openMobile, setOpenMobile } = useSidebar()
  const drawer = useAppDrawer()
  const showSidebar = drawer && detailRoute === null && !bottomNavigationOnly

  return (
    <header className={compact ? "iread-topbar iread-library-topbar" : "iread-topbar"}>
      <div className="iread-topbar__start">
        {showSidebar ? (
          <Button type="button" variant="ghost" size="icon" data-slot="sidebar-trigger" className="iread-sidebar-trigger"
            aria-label="切换导航" aria-haspopup="dialog" aria-expanded={openMobile} onClick={() => setOpenMobile(true)}>
            <PanelLeft aria-hidden="true" />
          </Button>
        ) : detailRoute !== null ? (
          <Button type="button" variant="ghost" size="icon" className="iread-topbar__detail-back"
            aria-label={bookReturn.label} title={bookReturn.label} onClick={bookReturn.goBack}>
            <ArrowLeft aria-hidden="true" />
          </Button>
        ) : null}
        {showSidebar || detailRoute !== null ? <Separator orientation="vertical" className="iread-topbar__separator" /> : null}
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
