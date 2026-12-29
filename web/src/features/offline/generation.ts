export const accessKey = "iread.offline-access.v1"
export const revoked = new Set<string>()

export function supportsOfflineBooks(): boolean {
  return globalThis.isSecureContext === true && typeof indexedDB !== "undefined" &&
    typeof navigator !== "undefined" && "serviceWorker" in navigator
}

export function storedGeneration(): string | null {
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
