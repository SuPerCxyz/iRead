import { readingTool } from "@/features/hub/routes"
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
import { useAppDrawer } from "./use-app-drawer"
import { AppTopbar } from "./app-topbar"
import { MobileNav } from "./mobile-nav"
import { useBottomNavigation } from "./use-bottom-navigation"
import { useIPhoneBottomNavigation } from "./use-iphone-bottom-navigation"

function MobileSidebarThemeColor({ disabled }: { disabled: boolean }) {
  const { openMobile, setOpenMobile } = useSidebar()
  const drawer = useAppDrawer()

  useLayoutEffect(() => {
    if (!openMobile) return
    if (disabled || !drawer) {
      setOpenMobile(false)
      return
    }
    const root = document.documentElement
    root.setAttribute("data-mobile-sidebar-open", "")
    syncThemeColor(root)
    return () => {
      root.removeAttribute("data-mobile-sidebar-open")
      syncThemeColor(root)
    }
  }, [disabled, drawer, openMobile, setOpenMobile])

  return null
}

function AppShellFrame() {
  const { isMobile } = useSidebar()
  const bottomNavigationOnly = useBottomNavigation()
  const compactIPhoneBar = useIPhoneBottomNavigation()
  const homeRoute = useMatch(SHELL_PATHS.home)
  const libraryRoute = useMatch({ path: SHELL_PATHS.library, caseSensitive: true })
  const { pathname, search } = useLocation()
  const installed = useInstalledPwa()
  const params = new URLSearchParams(search)
  const librarySubpage = readingTool(pathname, search) || params.has("manage") || params.get("scope") === "text"
  const hasLibraryHeader = (isMobile || bottomNavigationOnly) && libraryRoute !== null &&
    isShellPath(pathname) && !isDownloadedLibrary(pathname, search) && !librarySubpage

  useLayoutEffect(() => {
    // 在定版 Provider 注册的冒泡监听前跳过快捷键，保留输入框默认行为。
    const skipSidebarShortcut = (event: KeyboardEvent) => {
      if (event.key === "b" && (event.metaKey || event.ctrlKey)) event.stopImmediatePropagation()
    }
    window.addEventListener("keydown", skipSidebarShortcut)
    return () => window.removeEventListener("keydown", skipSidebarShortcut)
  }, [])

  return (
    <>
      <MobileSidebarThemeColor disabled={bottomNavigationOnly} />
      {bottomNavigationOnly ? null : <AppSidebar />}
      <SidebarInset className="iread-inset" data-bottom-navigation={bottomNavigationOnly || undefined}
        data-iphone-bottom-navigation={compactIPhoneBar || undefined}>
        {!hasLibraryHeader ? <AppTopbar>
          {homeRoute !== null ? (
            <Button asChild size={installed ? "icon" : "sm"} variant="ghost" className="iread-topbar__search">
              <Link to={SHELL_PATHS.library} state={{ focusLibrarySearch: true }} aria-label="搜索" title="搜索">
                <Search aria-hidden="true" />
                {installed ? null : "搜索"}
              </Link>
            </Button>
          ) : null}
        </AppTopbar> : null}
        <div className="iread-main">
          <Outlet />
        </div>
        {bottomNavigationOnly && <MobileNav installed={installed} />}
      </SidebarInset>
      <UploadDialog />
    </>
  )
}

export function AppShell() {
  return (
    <UploadProvider>
      <SidebarProvider open className="iread-shell">
        <AppShellFrame />
      </SidebarProvider>
    </UploadProvider>
  )
}
