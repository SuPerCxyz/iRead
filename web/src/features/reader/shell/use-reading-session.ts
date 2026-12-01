import { useCallback, useContext, useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { AuthContext } from "@/features/auth/context"
import { libraryQueryKeys } from "@/features/library/query-keys"
import type { ReaderLocation } from "../types"
import { readerProfileFromViewport } from "../settings/reader-profile"

import { createReadingSessionTransport } from "../session/reading-session-api"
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
  location: ReaderLocation | null
  preview?: boolean
}

export interface UseReadingSessionResult {
  /** 用户交互标记；EPUB iframe 内的事件也通过它转发。 */
  markInteraction: () => void
}

/** 与会话归属一致：上报时按当前视口解析 web/mobile。 */
function currentProfile(): ReturnType<typeof readerProfileFromViewport> {
  if (typeof window === "undefined") {
    return "web"
  }
  return readerProfileFromViewport(window.innerWidth)
}

export function useReadingSession({
  bookId,
  enabled,
  location,
  preview,
}: UseReadingSessionOptions): UseReadingSessionResult {
  const auth = useContext(AuthContext)
  const queryClient = useQueryClient()
  const csrfTokenRef = useRef<string | null>(
    auth?.status?.csrfToken ?? null,
  )
  const trackerRef = useRef<ReadingSessionTracker | null>(null)
  const locationRef = useRef<ReaderLocation | null>(location)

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
      transport: createReadingSessionTransport({
        getCsrfToken: () => csrfTokenRef.current,
      }),
      onEvent: (event) => {
        if (event === "sent" || event === "backfilled") {
          // 首页统计查询可能仍在 30s staleTime 内；标记失效让用户回到
          // 首页时读到刚上报的时长。不改变首页组件与布局。
          void queryClient.invalidateQueries({
            queryKey: readingQueryKeys.statsRoot,
          })
          void queryClient.invalidateQueries({ queryKey: libraryQueryKeys.book(bookId) })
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
  }, [bookId, preview, queryClient])

  useEffect(() => {
    if (!enabled) {
      return
    }
    // start() 幂等：enabled 反复变化也只开始一次。
    trackerRef.current?.start()
    // 计时开始时已知的当前位置作为页数基线，避免第一次翻页漏算。
    if (locationRef.current !== null) {
      trackerRef.current?.observeLocation(locationRef.current)
    }
  }, [enabled, bookId])

  // 位置变化（翻页/滚动/章节切换）只更新 tracker 的内部计数。
  useEffect(() => {
    locationRef.current = location
    if (location === null) {
      return
    }
    trackerRef.current?.observeLocation(location)
  }, [location])

  const markInteraction = useCallback(() => {
    trackerRef.current?.markInteraction()
  }, [])

  return { markInteraction }
}
