import { useEffect, useRef } from "react"
import { useLocation, useNavigationType } from "react-router-dom"

function isEditableElement(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) {
    return false
  }
  if (element.isContentEditable) {
    return true
  }
  return ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName)
}

export function RouteFocus() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const focusLibrarySearch =
    navigationType === "PUSH" &&
    location.pathname === "/library" &&
    location.state?.focusLibrarySearch === true
  const { key, pathname, hash } = location
  const lastRoute = useRef({ key, pathname, hash })

  useEffect(() => {
    const previous = lastRoute.current
    if (previous.key === key) {
      return
    }
    lastRoute.current = { key, pathname, hash }

    // 搜索和筛选在同一页替换查询参数，保留当前控件的焦点。
    if (navigationType === "REPLACE" && previous.pathname === pathname && previous.hash === hash) {
      return
    }
    if (!focusLibrarySearch && isEditableElement(document.activeElement)) {
      return
    }

    const frame = window.requestAnimationFrame(() => {
      const search = focusLibrarySearch ? document.getElementById("library-search") : null
      const target = search ?? document.querySelector<HTMLElement>("[data-route-heading]")
      target?.focus({ preventScroll: true })
    })

    return () => window.cancelAnimationFrame(frame)
  }, [focusLibrarySearch, hash, key, navigationType, pathname])

  return null
}
