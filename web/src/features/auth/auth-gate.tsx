import { MiniPlayer } from "@/features/hub/audio"
import { useEffect, useLayoutEffect, useMemo, useRef } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"

import { safeReturnTo } from "@/lib/path"
import { isOfflineNetworkError, supportsOfflineBooks } from "@/features/offline/access"
import { OfflineGate } from "@/features/offline/offline-gate"
import { isDownloadedLibrary, requestsOfflineBook } from "@/features/offline/routes"

import { startOIDCLogin } from "./api"
import { useAuth } from "./context"
import {
  AuthErrorScreen,
  AuthLoadingScreen,
  AuthScreen,
} from "./auth-screen"

function buildFallback(
  pathname: string,
  search: string,
  hash: string,
): string {
  const params = new URLSearchParams(search)
  const oidcFailed = params.get("oidc") === "failed"
  if (!params.has("returnTo") && !oidcFailed) {
    return `${pathname}${search}${hash}`
  }
  params.delete("returnTo")
  if (oidcFailed) params.delete("oidc")
  const nextSearch = params.toString()
  return `${pathname}${nextSearch.length > 0 ? `?${nextSearch}` : ""}${hash}`
}

export function AuthGate() {
  const {
    phase,
    status,
    error,
    notice,
    busy,
    devNoAuth,
    refresh,
    setup,
    login,
  } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const redirectedRef = useRef<string | null>(null)
  const verifiedOfflineRoute = useRef<string | null>(null)

  const currentTarget = `${location.pathname}${location.search}${location.hash}`
  const fallback = useMemo(
    () => buildFallback(location.pathname, location.search, location.hash),
    [location.hash, location.pathname, location.search],
  )
  const returnTo = useMemo(
    () => new URLSearchParams(location.search).get("returnTo"),
    [location.search],
  )
  const oidcCallbackFailed = new URLSearchParams(location.search).get("oidc") === "failed"
  const target = useMemo(
    () => safeReturnTo(returnTo, fallback),
    [fallback, returnTo],
  )
  // 开发无密码模式即使后端仍返回 authenticated=false，也直接放行。
  const authenticated = phase === "authenticated" || devNoAuth

  useEffect(() => {
    if (phase !== "authenticated" || devNoAuth || !supportsOfflineBooks() ||
      verifiedOfflineRoute.current === location.key ||
      !(isDownloadedLibrary(location.pathname, location.search) || requestsOfflineBook(location.search))) return
    verifiedOfflineRoute.current = location.key
    void refresh()
  }, [devNoAuth, location, phase, refresh])

  useLayoutEffect(() => {
    if (!authenticated) {
      redirectedRef.current = null
      return
    }
    if (target === currentTarget) {
      return
    }
    if (redirectedRef.current === target) {
      return
    }
    redirectedRef.current = target
    navigate(target, { replace: true })
  }, [authenticated, currentTarget, navigate, target])

  if (phase === "loading" && !authenticated) {
    return <AuthLoadingScreen />
  }

  if (phase === "error" && !authenticated) {
    if (supportsOfflineBooks() && isOfflineNetworkError(error)) return <OfflineGate />
    return (
      <AuthErrorScreen
        error={error}
        onRetry={() => {
          void refresh()
        }}
      />
    )
  }

  if (authenticated) {
    if (target !== currentTarget) {
      return <AuthLoadingScreen label="正在打开页面" />
    }
    return <><Outlet /><MiniPlayer /></>
  }

  return (
    <AuthScreen
      key={[phase, status?.oidcEnabled, status?.oidcConfigError, status?.passwordConfigured].join(":")}
      mode={phase === "setup" ? "setup" : "login"}
      notice={notice}
      busy={busy}
      setupTokenRequired={status?.setupTokenRequired === true}
      passwordConfigured={status?.passwordConfigured ?? status?.initialized === true}
      oidcConfigError={status?.oidcConfigError === true}
      onRetry={() => refresh()}
      onSetup={setup}
      onLogin={login}
      oidcCallbackFailed={oidcCallbackFailed}
      onOIDC={status?.oidcEnabled === true ? async () => {
        window.location.assign(await startOIDCLogin(target))
      } : undefined}
    />
  )
}
