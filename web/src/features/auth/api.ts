import {
  ApiError,
  apiRequest,
  isRecord,
  parseAuthResult,
  parseAuthStatus,
  setCsrfToken,
  type AuthStatus as BaseAuthStatus,
} from "@/lib/api"

export interface SessionProfile {
  method: "oidc" | "password" | "development" | "unknown"
  username?: string
  avatarUrl?: string
}

function readProfile(data: unknown): SessionProfile | undefined {
  if (!isRecord(data) || data.authenticated !== true || !isRecord(data.profile)) return
  const { method, preferredUsername, name, avatarUrl } = data.profile
  if (method !== "oidc") {
    return { method: method === "password" || method === "development" ? method : "unknown" }
  }
  const username = [preferredUsername, name].find(value => typeof value === "string" && value.trim())
  return {
    method,
    username: typeof username === "string" ? username.trim() : undefined,
    avatarUrl: avatarUrl === "/api/v1/auth/avatar" ? avatarUrl : undefined,
  }
}

export interface AuthStatus extends BaseAuthStatus {
  profile?: SessionProfile
  /** 旧后端不返回该字段时按 false 处理。 */
  setupTokenRequired: boolean
  /**
   * 开发环境无密码模式。旧后端不返回该字段时按 false 处理；
   * 只有服务端明确返回 true 才跳过登录/初始化界面。
   */
  devNoAuth?: boolean
  oidcEnabled?: boolean
  oidcConfigError?: boolean
  passwordConfigured?: boolean
}

export const AUTH_STATUS_ENDPOINT = "/api/v1/auth/status"
export const AUTH_SETUP_ENDPOINT = "/api/v1/auth/setup"
export const AUTH_LOGIN_ENDPOINT = "/api/v1/auth/login"
export const AUTH_LOGOUT_ENDPOINT = "/api/v1/auth/logout"

function readSetupTokenRequired(data: unknown): boolean {
  return isRecord(data) && data.setupTokenRequired === true
}

function readDevNoAuth(data: unknown): boolean {
  return isRecord(data) && data.devNoAuth === true
}

function remember(status: BaseAuthStatus, data: unknown): AuthStatus {
  setCsrfToken(status.csrfToken, status.csrfExpiresAt)
  return {
    ...status,
    profile: readProfile(data),
    setupTokenRequired: readSetupTokenRequired(data),
    devNoAuth: readDevNoAuth(data),
    oidcEnabled: isRecord(data) && data.oidcEnabled === true,
    oidcConfigError: isRecord(data) && data.oidcConfigError === true,
    // 旧版必须先设置本地密码才能完成初始化。
    passwordConfigured: isRecord(data) && typeof data.passwordConfigured === "boolean"
      ? data.passwordConfigured : status.initialized,
  }
}

export function isSetupTokenInvalidError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.details.reason === "setup_token_invalid"
  )
}

export async function getAuthStatus(
  signal?: AbortSignal,
): Promise<AuthStatus> {
  const data = await apiRequest<unknown>(AUTH_STATUS_ENDPOINT, {
    method: "GET",
    auth: false,
    csrf: false,
    signal,
  })
  return remember(parseAuthStatus(data), data)
}

export async function setupAdmin(
  password: string,
  setupToken?: string,
): Promise<AuthStatus> {
  const body =
    setupToken === undefined ? { password } : { password, setupToken }
  const data = await apiRequest<unknown>(AUTH_SETUP_ENDPOINT, {
    method: "POST",
    body,
    auth: false,
  })
  return remember(parseAuthResult(data), data)
}

export async function loginAdmin(password: string): Promise<AuthStatus> {
  const data = await apiRequest<unknown>(AUTH_LOGIN_ENDPOINT, {
    method: "POST",
    body: { password },
    auth: false,
  })
  return remember(parseAuthResult(data), data)
}

export async function startOIDCLogin(returnTo: string): Promise<string> {
  const data = await apiRequest<unknown>("/api/v1/auth/oidc/start", {
    method: "POST",
    body: { returnTo },
    auth: false,
  })
  if (!isRecord(data) || typeof data.authorizationUrl !== "string") {
    throw new Error("OIDC 授权地址缺失")
  }
  const url = new URL(data.authorizationUrl)
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new Error("OIDC 授权地址无效")
  }
  return url.href
}

export async function setLocalPassword(password: string): Promise<void> {
  const data = await apiRequest<unknown>("/api/v1/auth/password", { method: "POST", body: { password } })
  if (!isRecord(data) || data.passwordConfigured !== true) throw new Error("未能确认密码状态。")
}

export async function logoutAdmin(): Promise<void> {
  await apiRequest<void>(AUTH_LOGOUT_ENDPOINT, {
    method: "POST",
  })
}
