import { Compass, Bookmark, House, Library, Settings } from "lucide-react"
import type { LucideIcon } from "lucide-react"

import { METADATA_SOURCES_PATH, normalizePathname } from "@/lib/path"

export interface AppNavItem {
  title: string
  url: string
  icon: LucideIcon
  isActive: (pathname: string) => boolean
}

export const APP_NAV_ITEMS: AppNavItem[] = [
  {
    title: "首页",
    url: "/",
    icon: House,
    isActive: (pathname) => normalizePathname(pathname) === "/",
  },
  {
    title: "书库",
    url: "/library",
    icon: Library,
    isActive: (pathname) => {
      const normalized = normalizePathname(pathname)
      return (
        normalized === "/library" || normalized.startsWith("/books/")
      )
    },
  },
  {
    title: "发现", url: "/discover", icon: Compass, isActive: path => normalizePathname(path) === "/discover",
  },
  {
    title: "书摘",
    url: "/excerpts",
    icon: Bookmark,
    isActive: pathname => normalizePathname(pathname) === "/excerpts",
  },
  {
    title: "设置",
    url: "/settings",
    icon: Settings,
    isActive: (pathname) => {
      const normalized = normalizePathname(pathname)
      return normalized === "/settings" || normalized === METADATA_SOURCES_PATH
    },
  },
]
