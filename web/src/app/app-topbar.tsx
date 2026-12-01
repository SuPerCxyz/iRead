import { ArrowLeft, Upload } from "lucide-react"
import type { ReactNode } from "react"
import { useMatch } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { useUploads } from "@/features/uploads/context"
import { SHELL_PATHS } from "@/lib/path"

import { AppBreadcrumbs } from "./breadcrumbs"
import { useIPhoneBottomNavigation } from "./use-iphone-bottom-navigation"
import { useReturnNavigation } from "./use-return-navigation"

export function AppTopbar({ children, className }: { children: ReactNode; className?: string }) {
  const detailRoute = useMatch({ path: SHELL_PATHS.book, caseSensitive: true })
  const bookReturn = useReturnNavigation()
  const bottomNavigationOnly = useIPhoneBottomNavigation()
  const showSidebar = detailRoute === null && !bottomNavigationOnly

  return (
    <header className={className ? `iread-topbar ${className}` : "iread-topbar"}>
      <div className="iread-topbar__start">
        {showSidebar ? (
          <SidebarTrigger aria-label="切换导航" className="iread-sidebar-trigger" />
        ) : detailRoute !== null ? (
          <Button type="button" variant="ghost" size="icon" className="iread-topbar__detail-back"
            aria-label={bookReturn.label} title={bookReturn.label} onClick={bookReturn.goBack}>
            <ArrowLeft aria-hidden="true" />
          </Button>
        ) : null}
        {showSidebar || detailRoute !== null ? <Separator orientation="vertical" className="iread-topbar__separator" /> : null}
        <AppBreadcrumbs />
      </div>
      <div className="iread-topbar__end">{children}</div>
    </header>
  )
}

export function AppTopbarUpload({ compact = false }: { compact?: boolean }) {
  const { openUpload } = useUploads()
  return (
    <Button type="button" size={compact ? "icon" : "sm"} variant={compact ? "ghost" : "outline"}
      className="iread-topbar__upload" aria-label="上传图书" title={compact ? "上传图书" : undefined}
      onClick={openUpload}>
      <Upload aria-hidden="true" />
      {compact ? null : <span className="iread-topbar__upload-label">上传</span>}
    </Button>
  )
}
