import { normalizePathname } from "@/lib/path"

const titles = {
  daily: "计划与回顾",
  review: "每日回顾",
  content: "剪藏与追更",
  audio: "有声书",
  works: "作品版本",
  assistant: "朗读与 AI",
}
export type ReadingTool = keyof typeof titles

function shared(params: URLSearchParams) {
  return params.has("url") || params.has("text") || params.has("title")
}

export function readingTool(pathname: string, search: string) {
  const path = normalizePathname(pathname)
  const params = new URLSearchParams(search)
  const tab = params.get("tab")
  function tool(id: ReadingTool) {
    return { id, title: titles[id], parent: path }
  }
  if (path === "/" && tab === "daily") return tool(tab)
  if (path === "/excerpts" && tab === "review") return tool(tab)
  if (path === "/library") {
    if (tab === "content" || tab === "audio" || tab === "works" || tab === "assistant") return tool(tab)
    if (!tab && shared(params)) return tool("content")
  }
  if (/^\/books\/[^/]+$/.test(path) && tab === "assistant") return tool(tab)
  return null
}

export function legacyDestination(search: string) {
  const params = new URLSearchParams(search)
  const tab = params.get("tab") || (shared(params) ? "content" : "daily")
  const book = params.get("book")
  let parent = "/library"
  if (tab === "assistant" && book && /^[a-zA-Z0-9_-]+$/.test(book)) {
    parent = "/books/" + book
  } else if (!readingTool(parent, "?tab=" + encodeURIComponent(tab))) {
    parent = "/"
  }
  params.set("tab", parent === "/" ? "daily" : tab)
  return parent + "?" + params.toString()
}
