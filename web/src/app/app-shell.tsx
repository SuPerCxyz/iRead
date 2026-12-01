import { Search } from "lucide-react"
import { useLayoutEffect } from "react"
import { Link, Outlet, useLocation, useMatch } from "react-router-dom"

import { Button } from "@/components/ui/button"
import {
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar"
import { syncThemeColor } from "@/features/appearance/apply"
import { isDownloadedLibrary } from "@/features/offline/routes"
import { UploadDialog } from "@/features/uploads/upload-dialog"
import { UploadProvider } from "@/features/uploads/upload-provider"
import { isShellPath, SHELL_PATHS } from "@/lib/path"
import { useInstalledPwa } from "@/pwa/install-mode"

import { AppSidebar } from "./app-sidebar"
import { AppTopbar, AppTopbarUpload } from "./app-topbar"
import { MobileNav } from "./mobile-nav"
import { useIPhoneBottomNavigation } from "./use-iphone-bottom-navigation"

function MobileSidebarThemeColor() {
  const { isMobile, openMobile } = useSidebar()

  useLayoutEffect(() => {
    if (!isMobile || !openMobile) return
    const root = document.documentElement
    root.setAttribute("data-mobile-sidebar-open", "")
    syncThemeColor(root)
    return () => {
      root.removeAttribute("data-mobile-sidebar-open")
      syncThemeColor(root)
    }
  }, [isMobile, openMobile])

  return null
}

function AppShellFrame() {
  const { isMobile } = useSidebar()
  const bottomNavigationOnly = useIPhoneBottomNavigation()
  const homeRoute = useMatch(SHELL_PATHS.home)
  const libraryRoute = useMatch({ path: SHELL_PATHS.library, caseSensitive: true })
  const { pathname, search } = useLocation()
  const installed = useInstalledPwa()
  const hasLibraryHeader = (isMobile || installed) && libraryRoute !== null &&
    isShellPath(pathname) && !isDownloadedLibrary(pathname, search)

  useLayoutEffect(() => {
    if (!bottomNavigationOnly) return
    // 保留定版 SidebarProvider，拦截它对已经隐藏的侧栏开关的处理。
    const skipSidebarShortcut = (event: KeyboardEvent) => {
      if (event.key === "b" && (event.metaKey || event.ctrlKey)) event.stopImmediatePropagation()
    }
    window.addEventListener("keydown", skipSidebarShortcut, true)
    return () => window.removeEventListener("keydown", skipSidebarShortcut, true)
  }, [bottomNavigationOnly])

  return (
    <>
      {bottomNavigationOnly ? null : <>
        <MobileSidebarThemeColor />
        <AppSidebar />
      </>}
      <SidebarInset className="iread-inset" data-iphone-bottom-navigation={bottomNavigationOnly || undefined}>
        {!hasLibraryHeader ? <AppTopbar>
          {homeRoute !== null ? (
            <Button asChild size={installed ? "icon" : "sm"} variant="ghost" className="iread-topbar__search">
              <Link to={SHELL_PATHS.library} state={{ focusLibrarySearch: true }} aria-label="搜索" title="搜索">
                <Search aria-hidden="true" />
                {installed ? null : "搜索"}
              </Link>
            </Button>
          ) : null}
          <AppTopbarUpload />
        </AppTopbar> : null}
        <div className="iread-main">
          <Outlet />
        </div>
        <MobileNav />
      </SidebarInset>
      <UploadDialog />
    </>
  )
}

export function AppShell() {
  return (
    <UploadProvider>
      <SidebarProvider className="iread-shell">
        <AppShellFrame />
      </SidebarProvider>
    </UploadProvider>
  )
}
