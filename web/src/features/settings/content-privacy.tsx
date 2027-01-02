import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { apiGet, apiPut, isRecord } from "@/lib/api"

const activityLabels = { assistant: "AI 阅读", siyuan: "思源", translation: "翻译", cover: "封面", metadata: "元数据", candidates: "候选书目" }
interface Activity {
  action: keyof typeof activityLabels
  allowed: boolean
  createdAt: string
  bookId?: string
}

export function ContentPrivacy({ bookId }: { bookId?: string }) {
  const client = useQueryClient()
  const path = bookId ? `/api/v1/books/${encodeURIComponent(bookId)}/privacy` : "/api/v1/settings/privacy"
  const flag = bookId ? "private" : "offline"
  const key = ["privacy", path]
  function parse(data: unknown) {
    if (!isRecord(data) || typeof data[flag] !== "boolean") throw new Error("无法确认联网权限")
    return data[flag]
  }
  const setting = useQuery({
    queryKey: key, queryFn: async ({ signal }) => parse(await apiGet(path, signal)), retry: false,
  })
  const update = useMutation({
    mutationFn: async (next: boolean) => parse(await apiPut(path, { [flag]: next })),
    onSuccess: value => {client.setQueryData(key, value); client.removeQueries({queryKey:["hub"]})},
    onError: () => setting.refetch(),
  })
  return <section className="iread-settings-section">
    <h3 className="iread-settings-section__title">{bookId ? "书籍隐私" : "内容服务联网权限"}</h3>
    <p className="iread-settings-note">{bookId
      ? "设为私密后，将阻止本书后续的在线书目、封面查询、翻译、思源发送及 OPDS 和 Kobo 取书。此前已发送的信息无法收回。"
      : "离线模式会阻止所有书籍访问第三方书目、封面、翻译、设备取书和思源服务，不影响登录或本地阅读。"}</p>
    {setting.isError ? <QueryError title="无法读取联网权限" error={setting.error} onRetry={() => void setting.refetch()} /> : null}
    {setting.isPending ? <p role="status">正在读取权限…</p> : null}
    {setting.isSuccess ? <div className="iread-offline-actions">
      <span role="status">{setting.data ? bookId ? "已设为私密" : "仅使用本地内容" : bookId ? "遵循全局联网设置" : "允许按配置联网"}</span>
      <Button variant="outline" disabled={update.isPending || setting.isFetching} onClick={() => update.mutate(!setting.data)}>
        {setting.data ? bookId ? "取消私密" : "关闭离线模式" : bookId ? "设为私密" : "启用离线模式"}
      </Button>
    </div> : null}
    {update.isError ? <p role="alert">{describeApiError(update.error, { fallback: "保存失败，请重试。" })}</p> : null}
  </section>
}

export function PrivacySettings() {
  const activity = useQuery({
    queryKey: ["privacy-activity"], queryFn: ({ signal }) =>
      apiGet<{ items: Activity[] }>("/api/v1/settings/privacy/activity", signal),
    retry: false, gcTime: 0,
  })
  return <>
    <ContentPrivacy />
    <SiyuanSettings />
    <section className="iread-settings-section">
      <h3 className="iread-settings-section__title">最近的联网权限检查</h3>
      <div className="iread-setting-row">
        <p className="iread-settings-note">记录授权结果，不代表外部服务已收到请求或成功响应。</p>
        <Button variant="outline" disabled={activity.isFetching} onClick={() => void activity.refetch()}>刷新记录</Button>
      </div>
      {activity.isPending && <p role="status">正在加载联网检查记录…</p>}
      {activity.isError ? <QueryError title="无法读取记录" error={activity.error} onRetry={() => void activity.refetch()} /> : null}
      {activity.isSuccess && !activity.data.items.length ? <p>暂无记录。</p> : null}
      <ul className="iread-offline-library__list">{activity.data?.items.map((entry, index) =>
        <li key={entry.createdAt + index}>
          <p>{new Date(entry.createdAt).toLocaleString()} · {activityLabels[entry.action] ?? entry.action} · {entry.allowed ? "允许" : "已阻止"}</p>
          {entry.bookId ? <Button variant="outline" asChild><Link to={`/books/${encodeURIComponent(entry.bookId)}`}>查看图书</Link></Button> : null}
        </li>)}</ul>
    </section>
  </>
}

export const siyuanPath = "/api/v1/notes/siyuan"
export interface SiyuanConfig { configured: boolean; enabled: boolean; notebookId: string }

function SiyuanSettings() {
  const config = useQuery({
    queryKey: ["siyuan-config"], queryFn: ({ signal }) => apiGet<SiyuanConfig>(siyuanPath, signal), retry: false,
  })
  const update = useMutation({
    mutationFn: (enabled: boolean) => apiPut<SiyuanConfig>(siyuanPath, { enabled }),
    onSettled: () => config.refetch(),
  })
  return <section className="iread-settings-section">
    <h3 className="iread-settings-section__title">思源笔记</h3>
    {config.isError && <QueryError title="无法核对思源授权" error={config.error} onRetry={() => void config.refetch()} />}
    {config.isPending && <p role="status">正在读取授权状态…</p>}
    {config.data && (config.data.configured ? <div className="iread-setting-row">
      <p>目标笔记本 {config.data.notebookId}。授权后可从书摘页逐次确认发送。撤销仅阻止今后发送。</p>
      <Button variant="outline" disabled={update.isPending || config.isFetching}
        onClick={() => update.mutate(!config.data.enabled)}>{config.data.enabled ? "撤销思源授权" : "授权发送到思源"}</Button>
    </div> : <p>请在服务器配置思源地址、令牌和目标笔记本。</p>)}
    {update.isError && <p role="alert">授权变更失败，请检查服务器配置。</p>}
  </section>
}
