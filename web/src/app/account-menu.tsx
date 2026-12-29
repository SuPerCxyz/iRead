import { LogOut, UserRoundCog } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { useAuth } from "@/features/auth/context"

export function AccountMenu() {
  const { status, devNoAuth, busy, logout } = useAuth()
  const profile = devNoAuth ? undefined : status?.profile
  const method = devNoAuth ? "development" : profile?.method ?? "unknown"
  const username = profile?.username ?? (devNoAuth ? "开发模式" : "管理员")
  const label = {
    development: "开发模式 · 无密码",
    password: "本地密码登录",
    oidc: "OIDC 登录",
    unknown: "登录方式未知",
  }[method]
  const canRefresh = status?.oidcEnabled && (method === "unknown" || (method === "oidc" && !profile?.username))
  const [failed, setFailed] = useState(false)
  const avatar = <span className="iread-account-avatar" aria-hidden="true">
    {profile?.avatarUrl && !failed
      ? <img src={profile.avatarUrl} width={32} height={32} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : Array.from(username)[0]}
  </span>
  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger asChild>
      <Button type="button" variant="ghost" size="icon" className="iread-account-trigger"
        aria-label={`账号菜单，${username}`} disabled={busy}>
        {avatar}
      </Button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="iread-book-actions__menu iread-account-menu" align="end" sideOffset={6} collisionPadding={12}>
        <DropdownMenu.Label className="iread-account-summary">
          {avatar}
          <span>
            <bdi title={username}>{username}</bdi>
            <small>{label}</small>
          </span>
        </DropdownMenu.Label>
        {canRefresh && <p>重新使用 OIDC 登录可刷新账号资料。</p>}
        <DropdownMenu.Separator className="iread-account-divider" />
        <DropdownMenu.Item asChild className="iread-book-actions__item">
          <Link to="/settings?group=account"><UserRoundCog aria-hidden="true" />账号设置</Link>
        </DropdownMenu.Item>
        {!devNoAuth && <DropdownMenu.Item className="iread-book-actions__item" disabled={busy} onSelect={() => void logout()}>
          <LogOut aria-hidden="true" />退出登录
        </DropdownMenu.Item>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}
