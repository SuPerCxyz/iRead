import { LocalPassword } from "./local-password"
import { OpdsDevices } from "./opds-devices"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { QueryError } from "@/features/library/components/query-error"
import { describeApiError } from "@/features/library/errors"
import { AlertDialogConfirm } from "@/features/library/shelves/confirm-dialog"
import { apiGet, apiRequest } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/features/auth/context"

export function AccountSettings() {
  const { status, busy, devNoAuth, logout } = useAuth()
  return (
    <section className="iread-settings-section" aria-labelledby="settings-account-title">
      <h2 id="settings-account-title" className="iread-settings-section__title">账号与登录</h2>
      <p>{devNoAuth ? "开发预览 · 无密码" : "当前身份 · 管理员"}</p>
      <div className="iread-setting-row">
        {!devNoAuth && status?.authenticated && <div className="iread-account-identity">
          {status.profile?.username && <strong>{status.profile.username}</strong>}
          <p>{status.profile?.method === "oidc" ? "本次使用 OIDC 登录" : status.profile?.method === "password" ? "本次使用本地密码登录" : "已登录"}
            {status.passwordConfigured === false ? " · 尚未设置本地密码" : status.passwordConfigured ? " · 已设置本地密码" : ""}</p>
          <p className="iread-settings-note">登录设备与阅读设备分别授权。若设备遗失，请检查并撤销两处访问。</p>
        </div>}
        {!devNoAuth && status?.authenticated ? (
          <div>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void logout()}>
              {busy ? "正在退出…" : "退出登录"}
            </Button>
          </div>
        ) : null}
      </div>
      {!devNoAuth && status?.authenticated ? <><LocalPassword /><LoginSessions /><OpdsDevices /></> : null}
    </section>
  )
}

interface LoginSession {
  id: string
  userAgent: string
  current: boolean
  createdAt: string
  lastSeenAt: string
  expiresAt: string
}

function LoginSessions() {
  const [selected, setSelected] = useState<LoginSession | null>(null)
  const sessions = useQuery({
    queryKey: ["account", "sessions"],
    queryFn: ({ signal }) => apiGet<{ items: LoginSession[] }>("/api/v1/auth/sessions", signal),
    retry: false,
    gcTime: 0,
  })
  const revoke = useMutation({
    mutationFn: (session: LoginSession) => apiRequest<void>(`/api/v1/auth/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      setSelected(null)
      await sessions.refetch()
    },
  })
  return <section className="iread-settings-section" aria-labelledby="login-session-title">
    <div className="iread-setting-row">
      <h3 id="login-session-title" className="iread-settings-section__title">登录设备</h3>
      <Button variant="outline" disabled={sessions.isFetching} onClick={() => void sessions.refetch()}>刷新设备列表</Button>
    </div>
    {sessions.isError ? <QueryError title="无法读取登录设备" error={sessions.error} onRetry={() => void sessions.refetch()} /> : null}
    {sessions.isPending ? <p role="status">正在读取登录记录…</p> : null}
    {sessions.data?.items.length === 0 && <p>暂无登录设备。</p>}
    {revoke.isSuccess ? <p role="status">已撤销该设备的登录会话。</p> : null}
    <ul className="iread-offline-library__list">
      {sessions.data?.items.map(session => <li key={session.id}>
        <div>
          <strong>{session.current ? "当前设备" : "其他设备"}</strong>
          <p>{session.userAgent || "未知浏览器"}</p>
          <p>最近使用 {new Date(session.lastSeenAt).toLocaleString()} · 到期 {new Date(session.expiresAt).toLocaleString()}</p>
        </div>
        {!session.current ? <Button variant="outline" disabled={revoke.isPending}
          onClick={() => { revoke.reset(); setSelected(session) }}>撤销登录</Button> : null}
      </li>)}
    </ul>
    <AlertDialogConfirm open={selected !== null} title="撤销这次登录？" confirmLabel="确认撤销"
      description={`${selected?.userAgent || "未知浏览器"} 需要重新登录。撤销不会立即清除断网设备上的已下载内容。`}
      busy={revoke.isPending} error={revoke.isError ? describeApiError(revoke.error, { fallback: "撤销失败，请重试。" }) : null}
      onOpenChange={open => { if (!open && !revoke.isPending) setSelected(null) }}
      onConfirm={() => { if (selected && !selected.current) revoke.mutate(selected) }} />
  </section>
}
