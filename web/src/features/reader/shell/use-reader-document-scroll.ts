import { useEffect, useLayoutEffect, useRef, type RefObject } from "react"

import type { ReaderEngine } from "./engine"
import {
  DOCUMENT_PAGE_SETTLE_MS,
  continuousDocumentScrollHeight,
  largerSwipeExtent,
  normalizePagePosition,
  pageDocumentScrollHeight,
  pageScrollTop,
  swipeDirectionFromExtent,
  type ReaderDocumentPagePosition,
  type ReaderDocumentScrollMode,
} from "./reader-document-scroll"

interface ReaderDocumentScrollOptions {
  active: boolean
  mode: ReaderDocumentScrollMode | null
  engine: ReaderEngine | null
  resolveTarget: () => HTMLElement | null
  spacerRef: RefObject<HTMLDivElement | null>
  pageSwipeEnabled: boolean
  onPageSwipe: (direction: "previous" | "next") => Promise<unknown> | unknown
}

type ScrollGuard = "window" | "target" | null

function createGuard() {
  let value: ScrollGuard = null
  let frame = 0
  return {
    get current() {
      return value
    },
    set(next: Exclude<ScrollGuard, null>) {
      value = next
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        frame = 0
        if (value === next) {
          value = null
        }
      })
    },
    clear() {
      window.cancelAnimationFrame(frame)
      frame = 0
      value = null
    },
  }
}

/**
 * 仅在移动浏览器非安装态、非全屏时启用。
 *
 * 连续模式把根滚动位置镜像到正文容器；分页模式把根滚动当作纵向滑动手势，
 * 结算后翻一页并重新对齐当前页槽。安装态、桌面和全屏不执行任何挂载。
 */
export function useReaderDocumentScroll({
  active,
  mode,
  engine,
  resolveTarget,
  spacerRef,
  pageSwipeEnabled,
  onPageSwipe,
}: ReaderDocumentScrollOptions): void {
  const resolveTargetRef = useRef(resolveTarget)
  const onPageSwipeRef = useRef(onPageSwipe)
  const pageSwipeEnabledRef = useRef(pageSwipeEnabled)
  const resyncPageRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    resolveTargetRef.current = resolveTarget
  }, [resolveTarget])
  useLayoutEffect(() => {
    onPageSwipeRef.current = onPageSwipe
  }, [onPageSwipe])
  useLayoutEffect(() => {
    pageSwipeEnabledRef.current = pageSwipeEnabled
  }, [pageSwipeEnabled])

  useEffect(() => {
    if (!active || mode !== "continuous" || engine === null) {
      return
    }
    const spacer = spacerRef.current
    if (spacer === null) {
      return
    }
    const guard = createGuard()
    const resizeObserver = new ResizeObserver(() => scheduleMeasure())
    const mutationObserver = new MutationObserver(() => {
      bindTarget()
      scheduleMeasure()
    })
    let target: HTMLElement | null = null
    let observedChild: Element | null = null
    let frame = 0
    let retryTimer = 0
    let retries = 0
    let disposed = false

    const setSpacerHeight = (height: number) => {
      spacer.style.height = `${Math.max(0, height)}px`
    }

    const maxScroll = () => target === null
      ? 0
      : Math.max(0, target.scrollHeight - target.clientHeight)

    const updateSpacer = () => {
      if (target === null) {
        setSpacerHeight(0)
        return
      }
      setSpacerHeight(
        continuousDocumentScrollHeight(
          window.innerHeight,
          target.scrollHeight,
          target.clientHeight,
        ),
      )
    }

    const syncWindowFromTarget = () => {
      if (target === null) {
        updateSpacer()
        return
      }
      updateSpacer()
      const top = Math.min(maxScroll(), Math.max(0, target.scrollTop))
      if (Math.abs(window.scrollY - top) > 0.5) {
        guard.set("target")
        window.scrollTo({ top, behavior: "instant" })
      }
    }

    const syncTargetFromWindow = () => {
      if (target === null) {
        updateSpacer()
        return
      }
      updateSpacer()
      const top = Math.min(maxScroll(), Math.max(0, window.scrollY))
      if (Math.abs(target.scrollTop - top) > 0.5) {
        guard.set("window")
        target.scrollTop = top
      }
    }

    const onTargetScroll = () => {
      if (disposed || guard.current === "window") {
        return
      }
      syncWindowFromTarget()
    }

    const onWindowScroll = () => {
      if (disposed || guard.current === "target") {
        return
      }
      syncTargetFromWindow()
    }

    const observeChild = () => {
      const child = target?.firstElementChild ?? null
      if (child === observedChild) {
        return
      }
      if (observedChild !== null) {
        resizeObserver.unobserve(observedChild)
      }
      observedChild = child
      if (observedChild !== null) {
        resizeObserver.observe(observedChild)
      }
    }

    const bindTarget = () => {
      const next = resolveTargetRef.current()
      if (next === target) {
        observeChild()
        return
      }
      if (target !== null) {
        target.removeEventListener("scroll", onTargetScroll)
        resizeObserver.unobserve(target)
      }
      if (observedChild !== null) {
        resizeObserver.unobserve(observedChild)
        observedChild = null
      }
      mutationObserver.disconnect()
      target = next
      if (target === null) {
        setSpacerHeight(0)
        return
      }
      target.addEventListener("scroll", onTargetScroll, { passive: true })
      resizeObserver.observe(target)
      observeChild()
      mutationObserver.observe(target, { childList: true })
      syncWindowFromTarget()
    }

    const measure = () => {
      if (disposed) {
        return
      }
      bindTarget()
      if (target === null) {
        setSpacerHeight(0)
        return
      }
      // 视口高度或正文重排后，以当前正文位置为准，避免地址栏变化造成跳位。
      guard.set("target")
      updateSpacer()
      syncWindowFromTarget()
    }

    const scheduleMeasure = () => {
      if (frame !== 0 || disposed) {
        return
      }
      frame = window.requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }

    const retryBind = () => {
      if (disposed || target !== null) {
        return
      }
      bindTarget()
      if (target === null && retries < 60) {
        retries += 1
        retryTimer = window.setTimeout(retryBind, 50)
      }
    }

    const onResize = () => scheduleMeasure()
    const viewport = window.visualViewport
    spacer.style.height = "0px"
    window.addEventListener("scroll", onWindowScroll, { passive: true })
    window.addEventListener("resize", onResize)
    viewport?.addEventListener("resize", onResize)
    bindTarget()
    retryBind()
    scheduleMeasure()

    return () => {
      disposed = true
      window.clearTimeout(retryTimer)
      window.cancelAnimationFrame(frame)
      guard.clear()
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener("scroll", onWindowScroll)
      window.removeEventListener("resize", onResize)
      viewport?.removeEventListener("resize", onResize)
      target?.removeEventListener("scroll", onTargetScroll)
      spacer.style.height = "0px"
    }
  }, [active, engine, mode, spacerRef])

  useEffect(() => {
    if (!active || mode !== "page" || engine === null) {
      return
    }
    const spacer = spacerRef.current
    if (spacer === null) {
      return
    }
    const guard = createGuard()
    let frame = 0
    let settleTimer = 0
    let disposed = false
    let gestureActive = false
    let turning = false
    let pending: "previous" | "next" | null = null
    let extent = 0
    let current: ReaderDocumentPagePosition = normalizePagePosition(0, 1)

    const pageHeight = () => Math.max(1, Math.round(window.innerHeight))

    const readPosition = () => {
      const position = engine.getDocumentScrollPage?.()
      return normalizePagePosition(position?.index ?? 0, position?.count ?? 1)
    }

    const setSpacerHeight = (height: number) => {
      spacer.style.height = `${Math.max(0, height)}px`
    }

    const updateLayout = (syncWindow: boolean) => {
      current = readPosition()
      const height = pageHeight()
      setSpacerHeight(pageDocumentScrollHeight(height, current.count))
      if (!syncWindow || gestureActive || turning || disposed) {
        return
      }
      const top = pageScrollTop(current.index, height)
      if (Math.abs(window.scrollY - top) > 0.5) {
        guard.set("target")
        window.scrollTo({ top, behavior: "instant" })
      }
    }

    const settle = async () => {
      if (disposed) {
        return
      }
      const direction = pending
      pending = null
      extent = 0
      if (direction === null) {
        gestureActive = false
        updateLayout(true)
        return
      }
      turning = true
      try {
        await onPageSwipeRef.current(direction)
      } catch {
        // 引擎错误由 Shell 反馈；这里只负责在结算后恢复根滚动对齐。
      } finally {
        turning = false
        gestureActive = false
        if (!disposed) {
          updateLayout(true)
        }
      }
    }

    const onWindowScroll = () => {
      if (disposed || guard.current === "target" || turning) {
        return
      }
      if (!pageSwipeEnabledRef.current) {
        window.clearTimeout(settleTimer)
        settleTimer = 0
        pending = null
        extent = 0
        gestureActive = false
        return
      }
      const selection = document.getSelection()
      const selectionActive =
        (selection !== null && !selection.isCollapsed) ||
        (engine.getSelection?.() ?? null) !== null
      if (selectionActive) {
        window.clearTimeout(settleTimer)
        settleTimer = 0
        pending = null
        extent = 0
        gestureActive = false
        return
      }
      const height = pageHeight()
      const anchor = pageScrollTop(current.index, height)
      const delta = window.scrollY - anchor
      extent = largerSwipeExtent(extent, delta)
      pending = swipeDirectionFromExtent(extent)
      gestureActive = true
      window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        void settle()
      }, DOCUMENT_PAGE_SETTLE_MS)
    }

    const measure = () => {
      if (disposed) {
        return
      }
      updateLayout(!gestureActive && !turning)
    }

    const scheduleMeasure = () => {
      if (frame !== 0 || disposed) {
        return
      }
      frame = window.requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }

    const onResize = () => scheduleMeasure()
    const onLocation = () => {
      if (!gestureActive && !turning) {
        updateLayout(true)
      }
    }
    const resync = () => {
      if (!disposed && !gestureActive && !turning) {
        updateLayout(true)
      }
    }

    const viewport = window.visualViewport
    spacer.style.height = "0px"
    window.addEventListener("scroll", onWindowScroll, { passive: true })
    window.addEventListener("resize", onResize)
    viewport?.addEventListener("resize", onResize)
    const unsubscribe = engine.subscribeLocation(onLocation)
    resyncPageRef.current = resync
    updateLayout(true)

    return () => {
      disposed = true
      if (resyncPageRef.current === resync) {
        resyncPageRef.current = null
      }
      window.clearTimeout(settleTimer)
      window.cancelAnimationFrame(frame)
      guard.clear()
      unsubscribe()
      window.removeEventListener("scroll", onWindowScroll)
      window.removeEventListener("resize", onResize)
      viewport?.removeEventListener("resize", onResize)
      spacer.style.height = "0px"
    }
  }, [active, engine, mode, spacerRef])

  useEffect(() => {
    if (!active || mode !== "page" || !pageSwipeEnabled) {
      return
    }
    resyncPageRef.current?.()
  }, [active, mode, pageSwipeEnabled])
}
