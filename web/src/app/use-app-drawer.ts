import { useSyncExternalStore } from "react"

// 仅全局导航使用平板抽屉，保留定版组件与阅读器的手机断点。
const query = "(min-width: 1024px)"

function subscribe(listener: () => void) {
  const media = window.matchMedia(query)
  media.addEventListener("change", listener)
  return () => media.removeEventListener("change", listener)
}

export function useAppDrawer() {
  return useSyncExternalStore(subscribe, () => !window.matchMedia(query).matches, () => false)
}
