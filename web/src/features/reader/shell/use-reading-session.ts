import { useCallback, useContext, useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { AuthContext } from "@/features/auth/context"
import { libraryQueryKeys } from "@/features/library/query-keys"
import type { ReaderLocation } from "../types"
import type { ReaderEngine } from "./engine"
import { readerProfileFromViewport } from "../settings/reader-profile"

import { createReadingSessionTransport } from "../session/reading-session-api"
import { ReadingRunContext } from "../session/reading-run"
import { ReadingSessionTracker } from "../session/reading-session-tracker"
import { readingQueryKeys } from "@/features/reading/query-keys"

/**
 * 把阅读会话计时挂到共享 Shell：
 * - 引擎 ready 且初始位置已恢复（`enabled`）后开始计时；
 * - 计时器按 bookId 创建，切书/卸载时先结算上一本；
 * - 开始后不因进度查询的短暂 pending 而中断同一次阅读；
 * - 不产生 React 状态更新，不触发重渲染。
 */

export interface UseReadingSessionOptions {
  bookId: string
  enabled: boolean
  engine: ReaderEngine | null
  location: ReaderLocation | null
  preview?: boolean
}

export interface UseReadingSessionResult {
  /** 用户交互标记；EPUB iframe 内的事件也通过它转发。 */
  markInteraction: () => void
}

/** 与一次阅读保持相同归属：打开时按视口解析 web/mobile。 */
function currentProfile(): ReturnType<typeof readerProfileFromViewport> {
  if (typeof window === "undefined") {
    return "web"
  }
  return readerProfileFromViewport(window.innerWidth)
}

export function useReadingSession({
  bookId,
  enabled,
  engine,
  location,
  preview,
}: UseReadingSessionOptions): UseReadingSessionResult {
  const auth = useContext(AuthContext)
  const runId = useContext(ReadingRunContext)
  const queryClient = useQueryClient()
  const csrfTokenRef = useRef<string | null>(
    auth?.status?.csrfToken ?? null,
  )
  const trackerRef = useRef<ReadingSessionTracker | null>(null)

  useEffect(() => {
    const token = auth?.status?.csrfToken ?? null
    if (token !== null && token.length > 0) {
      csrfTokenRef.current = token
    }
  }, [auth])

  // 每本书一个计时器；切书时先结算上一本再重建。
  useEffect(() => {
    if (preview) return
    const tracker = new ReadingSessionTracker({
      bookId,
      profile: currentProfile,
      runId,
      transport: createReadingSessionTransport({
        getCsrfToken: () => csrfTokenRef.current,
      }),
      onEvent: (event, detail) => {
        if (event === "sent" || event === "backfilled") {
          // 首页统计查询可能仍在 30s staleTime 内；标记失效让用户回到
          // 首页时读到刚上报的时长。不改变首页组件与布局。
          void queryClient.invalidateQueries({
            queryKey: readingQueryKeys.statsRoot,
          })
          void queryClient.invalidateQueries({ queryKey: libraryQueryKeys.book(typeof detail?.bookId === "string" ? detail.bookId : bookId) })
        }
      },
    })
    trackerRef.current = tracker
    return () => {
      if (trackerRef.current === tracker) {
        trackerRef.current = null
      }
      void tracker.dispose()
    }
  }, [bookId, preview, queryClient, runId])

  useEffect(() => {
    const tracker = trackerRef.current
    if (!enabled || !tracker || !engine) return
    tracker.start()
    // 首次恢复与 React 状态可能在同一帧就绪，不能读上一帧的占位首页。
    const position = engine.getLocation?.() ?? location
    if (!position) return
    if (position.locatorType !== "epub-cfi" && position.locatorType !== "epub-anchor") {
      tracker.observeLocation(position)
      return
    }
    // 复用实际正文的虚拟页映射。排版/插图就绪可能晚于定位事件。
    const visiblePage = () => engine.getReadingCoverageSample?.()?.ranges[0]?.[0] ?? null
    tracker.observeLocation(position, visiblePage())
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") tracker.observePage(visiblePage())
    }, 500)
    return () => window.clearInterval(timer)
  }, [bookId, enabled, engine, location, preview, runId])

  const markInteraction = useCallback(() => {
    trackerRef.current?.markInteraction()
  }, [])

  return { markInteraction }
}
