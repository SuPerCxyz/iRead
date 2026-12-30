import { useQuery } from "@tanstack/react-query"
import { ApiError, apiGet, apiPost, apiRequest, apiPut } from "@/lib/api"
import type { Catalog, Chapter, Entry, Mark, Novel, Preferences, Progress, Site } from "./model"

export const root = "/api/v1/novels"
export const urlOf = (id: string) => root + "/" + encodeURIComponent(id)
export const key = (id: string) => ["novels", id] as const
export const shelfKey = ["novels", "shelf"] as const
export const tocKey = (id: string, sourceId: string) => [...key(id), "toc", sourceId] as const

export function useShelf() {
  return useQuery({ queryKey: shelfKey, queryFn: ({ signal }) => apiGet<{ items: Novel[]; sites: Site[] }>(root, signal),
    staleTime: 15_000, retry: false })
}
export function useNovel(id: string) {
  return useQuery({ queryKey: key(id), queryFn: ({ signal }) => apiGet<Novel>(urlOf(id), signal),
    staleTime: 0, refetchOnWindowFocus: false, retry: false })
}
export function tocOptions(id: string, sourceId: string) {
  return { queryKey: tocKey(id, sourceId), staleTime: 30_000, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }: { signal: AbortSignal }) => (await apiGet<{ items: Entry[] }>(
      urlOf(id) + "/sources/" + encodeURIComponent(sourceId) + "/chapters", signal)).items }
}
export const loadChapter = async (id: string, chapterId: string, signal?: AbortSignal, text?: string) => {
  const path = urlOf(id) + "/chapters/" + encodeURIComponent(chapterId)
  if (!text) {
    try { return await apiGet<Chapter>(path, signal) }
    catch (e) { if (!(e instanceof ApiError) || e.code !== "novel_uncached") throw e }
  }
  return apiPost<Chapter>(path, text ? { text } : {}, signal)
}
export interface ImportBody { url: string; manual?: unknown; novelId?: string }
export const previewNovel = (body: ImportBody) => apiPost<Catalog>(root + "/preview", body)
export const importNovel = (body: ImportBody) => apiPost<Novel>(root, body)
export const remove = (url: string) => apiRequest<{ ok: true }>(url, { method: "DELETE" })
export const refreshSource = (id: string, sourceId: string) => apiPost<Novel>(urlOf(id) + "/refresh", { sourceId })
export const saveProgress = (id: string, p: Progress, keepalive = false) => apiRequest<Progress>(urlOf(id) + "/progress", {
  method: "PUT", keepalive, body: { chapterId: p.chapterId, sourceId: p.sourceId, offset: p.offset, anchor: p.anchor, baseRevision: p.revision },
})
export const marksUrl = (id: string) => urlOf(id) + "/annotations"
export const getMarks = async (id: string, signal: AbortSignal) => (await apiGet<{ items: Mark[] }>(marksUrl(id), signal)).items
export const getPrefs = (id: string, signal: AbortSignal) => apiGet<Preferences>(urlOf(id) + "/preferences", signal)
export const savePrefs = (id: string, prefs: Preferences) => apiPut<Preferences>(urlOf(id) + "/preferences", {
  value: prefs.value, baseRevision: prefs.revision,
})

const messages: Record<string, string> = {
  novel_offline: "内容离线模式已启用。请在设置的「内容服务联网权限」中关闭离线模式，或使用已缓存和手动录入的章节。",
  novel_homepage: "这是网站首页。请在原站选书后粘贴详情、目录或章节链接。",
  novel_restricted: "原站拒绝访问。请在原站确认阅读权限。",
  novel_busy: "请求过于频繁，请稍后再试。",
  novel_verification: "原站需要人工验证。请在原站完成验证后，用辅助扩展导入可见内容，或手动补录。",
  novel_encoding: "文字编码异常，无法可靠识别正文。请粘贴清晰的原文。",
  novel_unavailable: "书源暂不可用，请稍后重试或更换书源。",
  novel_unsupported: "暂不支持此链接。请使用支持站点的小说链接。",
  novel_disabled: "该书源已停用，请在网络小说书架启用。",
  novel_incomplete: "内容不完整，请打开原站确认后补录。",
  novel_manual: "手动书源需要补录本章内容。",
  novel_duplicate: "这条链接已在书架中。",
  progress_conflict: "另一台设备已更新进度。",
  preferences_conflict: "其他设备已更改偏好。请重新载入后再调整。",
  annotation_conflict: "标注已在另一台设备更新，请重新选择。",
}
export function needsVerification(reason: unknown) {
  const code = reason instanceof ApiError ? reason.code : reason
  return code === "novel_verification" || code === "novel_restricted"
}

export function sourceError(code: string) {
  return messages[code] ?? "目录刷新未完成，请稍后重试。"
}

export function canAssist(e: unknown) {
  return e instanceof ApiError && ["novel_verification", "novel_restricted", "novel_busy", "novel_unavailable", "novel_encoding", "novel_incomplete"].includes(e.code)
}

export function message(e: unknown) {
  if (e instanceof ApiError) return messages[e.code] || e.message || "请求未完成，请重试。"
  return e instanceof Error && !(e instanceof TypeError) ? e.message : "无法连接服务，请检查网络后重试。"
}
