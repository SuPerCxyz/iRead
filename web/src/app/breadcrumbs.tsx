import { readingTool } from "@/features/hub/routes"
import { Fragment } from "react"
import { Link, useLocation } from "react-router-dom"

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"

import { parseShelfParam } from "@/features/library/shelves/shelf"
import { isDownloadedLibrary } from "@/features/offline/routes"
import { METADATA_SOURCES_PATH, normalizePathname } from "@/lib/path"

interface Crumb {
  label: string
  to?: string
}

function buildCrumbs(pathname: string, search: string): Crumb[] {
  const path = normalizePathname(pathname)
  const tool = readingTool(path, search)
  if (tool) {
    const crumbs = buildCrumbs(tool.parent, "")
    crumbs[crumbs.length - 1].to = tool.parent
    return [...crumbs, { label: tool.title }]
  }

  if (path === "/") {
    return [{ label: "首页" }]
  }

  if (path === "/library") {
    const params = new URLSearchParams(search)
    const manage = params.get("manage")
    const legacySeries = params.get("series")?.trim()
    const shelf = parseShelfParam(params.get("shelf")) ??
      (legacySeries ? parseShelfParam(`series:${legacySeries}`) : null)
    const seriesTitle = shelf?.kind === "series" ? shelf.name : ""
    const current = params.get("scope") === "text" ? "搜索正文"
      : manage === "series" ? (seriesTitle || "批量整理")
      : manage === "trash" ? "回收站" : manage !== null ? "批量整理"
      : isDownloadedLibrary(path, search) ? "已下载" : null
    return current ? [{ label: "首页", to: "/" }, { label: "书库", to: "/library" }, { label: current }]
      : [{ label: "首页", to: "/" }, { label: "书库" }]
  }

  if (path.startsWith("/books/")) {
    return [
      { label: "首页", to: "/" },
      { label: "书库", to: "/library" },
      { label: "书籍" },
    ]
  }

  if (path === "/excerpts") {
    return [{ label: "首页", to: "/" }, { label: "书摘" }]
  }

  if (path === "/settings") {
    return [{ label: "首页", to: "/" }, { label: "设置" }]
  }

  if (path === METADATA_SOURCES_PATH) {
    return [{ label: "首页", to: "/" }, { label: "设置", to: "/settings" }, { label: "元数据来源" }]
  }

  return [{ label: "首页", to: "/" }, { label: "页面不存在" }]
}

export function AppBreadcrumbs() {
  const location = useLocation()
  const crumbs = buildCrumbs(location.pathname, location.search)

  return (
    <Breadcrumb aria-label="面包屑">
      <BreadcrumbList>
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1
          return (
            <Fragment key={`${crumb.label}-${index}`}>
              <BreadcrumbItem>
                {crumb.to === undefined ? (
                  <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <Link to={crumb.to}>{crumb.label}</Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {isLast ? null : <BreadcrumbSeparator />}
            </Fragment>
          )
        })}
      </BreadcrumbList>
    </Breadcrumb>
  )
}
