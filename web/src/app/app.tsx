import { useLayoutEffect } from "react"
import { BrowserRouter } from "react-router-dom"

import { UpdatePrompt } from "@/pwa/update-prompt"
import { useInstalledPwa } from "@/pwa/install-mode"
import { ReadingCloseSync } from "@/features/reading/reading-close-sync"
import { OfflineProgressReplay } from "@/features/offline/progress-replay"

import { RouteFocus } from "./route-focus"
import { ScrollRestoration } from "./scroll-restoration"
import { AppRoutes } from "./router"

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
      <RouteFocus />
      <ScrollRestoration />
      <AppRoutes />
      <UpdatePrompt />
    </BrowserRouter>
  )
}
