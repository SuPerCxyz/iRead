import { Link, useLocation, useMatch } from "react-router-dom"

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { parseLibraryFilters } from "@/features/library/filters"
import { ShelfNavigation } from "@/features/library/shelves/shelf-sidebar"

import { APP_NAV_ITEMS } from "./nav-items"

export function AppNav() {
  const location = useLocation()
  const libraryRoute = useMatch("/library")
  const { isMobile, setOpenMobile, state } = useSidebar()
  const shelf = libraryRoute === null
    ? null
    : parseLibraryFilters(new URLSearchParams(location.search)).shelf
  const showShelves = isMobile || state === "expanded"
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false)
  }

  return (
    <SidebarGroup>
      <SidebarGroupLabel>导航</SidebarGroupLabel>
      <SidebarMenu>
        {APP_NAV_ITEMS.map((item) => {
          const hasShelves = item.url === "/library" && showShelves
          const isActive = item.isActive(location.pathname) && (!hasShelves || shelf === null)
          return (
            <SidebarMenuItem key={item.url}>
              <SidebarMenuButton
                asChild
                isActive={isActive}
                tooltip={item.title}
              >
                <Link
                  to={item.url}
                  aria-current={isActive ? "page" : undefined}
                  onClick={closeMobile}
                >
                  <item.icon aria-hidden="true" />
                  <span>{item.title}</span>
                </Link>
              </SidebarMenuButton>
              {hasShelves ? (
                <ShelfNavigation shelf={shelf} onNavigate={closeMobile} />
              ) : null}
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}
