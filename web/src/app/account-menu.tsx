import { LogOut, UserRoundCog } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { useAuth } from "@/features/auth/context"

import { watchAvatarRetry } from "./avatar-retry"

function SessionAvatar({ src, initial }: { src: string; initial: string }) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<"loading" | "failed" | "loaded">("loading")

  useEffect(() => {
    if (state !== "failed") return
    return watchAvatarRetry(attempt, () => {
      setAttempt(current => current + 1)
      setState("loading")
    })
  }, [attempt, state])

  if (state === "failed") return initial
  const fallback = attempt > 0 && state === "loading"
  return <>
    {fallback && initial}
    <img key={attempt} src={src} width={32} height={32} alt="" referrerPolicy="no-referrer"
      hidden={fallback} onLoad={() => setState("loaded")} onError={() => setState("failed")} />
  </>
}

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
  const initial = Array.from(username)[0]
  const avatar = <span className="iread-account-avatar" aria-hidden="true">
    {profile?.avatarUrl
      ? <SessionAvatar key={username} src={profile.avatarUrl} initial={initial} />
      : initial}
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
          <bdi>{username}</bdi>
          <small>{label}</small>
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
