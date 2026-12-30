import { useEffect, useState } from "react"

const key = "iread.mobile-reading-status.v1"
let temporary: boolean | undefined

function initialValue() {
  if (temporary !== undefined) return temporary
  try { return localStorage.getItem(key) === "on" } catch { return false }
}

export function useMiniStatus() {
  const [enabled, setEnabled] = useState(initialValue)
  const [sessionOnly, setSessionOnly] = useState(temporary !== undefined)
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return
      temporary = undefined
      setSessionOnly(false)
      setEnabled(event.newValue === "on")
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])
  function change(next: boolean) {
    setEnabled(next)
    try {
      localStorage.setItem(key, next ? "on" : "off")
      temporary = undefined
      setSessionOnly(false)
    } catch {
      temporary = next
      setSessionOnly(true)
    }
  }
  return { enabled, sessionOnly, change }
}
