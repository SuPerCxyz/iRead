import { usePaper } from "@/features/appearance/paper"
import { X } from "lucide-react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"

import { AppNav } from "./app-nav"
import { useAppDrawer } from "./use-app-drawer"
import { useSidebarFocusReturn } from "./use-sidebar-focus-return"

export function AppSidebar() {
  const paper=usePaper()
  const drawer = useAppDrawer()
  const { openMobile, setOpenMobile } = useSidebar()
  const onCloseAutoFocus = useSidebarFocusReturn()
  const close = () => setOpenMobile(false)
  const navigation = <>
    <SidebarHeader className="iread-sidebar-header">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild size="lg">
            <Link to="/" aria-label={paper.name} onClick={close}>
              <img className="iread-sidebar-brand-icon" src={paper.icon||"/pwa-64x64.png"} alt="" width={32} height={32} />
              <span className="iread-sidebar-brand-label">{paper.name}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      {drawer && <Button type="button" variant="ghost" size="icon" className="iread-sidebar-close"
        aria-label="关闭导航" onClick={close}>
        <X aria-hidden="true" />
      </Button>}
    </SidebarHeader>
    <SidebarContent><AppNav /></SidebarContent>
  </>

  if (!drawer) return <Sidebar>{navigation}</Sidebar>
  return <Sheet open={openMobile} onOpenChange={setOpenMobile}>
    <SheetContent side="left" data-sidebar="sidebar" data-slot="sidebar" data-mobile="true"
      className="iread-navigation-drawer" showCloseButton={false} aria-describedby={undefined}
      onCloseAutoFocus={onCloseAutoFocus}>
      <SheetTitle className="iread-sr-only">主要导航</SheetTitle>
      {navigation}
    </SheetContent>
  </Sheet>
}
