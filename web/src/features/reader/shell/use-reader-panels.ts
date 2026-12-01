import { useCallback, useLayoutEffect, useReducer, useRef, useSyncExternalStore, type RefObject } from "react"

import { INITIAL_READER_SHELL_STATE, isTocPinned, readerShellReducer, type ReaderPanelId } from "../session/reader-session"

const SIDEBAR_MEDIA_QUERY = "(min-width: 1024px)"

type NavigationPanel = "toc" | "search"

export interface PanelNavigation {
  panel: NavigationPanel
  generation: number
}

function supportsSidebars() {
  return typeof window !== "undefined" && window.matchMedia(SIDEBAR_MEDIA_QUERY).matches
}

function subscribeWidth(onChange: () => void) {
  const media = window.matchMedia(SIDEBAR_MEDIA_QUERY)
  media.addEventListener("change", onChange)
  return () => media.removeEventListener("change", onChange)
}

export function useReaderSidebars() {
  return useSyncExternalStore(subscribeWidth, supportsSidebars, () => false)
}

export function useReaderPanels(stageRef: RefObject<HTMLDivElement | null>) {
  const sidebars = useReaderSidebars()
  const [shell, dispatch] = useReducer(readerShellReducer, INITIAL_READER_SHELL_STATE)
  const tocOpen = shell.toc !== "closed" && (sidebars || (shell.panel === null && shell.toc !== "pinned-sidebar"))
  const searchOpen = shell.panel === "search"
  const modalOpen = searchOpen || (!sidebars && (tocOpen || shell.panel === "settings"))
  const dockedToc = sidebars && tocOpen
  const pinned = isTocPinned(shell.toc)

  const tocTriggerRef = useRef<HTMLButtonElement>(null)
  const settingsTriggerRef = useRef<HTMLButtonElement>(null)
  const searchTriggerRef = useRef<HTMLButtonElement>(null)
  const tocCloseFocusRef = useRef<HTMLElement>(null)
  const searchCloseFocusRef = useRef<HTMLElement>(null)
  const generations = useRef({ toc: 0, search: 0 })
  const layout = useRef({ sidebars, pinned })

  useLayoutEffect(() => {
    if (layout.current.sidebars !== sidebars) {
      generations.current.toc++
      generations.current.search++
    }
    layout.current = { sidebars, pinned }
  }, [sidebars, pinned])

  const openPanel = useCallback((panel: ReaderPanelId) => {
    const { sidebars, pinned } = layout.current
    // 搜索始终与右栏互斥。固定的左栏有独立的导航请求。
    generations.current.search++
    if (panel === "toc" || !sidebars || !pinned) generations.current.toc++
    dispatch({ type: "show-toolbars" })
    dispatch({ type: "open-panel", panel, sidebars })
  }, [])

  const closePanel = useCallback((panel: ReaderPanelId, focusStage = false) => {
    const { sidebars } = layout.current
    if (panel !== "settings") {
      generations.current[panel]++
      const closeFocus = panel === "toc" ? tocCloseFocusRef : searchCloseFocusRef
      closeFocus.current = focusStage && (!sidebars || panel === "search") ? stageRef.current : null
    }
    if (panel === "toc") layout.current.pinned = false
    dispatch({ type: "close-panel", panel, sidebars })
    if (sidebars && panel !== "search") {
      const focused = document.activeElement
      // 异步跳转只接管本栏的焦点。右侧设置及其弹层仍由用户控制。
      if (focusStage && focused && focused !== document.body &&
        !focused.closest(`[data-reader-panel="${panel}"]`)) return
      const trigger = panel === "toc" ? tocTriggerRef.current : settingsTriggerRef.current
      const target = focusStage ? stageRef.current : trigger
      target?.focus({ preventScroll: true })
    }
  }, [stageRef])

  const togglePin = useCallback(() => {
    layout.current.pinned = !layout.current.pinned
    dispatch({ type: "pin-toc", pinned: layout.current.pinned })
  }, [])

  const startNavigation = useCallback((panel: NavigationPanel): PanelNavigation => ({
    panel,
    generation: ++generations.current[panel],
  }), [])

  const isCurrentNavigation = useCallback((request: PanelNavigation) =>
    request.generation === generations.current[request.panel], [])

  const finishNavigation = useCallback((request: PanelNavigation) => {
    if (!isCurrentNavigation(request)) return
    if (request.panel === "toc" && layout.current.sidebars && layout.current.pinned) return
    closePanel(request.panel, true)
  }, [closePanel, isCurrentNavigation])

  return {
    shell, dispatch, sidebars, tocOpen, searchOpen, modalOpen, dockedToc, pinned,
    tocTriggerRef, settingsTriggerRef, searchTriggerRef, tocCloseFocusRef, searchCloseFocusRef,
    openPanel, closePanel, togglePin, startNavigation, isCurrentNavigation, finishNavigation,
  }
}
