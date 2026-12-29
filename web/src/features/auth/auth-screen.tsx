import { Info } from "lucide-react"
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { ApiError } from "@/lib/api"

import { isSetupTokenInvalidError } from "./api"
import {
  validateLoginPassword,
  validateSetupPassword,
  validateSetupToken,
} from "./model"

interface AuthScreenProps {
  mode: "setup" | "login"
  notice: string | null
  busy: boolean
  setupTokenRequired: boolean
  onSetup: (password: string, setupToken?: string) => Promise<void>
  onLogin: (password: string) => Promise<void>
  passwordConfigured: boolean
  oidcConfigError: boolean
  onRetry: () => Promise<void>
  onOIDC?: () => Promise<void>
  oidcCallbackFailed?: boolean
}

interface FormError {
  message: string
  field?: "password" | "confirm" | "setupToken"
  summary?: boolean
}

function describeAuthError(
  caught: unknown,
  setupTokenVisible: boolean,
): FormError {
  if (!(caught instanceof ApiError)) {
    return {
      message: "认证请求失败，请稍后重试。",
      summary: true,
    }
  }
  if (caught.code === "network_error") {
    return {
      message: navigator.onLine
        ? "无法连接本机服务，请确认服务已启动后重试。"
        : "当前处于离线状态，无法建立新会话。请联网后重试。",
      summary: true,
    }
  }
  if (caught.status === 401) {
    return { message: "密码不正确。", field: "password" }
  }
  if (caught.status === 429) {
    return {
      message:
        caught.retryAfterSeconds === null
          ? "尝试次数过多，请稍后再试。"
          : `尝试次数过多，请在 ${caught.retryAfterSeconds} 秒后重试。`,
      summary: true,
    }
  }
  if (isSetupTokenInvalidError(caught)) {
    return setupTokenVisible
      ? { message: "安装令牌不正确", field: "setupToken" }
      : {
          message: "安装令牌不正确，请刷新页面后重试。",
          summary: true,
        }
  }
  if (caught.status === 403) {
    return {
      message: "安全校验失败，请刷新页面后重试。",
      summary: true,
    }
  }
  if (caught.status === 400) {
    return {
      message: caught.message,
      field: "password",
    }
  }
  if (caught.status === 409) {
    return {
      message: caught.message,
      summary: true,
    }
  }
  if (caught.status >= 500) {
    return {
      message: "服务器暂时无法完成请求，请稍后重试。",
      summary: true,
    }
  }
  return {
    message: caught.message,
    summary: true,
  }
}

export function AuthScreen({
  mode,
  notice,
  busy: passwordBusy,
  setupTokenRequired,
  onSetup,
  onLogin,
  passwordConfigured,
  oidcConfigError,
  onRetry,
  onOIDC,
  oidcCallbackFailed,
}: AuthScreenProps) {
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [setupToken, setSetupToken] = useState("")
  const [error, setError] = useState<FormError | null>(null)
  const [oidcPending, setOIDCPending] = useState(false)
  const submittingRef = useRef(false)
  const passwordRef = useRef<HTMLInputElement>(null)
  const confirmRef = useRef<HTMLInputElement>(null)
  const setupTokenRef = useRef<HTMLInputElement>(null)
  const summaryRef = useRef<HTMLParagraphElement>(null)

  const isSetup = mode === "setup"
  const busy = passwordBusy || oidcPending
  const oidcAvailable = onOIDC !== undefined && !oidcConfigError
  const showPassword = isSetup ? !oidcAvailable && !oidcConfigError : passwordConfigured
  const blocked = !showPassword && !oidcAvailable
  const showSetupToken = isSetup && showPassword && setupTokenRequired
  const retryHint = showPassword ? "请重试或使用密码登录。" : "请重试。"
  function description() {
    if (blocked) return isSetup
      ? "OIDC 配置有误。请检查服务端配置，再重新检查登录状态。"
      : "此账号尚未设置本地密码。请恢复服务端 OIDC 配置并重新启用，再检查登录状态。"
    if (isSetup) return oidcAvailable
      ? "首次登录时，系统将验证指定身份并自动创建管理员账号。"
      : "首次使用需要设置唯一的管理员密码。密码只保存在本机服务。"
    if (!showPassword) return "请使用已配置的 OIDC 身份登录。"
    return oidcAvailable ? "使用管理员密码或 OIDC 登录以访问你的书库。" : "输入管理员密码以继续访问你的书库。"
  }
  const passwordError = error?.field === "password" ? error.message : null
  const confirmError = error?.field === "confirm" ? error.message : null
  const setupTokenError =
    error?.field === "setupToken" ? error.message : null

  useEffect(() => {
    if (error === null) {
      return
    }
    if (error.field === "password") {
      passwordRef.current?.focus()
    } else if (error.field === "confirm") {
      confirmRef.current?.focus()
    } else if (error.field === "setupToken") {
      setupTokenRef.current?.focus()
    } else {
      summaryRef.current?.focus()
    }
  }, [error])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!showPassword || busy || submittingRef.current) {
      return
    }

    const passwordMessage = isSetup
      ? validateSetupPassword(password)
      : validateLoginPassword(password)
    if (passwordMessage !== null) {
      setError({ message: passwordMessage, field: "password" })
      return
    }
    if (isSetup && password !== confirmPassword) {
      setError({
        message: "两次输入的密码不一致。",
        field: "confirm",
      })
      return
    }
    if (showSetupToken) {
      const setupTokenMessage = validateSetupToken(setupToken)
      if (setupTokenMessage !== null) {
        setError({ message: setupTokenMessage, field: "setupToken" })
        return
      }
    }
    if (!navigator.onLine) {
      setError({
        message: "当前处于离线状态，无法建立新会话。请联网后重试。",
        summary: true,
      })
      return
    }

    setError(null)
    submittingRef.current = true
    try {
      if (isSetup) {
        await onSetup(password, showSetupToken ? setupToken : undefined)
      } else {
        await onLogin(password)
      }
    } catch (caught) {
      if (
        caught instanceof ApiError &&
        (caught.code === "already_initialized" ||
          caught.code === "oidc_required" ||
          caught.code === "not_initialized")
      ) {
        return
      }
      setError(describeAuthError(caught, showSetupToken))
    } finally {
      submittingRef.current = false
    }
  }

  const handleOIDC = async () => {
    if (!oidcAvailable || !onOIDC || busy || submittingRef.current) return
    submittingRef.current = true
    setError(null)
    setOIDCPending(true)
    try {
      await onOIDC()
    } catch (cause) {
      // 登录页打开期间，部署端可能关闭或重新配置了 OIDC。
      if (cause instanceof ApiError && (cause.status === 404 || cause.code === "oidc_not_available")) {
        await onRetry()
      }
      setError({
        message: "暂时无法开始 OIDC 登录。" + retryHint,
        summary: true,
      })
    } finally {
      submittingRef.current = false
      setOIDCPending(false)
    }
  }

  const passwordDescription =
    error?.field === "password" ? "auth-password-error" : undefined
  const confirmDescription =
    error?.field === "confirm" ? "auth-confirm-error" : undefined
  const passwordDescribedBy = [
    isSetup ? "auth-password-hint" : null,
    passwordDescription,
  ]
    .filter((value): value is string => value !== null)
    .join(" ")
  const confirmDescribedBy = [
    "auth-confirm-hint",
    confirmDescription,
  ]
    .filter((value): value is string => value !== null)
    .join(" ")
  const setupTokenDescription =
    error?.field === "setupToken" ? "auth-setup-token-error" : undefined
  const setupTokenDescribedBy = [
    "auth-setup-token-hint",
    setupTokenDescription,
  ]
    .filter((value): value is string => value !== null)
    .join(" ")

  return (
    <div className="iread-auth">
      <div className="iread-auth__card">
        <div className="iread-auth__brand">
          <img src="/pwa-64x64.png" alt="" width={24} height={24} />
          <span>iRead</span>
        </div>

        <div className="iread-auth__header">
          <h1 className="iread-auth__title">
            {isSetup ? "初始化 iRead" : "登录 iRead"}
          </h1>
          <p className="iread-auth__description">{description()}</p>
        </div>

        {notice === null ? null : (
          <p className="iread-auth__notice" role="status">
            {notice}
          </p>
        )}

        {oidcAvailable && oidcCallbackFailed && !oidcPending && error === null ? (
          <p className="iread-auth__error" role="alert">
            OIDC 登录未完成。{retryHint}
          </p>
        ) : null}

        {oidcConfigError && showPassword && <p className="iread-auth__notice" role="status">
          OIDC 配置有误，仍可使用本地密码登录。
        </p>}
        {!showPassword && error?.summary && (
          <p ref={summaryRef} className="iread-auth__error" role="alert" tabIndex={-1}>{error.message}</p>
        )}
        {blocked && (
          <Button type="button" className="iread-auth__submit" disabled={busy} onClick={() => {
            setOIDCPending(true)
            void onRetry().finally(() => setOIDCPending(false))
          }}>{busy ? "正在检查" : "重新检查登录状态"}</Button>
        )}

        {(oidcCallbackFailed || error?.summary) && !blocked && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => {
            setOIDCPending(true)
            void onRetry().finally(() => setOIDCPending(false))
          }}>重新检查登录状态</Button>
        )}
        {showPassword ? <form
          className="iread-auth__form"
          noValidate
          aria-busy={busy}
          onSubmit={(event) => {
            void handleSubmit(event)
          }}
        >
          <Field data-invalid={passwordError === null ? undefined : true}>
            <FieldLabel htmlFor="auth-password">密码</FieldLabel>
            <Input
              ref={passwordRef}
              autoFocus
              aria-describedby={
                passwordDescribedBy.length > 0
                  ? passwordDescribedBy
                  : undefined
              }
              aria-invalid={passwordError === null ? undefined : true}
              autoComplete={isSetup ? "new-password" : "current-password"}
              disabled={busy}
              id="auth-password"
              name="password"
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value)
                if (error?.field === "password") {
                  setError(null)
                }
              }}
            />
            {isSetup ? (
              <FieldDescription id="auth-password-hint">
                至少 10 个字符，最多 128 字节；不会自动裁剪空格。
              </FieldDescription>
            ) : null}
            <FieldError id="auth-password-error">{passwordError}</FieldError>
          </Field>

          {isSetup ? (
            <Field data-invalid={confirmError === null ? undefined : true}>
              <FieldLabel htmlFor="auth-confirm-password">
                确认密码
              </FieldLabel>
              <Input
                ref={confirmRef}
                aria-describedby={confirmDescribedBy}
                aria-invalid={confirmError === null ? undefined : true}
                autoComplete="new-password"
                disabled={busy}
                id="auth-confirm-password"
                name="confirm-password"
                type="password"
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value)
                  if (error?.field === "confirm") {
                    setError(null)
                  }
                }}
              />
              <FieldDescription id="auth-confirm-hint">
                再次输入同一密码；仅在本机比对。
              </FieldDescription>
              <FieldError id="auth-confirm-error">{confirmError}</FieldError>
            </Field>
          ) : null}

          {showSetupToken ? (
            <Field data-invalid={setupTokenError === null ? undefined : true}>
              <FieldLabel htmlFor="auth-setup-token">安装令牌</FieldLabel>
              <Input
                ref={setupTokenRef}
                aria-describedby={setupTokenDescribedBy}
                aria-invalid={setupTokenError === null ? undefined : true}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                data-1p-ignore="true"
                data-lpignore="true"
                disabled={busy}
                id="auth-setup-token"
                name="auth-setup-token"
                spellCheck={false}
                type="password"
                value={setupToken}
                onChange={(event) => {
                  setSetupToken(event.target.value)
                  if (error?.field === "setupToken") {
                    setError(null)
                  }
                }}
              />
              <FieldDescription id="auth-setup-token-hint">
                部署时通过 IREAD_SETUP_TOKEN 设置的安装令牌；只在本次提交时使用，不会保存在浏览器。
              </FieldDescription>
              <FieldError id="auth-setup-token-error">
                {setupTokenError}
              </FieldError>
            </Field>
          ) : null}

          {error !== null && error.summary === true ? (
            <p
              ref={summaryRef}
              className="iread-auth__error"
              role="alert"
              tabIndex={-1}
            >
              {error.message}
            </p>
          ) : null}

          <Button
            className="iread-auth__submit"
            type="submit"
            disabled={busy}
          >
            {passwordBusy
              ? isSetup
                ? "正在初始化"
                : "正在登录"
              : isSetup
                ? "设置密码并进入"
                : "登录"}
          </Button>
        </form> : null}

        {oidcAvailable && showPassword && <p className="iread-auth-divider">其他登录方式</p>}
        {oidcAvailable ? (
          <Button
            className="iread-auth__submit"
            type="button"
            variant={showPassword ? "outline" : "default"}
            autoFocus={!showPassword}
            disabled={busy}
            onClick={() => { void handleOIDC() }}
          >
            {oidcPending ? "正在打开身份提供方" : "使用 OIDC 登录"}
          </Button>
        ) : null}

        {isSetup && !blocked && <p className="iread-auth-security">
          {oidcAvailable ? "请确认身份提供方中的当前账号属于你。首次登录后，该账号将管理整个书库。" : "仅在可信设备上完成初始化。请勿向他人发送管理员密码或初始化令牌。"}
        </p>}
        {!blocked && <p className="iread-auth__meta">
          {!showPassword
            ? "登录后，可在「设置 → 账号与登录」中补设本地密码。"
            : isSetup
            ? "初始化完成后，请妥善保管密码；当前版本不提供找回流程。"
            : "会话保存在浏览器的安全 Cookie 中，页面关闭后仍可保持登录。"}
        </p>}
      </div>
    </div>
  )
}

export function AuthLoadingScreen({
  label = "正在验证登录状态",
}: {
  label?: string
}) {
  return (
    <div className="iread-auth">
      <div
        className="iread-auth__card iread-auth__card--skeleton"
        role="status"
        aria-busy="true"
        aria-label={label}
      >
        <Skeleton className="iread-auth__skeleton-title" />
        <Skeleton className="iread-auth__skeleton-line" />
        <Skeleton className="iread-auth__skeleton-line iread-auth__skeleton-line--short" />
        <Skeleton className="iread-auth__skeleton-button" />
      </div>
    </div>
  )
}

export function AuthErrorScreen({
  error,
  onRetry,
}: {
  error: ApiError | null
  onRetry: () => void
}) {
  const offline = typeof navigator !== "undefined" && !navigator.onLine
  const message = offline
    ? "当前处于离线状态，无法建立新会话。请联网后重试。"
    : error?.code === "network_error"
      ? "无法连接本机服务，请确认服务已启动后重试。"
      : error?.message ?? "无法验证登录状态。"

  return (
    <div className="iread-auth">
      <div className="iread-auth__card">
        <div className="iread-auth__brand">
          <img src="/pwa-64x64.png" alt="" width={24} height={24} />
          <span>iRead</span>
        </div>
        <div className="iread-auth__header">
          <h1 className="iread-auth__title">无法验证登录状态</h1>
        </div>
        <Alert variant="destructive">
          <Info aria-hidden="true" />
          <AlertDescription>{message}</AlertDescription>
        </Alert>
        <Button
          className="iread-auth__submit"
          type="button"
          onClick={onRetry}
        >
          重试
        </Button>
      </div>
    </div>
  )
}
