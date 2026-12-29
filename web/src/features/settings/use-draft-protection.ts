import { useEffect } from "react"

const drafts = new Set<symbol>()

export function confirmDraftExit() {
  return !drafts.size || window.confirm("还有未保存的内容或仅显示一次的设备凭据。确认已妥善处理并离开？")
}

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
}

function checkLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const link = event.target instanceof Element && event.target.closest("a[href]")
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || link.target === "_blank") return
  if (link.origin === location.origin && !confirmDraftExit()) {
    event.preventDefault()
    event.stopPropagation()
  }
}

// BrowserRouter 的站内历史带有 idx。仅在有未保存内容且用户明确取消离开时回到原条目。
let currentIndex: number | undefined
let returning = false
function checkTraversal(event: PopStateEvent) {
  if (!drafts.size) return
  const next: unknown = event.state?.idx
  if (typeof next !== "number" || typeof currentIndex !== "number") return
  if (returning && next === currentIndex) {
    returning = false
    return
  }
  const delta = currentIndex - next
  if (delta && !confirmDraftExit()) {
    event.stopImmediatePropagation()
    returning = true
    history.go(delta)
  } else currentIndex = next
}

// 必须在 BrowserRouter 注册监听前装配。否则浏览器可能先卸载表单，再分派余下的 popstate 监听。
if (typeof window !== "undefined") {
  window.addEventListener("popstate", checkTraversal, true)
  import.meta.hot?.dispose(() => window.removeEventListener("popstate", checkTraversal, true))
}

// 只登记表单是否有未保存值，不缓存密码、令牌或表单内容。
export function useDraftProtection(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const token = Symbol()
    drafts.add(token)
    currentIndex = history.state?.idx
    window.addEventListener("beforeunload", beforeUnload)
    document.addEventListener("click", checkLink, true)
    return () => {
      drafts.delete(token)
      if (drafts.size) return
      window.removeEventListener("beforeunload", beforeUnload)
      document.removeEventListener("click", checkLink, true)
      returning = false
    }
  }, [dirty])
}
