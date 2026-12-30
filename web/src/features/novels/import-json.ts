import { isRecord } from "@/lib/api"
import { originalLink, type Catalog, type Entry } from "./model"

export const maxImportBytes = 16 * 2 ** 20
const bytes = (value: string) => new Blob([value]).size
const value = (input: unknown) => typeof input === "string" ? input : ""

function onlyKeys(input: Record<string, unknown>, keys: string[]) {
  if (Object.keys(input).some(key => !keys.includes(key))) {
    throw Error("JSON 含未识别字段，请使用辅助扩展重新复制。不要粘贴 Cookie、令牌或账号信息。")
  }
}

export function parseImport(raw: string) {
  if (bytes(raw) > maxImportBytes) throw Error("导入内容超出 16 MiB，请分批补录。")
  let input: unknown
  try { input = JSON.parse(raw.trim()) } catch { throw Error("无法读取 JSON，请复制完整的扩展导出内容。") }
  if (!isRecord(input) || input.schemaVersion !== 1 || !Array.isArray(input.chapters) ||
    !input.chapters.length || input.chapters.length > 20_000 || !value(input.title).trim()) {
    throw Error("请使用辅助扩展生成的小说 JSON，需要书名和 1–20000 章目录。")
  }
  onlyKeys(input, ["schemaVersion", "url", "title", "author", "summary", "partial", "chapters"])
  const url = originalLink(value(input.url))
  if (!url) throw Error("小说链接无效。仅接受支持站点的 HTTPS 地址，请移除参数与登录信息。")
  const chapters = input.chapters.map(item => {
    if (!isRecord(item)) throw Error("章节格式无效。")
    onlyKeys(item, ["title", "url", "text", "locked"])
    const link = originalLink(value(item.url))
    if (!link || !value(item.title).trim()) throw Error("章节标题或原站链接无效，请核对导入内容。")
    const text = value(item.text)
    if (item.text !== undefined && typeof item.text !== "string") throw Error("章节正文必须是纯文本。")
    if (text && bytes(text) > 2 ** 20) throw Error("单章正文不得超过 1 MiB。")
    return { title: value(item.title), url: link, text, locked: item.locked === true }
  })
  return { schemaVersion: 1, url, title: value(input.title), author: value(input.author),
    summary: value(input.summary), partial: input.partial === true, chapters }
}

export function sameChapter(raw: string, entry: Pick<Entry, "url">) {
  const manual = parseImport(raw)
  const [chapter] = manual.chapters
  if (manual.chapters.length !== 1 || !chapter.text.trim()) throw Error("请复制单章可见正文。目录请从「添加书源」导入。")
  if (chapter.url !== originalLink(entry.url) || manual.url !== chapter.url) {
    throw Error("导入内容与本章链接不一致，请重新复制对应章节。")
  }
  return manual
}

// 预览接口返回规范化后的地址，不返回原文。按原有章节顺序匹配含正文的项。
export function replacementCount(book: Catalog, entries: Entry[], manual: { chapters: { text?: string }[] }) {
  if (book.chapters.length !== manual.chapters.length) throw Error("目录和导入内容不一致，请重新预览。")
  const cached = new Set(entries.filter(e => e.cached).map(e => e.url))
  return book.chapters.filter((c, i) => cached.has(c.url) && manual.chapters[i].text?.trim()).length
}
