import {
  ApiError,
  fetchAuthStatus,
  isRecord,
} from "@/lib/api"

import type { ReaderProfile } from "../types"

/**
 * 阅读会话上报。字段必须与服务端 `POST /api/v1/reading/sessions` 的
 * 严格 JSON 结构完全一致：服务端拒绝未知字段，因此本机队列 ID 只留在
 * 本地队列里，不进入请求体。
 *
 * 这里不复用统一 API 入口的 401 通知：阅读统计属于后台尽力上报，
 * 登录失效时应静默失败而不是把正在阅读的用户踢出登录。CSRF 失效
 * 仍按统一策略刷新一次令牌后重试。
 */

export const READING_SESSIONS_ENDPOINT = "/api/v1/reading/sessions"

export interface ReadingSessionReport {
  bookId: string
  profile: ReaderProfile
  startedAt: string
  endedAt: string
  durationSeconds: number
  pagesDelta: number
  runId?: string
  startPage?: number | null
  endPage?: number | null
}

export interface ReadingSessionSendOptions {
  keepalive?: boolean
  signal?: AbortSignal
}

export interface ReadingSessionTransport {
  send(
    report: ReadingSessionReport,
    options?: ReadingSessionSendOptions,
  ): Promise<void>
}

interface SessionResponse {
  ok: boolean
  status: number
  csrfFailure: boolean
}

function requestBody(report: ReadingSessionReport): string {
  return JSON.stringify({
    bookId: report.bookId,
    profile: report.profile,
    startedAt: report.startedAt,
    endedAt: report.endedAt,
    durationSeconds: report.durationSeconds,
    pagesDelta: report.pagesDelta,
    runId: report.runId,
    startPage: report.startPage,
    endPage: report.endPage,
  })
}

function isCsrfFailure(status: number, payload: unknown): boolean {
  if (status !== 403) {
    return false
  }
  if (!isRecord(payload) || !isRecord(payload.error)) {
    return false
  }
  const envelope = payload.error
  if (
    envelope.code === "csrf_invalid" ||
    envelope.code === "csrf_expired"
  ) {
    return true
  }
  return (
    isRecord(envelope.details) &&
    (envelope.details.reason === "csrf_invalid" ||
      envelope.details.reason === "csrf_expired")
  )
}

async function postSession(
  report: ReadingSessionReport,
  options: ReadingSessionSendOptions,
  csrfToken: string | null,
): Promise<SessionResponse> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  }
  if (csrfToken !== null && csrfToken.length > 0) {
    headers["X-CSRF-Token"] = csrfToken
  }
  const response = await fetch(READING_SESSIONS_ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    headers,
    body: requestBody(report),
    keepalive: options.keepalive === true,
    signal: options.signal,
  })
  const text = await response.text()
  let payload: unknown = null
  if (text.length > 0) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  return {
    ok: response.ok,
    status: response.status,
    csrfFailure: isCsrfFailure(response.status, payload),
  }
}

export function createReadingSessionTransport(
  options: { getCsrfToken?: () => string | null } = {},
): ReadingSessionTransport {
  // 记住刷新后的令牌：hook 里的 ref 只在认证上下文变化时更新，
  // 这里缓存后后续心跳不必每个请求都多一次 403 往返。
  let cachedToken: string | null = null
  const resolveToken = (): string | null => {
    // 刷新得到的令牌优先：hook 的 ref 可能仍是被服务端判定过期的旧值，
    // 下一次心跳不应再用旧令牌重复 403。
    if (cachedToken !== null) {
      return cachedToken
    }
    const current = options.getCsrfToken?.() ?? null
    return current !== null && current.length > 0 ? current : null
  }
  return {
    async send(report, sendOptions = {}) {
      let token = resolveToken()
      let result: SessionResponse
      try {
        result = await postSession(report, sendOptions, token)
      } catch (error) {
        throw error instanceof Error
          ? error
          : new Error("阅读会话上报失败。")
      }
      if (!result.ok && result.csrfFailure && sendOptions.keepalive !== true) {
        // 刷新内存令牌后重试一次；keepalive 阶段不能再发认证状态请求。
        try {
          token = (await fetchAuthStatus()).csrfToken
          cachedToken = token
        } catch (error) {
          throw error instanceof Error
            ? error
            : new Error("阅读会话上报失败。")
        }
        result = await postSession(report, sendOptions, token)
      }
      if (!result.ok) {
        throw new ApiError(
          result.status,
          "reading_session_failed",
          `阅读会话上报返回 HTTP ${result.status}。`,
          "",
          {},
        )
      }
    },
  }
}
