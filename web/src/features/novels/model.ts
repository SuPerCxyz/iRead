export interface Site { id: string; name: string; enabled: boolean }
export interface Source {
  id: string; site: string; url: string; title: string; author: string; count: number
  partial: boolean; manual: boolean; checkedAt: string; lastError: string; latestTitle: string
}
export interface Position { sourceId: string; chapterId: string; offset: number; anchor: string }
export interface Progress extends Position { revision: number; updatedAt: string }
export interface Novel {
  id: string; title: string; author: string; summary: string; sourceId: string
  sources: Source[]; progress: Progress; updatedAt: string
}
export interface Entry { id: string; title: string; url: string; index: number; locked: boolean; cached: boolean }
export interface Chapter extends Entry { text: string; hash: string }
export interface Catalog {
  site: string; url: string; title: string; author: string; summary: string; partial: boolean
  chapters: Pick<Entry, "title" | "url" | "locked">[]; chapterUrl: string
}
export interface Preferences {
  revision: number
  value: { autoUpdate?: boolean; conversion?: "original" | "cn" | "t"; replacements?: string
    reflow?: Record<string, number | string> }
}
export interface Mark {
  id: string; sourceId: string; revision: number; chapterId: string; offset: number
  kind: "bookmark" | "note" | "highlight"; quote: string; note: string; color: "yellow" | "green" | "blue" | "pink"
}
export const names: Record<string, string> = {
  ixdzs8: "爱下电子书", "69shuba": "69书吧", piaotia: "飘天", qidian: "起点",
  fanqie: "番茄", qimao: "七猫", zongheng: "纵横",
}
export function active(novel: Novel) {
  return novel.sources.find(s => s.id === novel.sourceId)
}

export function linkOf(id: string, source?: string, chapter?: string) {
  return "/novels/" + id + "/read" + (chapter && source ? "?" + new URLSearchParams({ source, chapter }) : "")
}

const siteHosts = new Set([
  "ixdzs8.com", "www.69shuba.com", "www.piaotia.com", "www.qidian.com", "read.qidian.com",
  "fanqienovel.com", "www.qimao.com", "www.zongheng.com", "read.zongheng.com",
])

export function originalLink(url: string) {
  try {
    const u = new URL(url)
    if (u.protocol === "https:" && siteHosts.has(u.hostname) && !u.username && !u.password && !u.port && !u.search && !u.hash) return u.href
  } catch { /* 不生成非法链接 */ }
}

export function normalized(title: string) {
  return title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "")
}

// 只自动接受唯一且有上下文的章名。重复章名必须有唯一的相邻章节支持。
export function matchingEntry(from: Entry[], target: Entry[], id: string) {
  const at = from.findIndex(item => item.id === id)
  if (at < 0) return null
  const title = normalized(from[at].title)
  if (!title) return null
  const candidates = target.flatMap((entry, i) => {
    if (normalized(entry.title) !== title) return []
    let matches = 0
    for (const delta of [-1, 1]) {
      const adjacent = from[at + delta]
      if (adjacent && target[i + delta] && normalized(adjacent.title) === normalized(target[i + delta].title)) matches++
    }
    return [{ entry, matches }]
  }).sort((a, b) => b.matches - a.matches)
  const first = candidates[0]
  if (!first || (candidates[1] && candidates[1].matches === first.matches)) return null
  if (!first.matches && from.length > 1 && target.length > 1) return null
  return first.entry
}

export function findAnchor(text: string, anchor: string) {
  if (!anchor.trim()) return null
  const index = text.indexOf(anchor)
  return index < 0 || text.lastIndexOf(anchor) !== index ? null : index
}

export function applyRules(text: string, rules = "", onReplace?: (from: string, to: string, result: string) => void) {
  const lines = rules.split(/\r?\n/).filter(line => line.trim())
  if (lines.length > 32) throw Error("最多可添加 32 条替换规则。")
  for (const line of lines) {
    const i = line.indexOf("=>")
    const find = line.slice(0, i).trim()
    const replacement = line.slice(i + 2).trim()
    if (i < 1 || !find || find.length > 120 || replacement.length > 120) throw Error("格式为 原文=>替换文字，两端最多 120 个字符。")
    // 避免展开后才检查长度，防止错误的重复替换规则耗尽内存。
    if (replacement.length > find.length) {
      let length = text.length
      for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + find.length)) {
        length += replacement.length - find.length
        if (length > 2_000_000) throw Error("替换后正文过长，请调整规则。")
      }
    }
    if (find === replacement || !text.includes(find)) continue
    text = text.split(find).join(replacement)
    onReplace?.(find, replacement, text)
  }
  return text
}

export function progressMatches(a: Position, b: Position) {
  return a.chapterId === b.chapterId && a.sourceId === b.sourceId && Math.abs(a.offset - b.offset) < 0.00001
}
