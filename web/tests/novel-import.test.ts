import { describe, expect, it } from "vitest"
import { parseImport, replacementCount, sameChapter } from "../src/features/novels/import-json"
import type { Catalog, Entry } from "../src/features/novels/model"

const source = "https://ixdzs8.com/read/555117/"
const chapter = { title: "离岸", url: source + "p1.html", text: "　　码头的灯还亮着。\n\n海面一片金黄。", locked: false }
const fixture = { schemaVersion: 1, title: "潮汐来信", url: chapter.url, chapters: [chapter], partial: true }

describe("辅助导入", () => {
  it("文件与粘贴共用白名单，保持原文缩进、换行、来源", () => {
    expect(parseImport("\ufeff" + JSON.stringify(fixture) + "  ")).toMatchObject(fixture)
    expect(sameChapter(JSON.stringify(fixture), chapter).chapters[0].text).toBe(chapter.text)
  })
  it("仅允许匹配当前章节的单章正文", () => {
    const other = source + "p2.html"
    expect(() => sameChapter(JSON.stringify(fixture), { url: other })).toThrow("链接不一致")
    expect(() => sameChapter(JSON.stringify({ ...fixture, url: other }), chapter)).toThrow("链接不一致")
    expect(() => sameChapter(JSON.stringify({ ...fixture, chapters: [chapter, chapter] }), chapter)).toThrow("单章")
    expect(() => sameChapter(JSON.stringify({ ...fixture, chapters: [{ ...chapter, text: "  " }] }), chapter)).toThrow("单章")
  })
  it("不向服务端转交额外字段和非原站链接", () => {
    for (const url of [chapter.url + "?foo=bar", chapter.url + "#bar", "https://other.example/test",
      "https://example@ixdzs8.com/read/555117/", "http://ixdzs8.com/read/555117/"]) {
      expect(() => parseImport(JSON.stringify({ ...fixture, url }))).toThrow()
      expect(() => parseImport(JSON.stringify({ ...fixture, chapters: [{ ...chapter, url }] }))).toThrow()
    }
    expect(() => parseImport(JSON.stringify({ ...fixture, headers: {} }))).toThrow("未识别字段")
    expect(() => parseImport(JSON.stringify({ ...fixture, chapters: [{ ...chapter, auth: true }] }))).toThrow("未识别字段")
  })
  it("在预览之前拒绝损坏数据和超出单章字节限制的内容", () => {
    expect(() => parseImport("无效 JSON")).toThrow("无法读取 JSON")
    expect(() => parseImport(JSON.stringify({ ...fixture, chapters: [] }))).toThrow()
    expect(() => parseImport(JSON.stringify({ ...fixture, chapters: [{ ...chapter, text: 123 }] }))).toThrow("纯文本")
    expect(() => parseImport(JSON.stringify({ ...fixture, chapters: [{ ...chapter, text: "风".repeat(350_000) }] }))).toThrow("1 MiB")
  })
  it("只统计命中现存缓存且明确提供正文的章节", () => {
    const chapters = [chapter, { ...chapter, url: source + "p2.html" }, { ...chapter, url: source + "p3.html" }]
    const book: Catalog = { ...fixture, chapters, summary: "", author: "", site: "ixdzs8", chapterUrl: chapter.url }
    const entries: Entry[] = chapters.map((ch, index) => ({ ...ch, index, cached: index !== 1, id: String(index) }))
    expect(replacementCount(book, entries, { chapters: [{ text: "补录" }, { text: "新章" }, {}] })).toBe(1)
    expect(replacementCount(book, [], { chapters })).toBe(0)
    expect(() => replacementCount(book, entries, { chapters: [chapter] })).toThrow("不一致")
  })
})
