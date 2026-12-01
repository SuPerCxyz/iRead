import { describe, expect, it } from "vitest"

import { buildEpubSearchIndex, epubSearchWhitespace } from "../src/features/reader/epub/search-text"

describe("EPUB 正文搜索坐标", () => {
  it("分隔相邻段落，并在同段保留跨行内元素的词组与原始范围", () => {
    const index = buildEpubSearchIndex([
      { text: "Alpha", rawOffset: 0, startsBlock: true },
      { text: "Beta", rawOffset: 5, startsBlock: true },
      { text: " Deep \n  ", rawOffset: 9, startsBlock: false },
      { text: "sea", rawOffset: 18, startsBlock: false },
      { text: "bed", rawOffset: 21, startsBlock: false },
    ])

    expect(index.text.includes("AlphaBeta")).toBe(false)
    expect(index.text.includes("Alpha Beta")).toBe(false)
    const phrase = epubSearchWhitespace("  Deep  \t seabed  ")
    const start = index.text.indexOf(phrase)
    expect(start).toBe(11)
    expect(index.rawRange(start, start + phrase.length)).toEqual([10, 24])
    expect(epubSearchWhitespace(index.text)).toBe("Alpha Beta Deep seabed")
  })

  it("把行内换行和相邻文本的空白折叠一次，不改变词首和词尾坐标", () => {
    const index = buildEpubSearchIndex([
      { text: "甲 \n", rawOffset: 0, startsBlock: true },
      { text: " ", rawOffset: 3, startsBlock: false },
      { text: "　乙", rawOffset: 3, startsBlock: false },
      { text: "丙", rawOffset: 5, startsBlock: false },
    ])
    expect(index.text).toBe("甲 乙丙")
    expect(index.rawRange(0, index.text.length)).toEqual([0, 6])
    expect(index.rawRange(2, index.text.length)).toEqual([4, 6])
  })
})
