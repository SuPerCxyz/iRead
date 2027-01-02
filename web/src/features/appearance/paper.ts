import { useEffect, useState, useSyncExternalStore } from "react"
export const modules = {
  continue: "最近阅读",
  updates: "今日更新",
  recent: "最近添加",
  stats: "阅读统计",
}
export type Module = keyof typeof modules
export interface Paper {
  name: string
  icon: string
  start: string
  end: string
  schedule: boolean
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
  tint: true,
  grain: false,
  template: "classic",
  order: ["continue", "updates", "recent", "stats"],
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
      !Array.isArray(p.hidden)
    )
      return defaults
    if ("spine" in p) delete p.spine
    // 旧版五项配置去掉 daily，不改变其余模块顺序和可见性。
    const known = (id: string): id is Module => Object.hasOwn(modules, id)
    const order = [...new Set(p.order.filter(known))]
    const hidden = [...new Set(p.hidden.filter(known))]
    return { ...defaults, ...p, order: order.length === defaults.order.length ? order : defaults.order, hidden }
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
