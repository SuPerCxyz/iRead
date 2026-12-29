import { useLayoutEffect, useRef } from "react"
import { useLocation } from "react-router-dom"

import { useSidebar } from "@/components/ui/sidebar"

export function useSidebarFocusReturn() {
  const { openMobile } = useSidebar()
  const { key } = useLocation()
  const openedAt = useRef(key)

  useLayoutEffect(() => {
    if (openMobile) openedAt.current = key
  }, [openMobile, key])

  return (event: Event) => {
    event.preventDefault()
    // 切换路由后由 RouteFocus 接管，不让抽屉关闭动画抢走标题焦点。
    if (openedAt.current === key) {
      document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]')?.focus({ preventScroll: true })
    }
  }
}
