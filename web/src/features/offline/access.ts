import { ApiError } from "@/lib/api"

const accessKey = "iread.offline-access.v1"
const listeners = new Set<() => void>()
let generationChanges = 0
const revoked = new Set<string>()
let channel: BroadcastChannel | undefined

export function supportsOfflineBooks(): boolean {
  return globalThis.isSecureContext === true && typeof indexedDB !== "undefined" &&
    typeof navigator !== "undefined" && "serviceWorker" in navigator
}

export function isOfflineNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0 && error.code === "network_error"
}

function storedGeneration(): string | null {
  try {
    const value = window.localStorage.getItem(accessKey)
    return value && /^[0-9a-f-]{36}$/.test(value) ? value : null
  } catch {
    return null
  }
}

export function offlineGeneration(): string | null {
  if (!supportsOfflineBooks()) return null
  const generation = storedGeneration()
  return generation === null || revoked.has(generation) ? null : generation
}

function notify() {
  for (const listener of listeners) listener()
}

function attachChannel() {
  if (channel || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return
  try {
    channel = new BroadcastChannel(accessKey)
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (typeof data !== "string") return
      revoked.add(data)
      generationChanges++
      notify()
    }
  } catch {
    // 不支持频道时，同源 storage 事件仍同步持久授权的变化。
  }
}

export function subscribeOfflineAccess(listener: () => void) {
  attachChannel()
  const changed = (event: StorageEvent) => {
    if (event.key !== null && event.key !== accessKey) return
    generationChanges++
    listener()
  }
  listeners.add(listener)
  window.addEventListener("storage", changed)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", changed)
  }
}

export function captureOfflineAccess() {
  return { generation: storedGeneration(), changes: generationChanges }
}

export function allowOfflineAccess(previous: ReturnType<typeof captureOfflineAccess>) {
  if (!supportsOfflineBooks() || previous.changes !== generationChanges ||
      previous.generation !== storedGeneration() || offlineGeneration() !== null) return
  try {
    window.localStorage.setItem(accessKey, crypto.randomUUID())
    notify()
  } catch {
    // 持久授权不可用时，下载和断网访问继续关闭。
  }
}

export function revokeOfflineAccess(): string | null {
  const generation = storedGeneration()
  generationChanges++
  if (generation !== null) {
    revoked.add(generation)
    try {
      window.localStorage.setItem(accessKey, "revoked")
    } catch {
      try { window.localStorage.removeItem(accessKey) } catch { /* 当前存储不可用时仍收回本标签权限。 */ }
    }
    attachChannel()
    try { channel?.postMessage(generation) } catch { /* 持久授权的变化通过 storage 通知。 */ }
    void import("./pack-store").then(store => store.clearOfflineGeneration(generation)).catch(() => undefined)
  }
  notify()
  return generation
}

export const authorizedBookFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init)
  if (response.status === 401) revokeOfflineAccess()
  return response
}
