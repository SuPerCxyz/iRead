import { Button } from "@/components/ui/button"
import { useAuth } from "@/features/auth/context"

export function AccountSettings() {
  const { status, busy, devNoAuth, logout } = useAuth()
  return (
    <section className="iread-settings-section" aria-labelledby="settings-account-title">
      <h2 id="settings-account-title" className="iread-settings-section__title">账号与登录</h2>
      <p>{devNoAuth ? "开发预览 · 无密码" : "当前身份 · 管理员"}</p>
      {!devNoAuth && status?.authenticated ? (
        <div>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void logout()}>
            {busy ? "正在退出…" : "退出登录"}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
