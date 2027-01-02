import { useEffect, useState, useSyncExternalStore } from "react"
export const modules = {
  continue: "最近阅读",
  updates: "追更",
  recent: "最近添加",
  daily: "计划与回顾",
  stats: "阅读统计",
}
export type Module = keyof typeof modules
export interface Paper {
  name: string
  icon: string
  start: string
  end: string
  schedule: boolean
  spine: boolean
  tint: boolean
  grain: boolean
  template: string
  order: Module[]
  hidden: Module[]
  count: number
}
export const defaults: Paper = {
  name: "iRead",
  icon: "",
  start: "20:00",
  end: "07:00",
  schedule: false,
  spine: true,
  tint: true,
  grain: false,
  template: "classic",
  order: ["continue", "updates", "recent", "daily", "stats"],
  hidden: [],
  count: 0,
}
const key = "iread.paper.v1"
function load(): Paper {
  try {
    const p: Paper = JSON.parse(localStorage.getItem(key) ?? "null")
    if (
      !p ||
      typeof p.name !== "string" ||
      typeof p.icon !== "string" ||
      (p.icon && !/^data:image\/(png|jpeg|webp);base64,/.test(p.icon)) ||
      !Array.isArray(p.order) ||
      p.order.length !== 5 ||
      new Set(p.order).size !== 5 ||
      !p.order.every((k) => Object.hasOwn(modules, k)) ||
      !Array.isArray(p.hidden)
    )
      return defaults
    return { ...defaults, ...p }
  } catch {
    return defaults
  }
}
let current = load()
function subscribe(update: () => void) {
  function sync(e: StorageEvent) {
    if (e.key === key) {
      current = load()
      update()
    }
  }
  window.addEventListener(key, update)
  window.addEventListener("storage", sync)
  return () => {
    window.removeEventListener(key, update)
    window.removeEventListener("storage", sync)
  }
}
export function usePaper() {
  return useSyncExternalStore(subscribe, () => current)
}
export function savePaper(p: Paper) {
  localStorage.setItem(key, JSON.stringify(p))
  current = p
  window.dispatchEvent(new Event(key))
}
export function useScheduledTone() {
  const p = usePaper()
  const [clock, now] = useState(() => new Date().toTimeString().slice(0, 5))
  useEffect(() => {
    const root = document.documentElement
    document.title = p.name
    root.dataset.paperSpine = String(p.spine)
    root.dataset.paperTint = String(p.tint)
    root.dataset.paperGrain = String(p.grain)
    root.dataset.paperTemplate = p.template
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (favicon) {
      favicon.dataset.original ??= favicon.href
      favicon.href = p.icon || favicon.dataset.original
    }
    if (!p.schedule) return
    const interval = setInterval(() => now(new Date().toTimeString().slice(0, 5)), 15000)
    return () => clearInterval(interval)
  }, [p])
  if (!p.schedule) return undefined
  return (p.start > p.end ? clock >= p.start || clock < p.end : clock >= p.start && clock < p.end)
    ? "dark"
    : "light"
}
