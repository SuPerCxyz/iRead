import { Component, Suspense, useLayoutEffect, type ReactNode } from "react"
import { BrowserRouter, useLocation } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { UpdatePrompt } from "@/pwa/update-prompt"
import { useInstalledPwa } from "@/pwa/install-mode"
import { ReadingCloseSync } from "@/features/reading/reading-close-sync"
import { OfflineProgressReplay } from "@/features/offline/progress-replay"

import { RouteFocus } from "./route-focus"
import { ScrollRestoration } from "./scroll-restoration"
import { AppRoutes } from "./router"

class PageBoundary extends Component<{ children: ReactNode; path: string }> {
  state = { failed: false, path: this.props.path }

  static getDerivedStateFromProps(props: { path: string }, state: { path: string }) {
    return props.path === state.path ? null : { failed: false, path: props.path }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="iread-page iread-recovery">
        <h1>页面暂不可用</h1>
        <p role="alert">无法打开页面。请检查网络或重新加载应用。</p>
        <Button onClick={() => window.location.reload()}>重新加载</Button>
        <Button asChild variant="outline"><a href="/library">返回书库</a></Button>
      </main>
    )
  }
}

function PageContent() {
  const location = useLocation()
  return (
    <PageBoundary path={location.pathname}>
      <Suspense fallback={<p className="iread-page iread-loading" role="status">正在打开页面…</p>}>
        <RouteFocus />
        <ScrollRestoration />
        <AppRoutes />
      </Suspense>
    </PageBoundary>
  )
}

export function App() {
  const installed = useInstalledPwa()
  useLayoutEffect(() => {
    const root = document.documentElement
    root.toggleAttribute("data-installed-pwa", installed)
    return () => root.removeAttribute("data-installed-pwa")
  }, [installed])

  return (
    <BrowserRouter>
      <ReadingCloseSync />
      <OfflineProgressReplay />
      <PageContent />
      <UpdatePrompt />
    </BrowserRouter>
  )
}
