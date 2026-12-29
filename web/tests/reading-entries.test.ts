import { describe, expect, it } from "vitest"

import { readingLibraryMarkdown, readingNotesMarkdown, type ReadingEntry } from "@/features/reader/reading-entries"

describe("逐书 Markdown", () => {
  it("保留章节、选文、笔记和真实定位，将旧位置和正文作为保存的数据标记", () => {
    const base = { id: 1, bookId: "book", bookTitle: "书", fileVersion: "version", saved: true, available: true }
    const entries: ReadingEntry[] = [{
      kind: "chapter",
      chapter: { ...base, source: "pdf-outline", titles: ["上篇", "第二节"], path: [0, 1],
        locator: { page: 4, left: 8, top: 256 } },
    }, {
      kind: "selection",
      selection: { ...base, available: false, highlighted: false, saved: false, sectionTitles: ["上篇", "第二节"],
        quote: "原始文字\n1. [链接](https://example.com)", note: "两行\n<script>正文</script>", rects: [],
        location: { locatorType: "epub-cfi", progressPercent: 20, locatorPayload: { locatorVersion: 1,
          spineIndex: 0, resourceId: "text", href: "chapter.xhtml", cfi: "epubcfi(/6/2)", chapterProgress: 0.2, textQuote: null } } },
    }]
    const result = readingNotesMarkdown("真实书名", entries)
    expect(result).toContain("# 真实书名")
    expect(result).toContain("## 上篇 / 第二节")
    expect(result).toContain("**已保存的位置** 第 4 页，PDF X 8，PDF Y 256")
    expect(result).toContain("> 原始文字\n> 1\\. \\[链接\\]")
    expect(result).toContain("**笔记**\n\n> 两行\n> &lt;script&gt;正文&lt;/script&gt;")
    expect(result).toContain("chapter.xhtml epubcfi(/6/2)（原件已更新，无法跳转）")
  })
})

it("全库 Markdown 按书籍 ID 分组并保留同名书和各自章节的顺序", () => {
  function chapter(bookId: string, id: number): ReadingEntry {
    return { kind: "chapter", chapter: {
      id, bookId, bookTitle: "同名", fileVersion: "v1", saved: true, available: true,
      source: "pdf-outline", titles: [`章节${id}`], path: [id], locator: { page: id },
    } }
  }
  const content = readingLibraryMarkdown([chapter("a", 3), chapter("b", 2), chapter("a", 1)])
  expect(content.match(/^# 同名$/gm)).toHaveLength(2)
  expect(content).toMatch(/章节3[\s\S]*章节1[\s\S]*---[\s\S]*章节2/)
})
