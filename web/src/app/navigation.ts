import { safeReturnTo } from "@/lib/path"
import { DOWNLOADED_BOOKS_PATH } from "@/features/offline/routes"

export interface NavigationSourceState {
  from: string
  scrollY: number
}

export function readSourceState(state: unknown): NavigationSourceState | null {
  if (typeof state !== "object" || state === null) {
    return null
  }

  const candidate = state as Record<string, unknown>
  if (
    typeof candidate.from !== "string" ||
    safeReturnTo(candidate.from, "") === "" ||
    typeof candidate.scrollY !== "number" ||
    !Number.isFinite(candidate.scrollY) ||
    candidate.scrollY < 0
  ) {
    return null
  }

  return {
    from: candidate.from,
    scrollY: candidate.scrollY,
  }
}

export function returnLabel(target: string): string {
  if (target === "/") {
    return "返回首页"
  }
  if (target === DOWNLOADED_BOOKS_PATH) return "返回已下载"
  if (target === "/library" || target.startsWith("/library?")) {
    return "返回书库"
  }
  if (target === "/settings" || target.startsWith("/settings?")) return "返回设置"
  if (target === "/excerpts" || target.startsWith("/excerpts?")) return "返回书摘"
  return "返回上一页"
}
