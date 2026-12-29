import { useDraftProtection } from "./use-draft-protection"
import { useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { setLocalPassword } from "@/features/auth/api"
import { useAuth } from "@/features/auth/context"
import { validateSetupPassword } from "@/features/auth/model"
import { ApiError } from "@/lib/api"

type Problem = { field?: "password" | "confirmation"; message: string }

export function LocalPassword() {
  const { status, busy, refresh } = useAuth()
  const [editing, setEditing] = useState(false)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState<Problem | null>(null)
  const password = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)

  const [dirty, setDirty] = useState(false)
  useDraftProtection(dirty && !notice && editing && status?.passwordConfigured === false)
  if (notice) return <p role="status">{notice}</p>
  if (status?.passwordConfigured !== false) return null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || submitting.current || !password.current || !confirmation.current) return
    const invalid = validateSetupPassword(password.current.value)
    if (invalid) {
      setError({ field: "password", message: invalid })
      password.current.focus()
      return
    }
    if (password.current.value !== confirmation.current.value) {
      setError({ field: "confirmation", message: "两次输入的密码不一致。" })
      confirmation.current.focus()
      return
    }
    submitting.current = true
    setError(null)
    setPending(true)
    // 密码仅从当前表单提交，不进入查询缓存、URL 或持久化状态。
    try {
      await setLocalPassword(password.current.value)
      setNotice("已设置本地密码。下次也可以使用密码登录。")
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "password_already_set") {
        setNotice("本地密码已在其他页面设置，本次未覆盖。")
      } else {
        setError({ message: cause instanceof ApiError && cause.status === 429
          ? "尝试次数过多，请稍后重试。"
          : "未能确认密码是否设置成功。请检查网络，刷新页面后重试。" })
        return
      }
    } finally {
      submitting.current = false
      setPending(false)
    }
    await refresh()
  }

  return <section className="iread-settings-section" aria-labelledby="local-password-title">
    <h3 id="local-password-title" className="iread-settings-section__title">本地密码</h3>
    <p>当前账号尚未设置本地密码。补设后可在 OIDC 暂时不可用时登录。这项操作只能执行一次，请妥善保管密码。</p>
    {!editing ? <Button type="button" ref={trigger} variant="outline" disabled={busy}
      onClick={() => setEditing(true)}>设置本地密码</Button> :
      <form onInput={() => setDirty(!!(password.current?.value || confirmation.current?.value))} className="iread-settings-section" aria-busy={pending} noValidate onSubmit={event => void submit(event)}>
        <Field data-invalid={error?.field === "password" || undefined}>
          <FieldLabel htmlFor="local-password">本地密码</FieldLabel>
          <Input ref={password} id="local-password" type="password" autoComplete="new-password" autoFocus
            disabled={busy || pending} aria-invalid={error?.field === "password"}
            aria-describedby={error?.field === "password" ? "local-password-hint local-password-error" : "local-password-hint"} />
          <FieldDescription id="local-password-hint">至少 10 个字符，最多 128 字节。</FieldDescription>
        </Field>
        <Field data-invalid={error?.field === "confirmation" || undefined}>
          <FieldLabel htmlFor="local-password-confirmation">确认本地密码</FieldLabel>
          <Input ref={confirmation} id="local-password-confirmation" type="password" autoComplete="new-password"
            disabled={busy || pending} aria-invalid={error?.field === "confirmation"}
            aria-describedby={error?.field === "confirmation" ? "local-password-error" : undefined} />
        </Field>
        {error && <p id="local-password-error" role="alert">{error.message}</p>}
        <div className="iread-offline-actions">
          <Button type="submit" disabled={busy || pending}>{pending ? "正在保存…" : "保存本地密码"}</Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => {
            if (dirty && !window.confirm("放弃本次输入的密码？")) return
            setDirty(false)
            setEditing(false)
            setError(null)
            requestAnimationFrame(() => trigger.current?.focus())
          }}>取消</Button>
        </div>
      </form>}
  </section>
}
