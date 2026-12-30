import { useCallback, useEffect, useRef, useSyncExternalStore } from "react"
import type { Dispatch } from "react"
import type { ReaderShellAction } from "../session/reader-session"
import { isTextInputTarget } from "./reader-shell-model"

const layout = "(max-width: 767.98px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)"
const matches = () => window.matchMedia(layout).matches
function subscribe(update: () => void) {
  const query = window.matchMedia(layout)
  query.addEventListener("change", update)
  return () => query.removeEventListener("change", update)
}

export function useMobileReader() {
  return useSyncExternalStore(subscribe, matches, () => false)
}

const bar = "[data-reader-toolbar]"
function protectedInteraction() {
  const active = document.activeElement
  return isTextInputTarget(active) ||
    (active?.closest(bar) && active.matches("button:focus-visible, [role=slider]:focus-visible, a:focus-visible")) ||
    document.getSelection()?.isCollapsed === false ||
    document.querySelector('[data-reader-seek-dialog], [data-reader-seeking], [data-reader-more-menu][data-state="open"], [data-reader-toolbar] [aria-invalid="true"], .iread-document-sync[role="alert"]')
}

// 只在用户实际阅读时提前收起，排版或恢复阅读位置触发的滚动不算操作。
export function useMobileTools(mobile: boolean, visible: boolean, paused: boolean, dispatch: Dispatch<ReaderShellAction>) {
  const held = useRef(new Set<number>())
  const hide = useCallback(() => {
    if (mobile && visible && !paused && !held.current.size && !protectedInteraction()) dispatch({ type: "hide-toolbars" })
  }, [dispatch, mobile, paused, visible])

  const wake = useCallback((event: KeyboardEvent) => {
    if (!mobile || visible || paused || !["Tab", "F6"].includes(event.key) || event.altKey || event.metaKey ||
      event.ctrlKey || isTextInputTarget(event.target)) return
    event.preventDefault()
    dispatch({ type: "show-toolbars" })
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>("[data-reader-toolbar] button:enabled")?.focus({ preventScroll: true })
    })
  }, [dispatch, mobile, paused, visible])

  useEffect(() => {
    if (!mobile) {
      dispatch({ type: "show-toolbars" })
      return
    }
    if (paused) return
    if (!visible) {
      window.addEventListener("keydown", wake)
      return () => window.removeEventListener("keydown", wake)
    }
    let timer = 0
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(hide, 3000)
    }
    const pointers = held.current
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(bar)) pointers.add(event.pointerId)
      schedule()
    }
    const release = (event: PointerEvent) => {
      pointers.delete(event.pointerId)
      schedule()
    }
    const reset = () => {
      pointers.clear()
      schedule()
    }
    schedule()
    window.addEventListener("pointerdown", down, true)
    window.addEventListener("pointerup", release, true)
    window.addEventListener("pointercancel", release, true)
    window.addEventListener("keydown", schedule, true)
    window.addEventListener("focusin", schedule)
    window.addEventListener("focusout", schedule)
    window.addEventListener("focus", reset)
    document.addEventListener("selectionchange", schedule)
    return () => {
      window.clearTimeout(timer)
      pointers.clear()
      window.removeEventListener("pointerdown", down, true)
      window.removeEventListener("pointerup", release, true)
      window.removeEventListener("pointercancel", release, true)
      window.removeEventListener("keydown", schedule, true)
      window.removeEventListener("focusin", schedule)
      window.removeEventListener("focusout", schedule)
      window.removeEventListener("focus", reset)
      document.removeEventListener("selectionchange", schedule)
    }
  }, [dispatch, hide, mobile, paused, visible, wake])
  return { hide, wake }
}
