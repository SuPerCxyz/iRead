import { useSyncExternalStore } from "react"

const STANDALONE_MODE = "(display-mode: standalone)"

export function isInstalledPwa(): boolean {
  if (typeof window === "undefined") return false
  const navigator = window.navigator as Navigator & { standalone?: boolean }
  return navigator.standalone === true || window.matchMedia?.(STANDALONE_MODE).matches === true
}

export function isInstalledIPhonePwa(): boolean {
  return isInstalledPwa() && /\biPhone\b/.test(window.navigator.userAgent)
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia?.(STANDALONE_MODE)
  if (media?.addEventListener) {
    media.addEventListener("change", onChange)
    return () => media.removeEventListener("change", onChange)
  }
  media?.addListener?.(onChange)
  return () => media?.removeListener?.(onChange)
}

export function useInstalledPwa(): boolean {
  return useSyncExternalStore(subscribe, isInstalledPwa, () => false)
}

export function useInstalledIPhonePwa(): boolean {
  return useSyncExternalStore(subscribe, isInstalledIPhonePwa, () => false)
}
