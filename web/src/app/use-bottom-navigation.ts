import { useSyncExternalStore } from "react"
import { useInstalledPwa } from "@/pwa/install-mode"

// 仅决定应用导航。不要用窗口宽度推断设备，窄桌面窗口和横屏手机仍沿用各自导航。
const touchQuery = "(pointer: coarse) and (hover: none) and (not (any-pointer: fine))"

export function usesTouchNavigation(userAgent: string, touchPoints: number, mobile: boolean, coarse: boolean) {
  return mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && touchPoints > 1) || coarse
}

function subscribe(listener: () => void) {
  const media = window.matchMedia(touchQuery)
  media.addEventListener("change", listener)
  return () => media.removeEventListener("change", listener)
}

function touchNavigation() {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { mobile?: boolean } }
  return usesTouchNavigation(navigator.userAgent, navigator.maxTouchPoints, !!userAgentData?.mobile,
    window.matchMedia(touchQuery).matches)
}

export function useBottomNavigation() {
  const installed = useInstalledPwa()
  const touch = useSyncExternalStore(subscribe, touchNavigation, () => false)
  return installed || touch
}
