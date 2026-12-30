import { useCallback, useEffect, useState } from "react"
import { isInstalledPwa, useInstalledPwa } from "@/pwa/install-mode"

function guidance(reason: string) {
  if (isInstalledPwa()) return reason + "已在独立窗口阅读，系统状态栏由设备控制。"
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  return reason + "地址栏由浏览器控制。" + (ios
    ? "可用 Safari 打开，点“分享”→“添加到主屏幕”，再从主屏幕启动。"
    : "若浏览器菜单提供“安装应用”或“添加到主屏幕”，可安装后从主屏幕启动。")
}

export function useReaderFullscreen(mobile: boolean, notify: (message: string | null) => void) {
  const installed = useInstalledPwa()
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement))
  const supported = document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function"
  useEffect(() => {
    const changed = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener("fullscreenchange", changed)
    return () => document.removeEventListener("fullscreenchange", changed)
  }, [])
  const toggleFullscreen = useCallback(async () => {
    if (installed && !document.fullscreenElement) return
    if (!supported && !document.fullscreenElement) {
      if (mobile) notify(guidance("当前浏览器不支持网页全屏。"))
      return
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      if (document.fullscreenElement) notify("未能退出全屏，请使用系统返回或退出全屏操作。")
      else notify(mobile ? guidance("浏览器未允许进入全屏。") : "当前浏览器不允许进入全屏。")
    }
  }, [installed, mobile, notify, supported])
  return { fullscreen, installed, canFullscreen: fullscreen || (!installed && (supported || mobile)), toggleFullscreen, fullscreenHelp: !supported && !fullscreen }
}
