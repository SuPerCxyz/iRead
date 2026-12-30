import { Trie } from "opencc-js/core"
import { describe, expect, it } from "vitest"
import { displayRange, originalQuote, projectText } from "../src/features/novels/projection"
import { isSeparator } from "../src/features/novels/cleanup"

const titles = ["第一章 归航", "潮汐来信"]
const body = "在那遥远的港口里，每天清晨第一艘出发的帆船都载着同一位老船"
const speech = "“你听过 https://example.org 吗？”"
const raw = ["《潮汐来信》", "第一章　归航", "", "请记住本站网址：www.example.org", "　　" + body,
  "长。", "", "", "", "　" + speech, " * * * ", "月向西", "海向东", "新\u200b岸  Bay   Street", "上一章 目录 下一章", "（本章完）"].join("\n")

describe("网络小说原文和阅读显示", () => {
  it("仅净化站点噪声，保留诗句、场景分隔、段落及对话中的网址", () => {
    const view = projectText(raw, titles, true)
    expect(view.text).toBe([body + "长。", "", speech, "* * *", "月向西", "海向东", "新岸 Bay Street"].join("\n"))
    expect(view.raw).toBe(raw)
    expect(isSeparator("* * *")).toBe(true)
    expect(isSeparator("——后来呢？")).toBe(false)
    expect(projectText(raw, titles, false).text).toBe(raw)
  })
  it("不合并缩进新段、空行、句末标点或对白，也不删作者话语", () => {
    const lines = [body, "　　他在码头", body, "", "长", body + "。", "灯", body, speech,
      "作者有话说：请记住本站网址，并在下一章投票。", "“下一章”", "🧑‍💻"]
    expect(projectText(lines.join("\n"), titles, true).text).toBe(lines.map(s => s.trim()).join("\n"))
  })
  it("净化不产生空白章", () => {
    expect(projectText("第一章 归航", titles, true).text).toBe("第一章 归航")
  })
  it("换行合并和删除后跨段选区映射到完整原文", () => {
    const view = projectText(raw, titles, true)
    const quote = originalQuote(view, view.text.indexOf("船长"), view.text.indexOf("月向西") + 2)
    expect(quote).toBe("船\n长。\n\n\n\n　" + speech + "\n * * * \n月向")
    const from = raw.indexOf(quote)
    const display = displayRange(view, from, from + quote.length)
    expect(view.text.slice(display.start, display.end)).toBe("船长。\n\n" + speech + "\n* * *\n月向")
    expect(displayRange(view, 0, 2)).toEqual({ start: 0, end: 0 })
  })
  it("原文关闭净化也应用替换和词典，词组展开及收缩仍能双向定位", () => {
    const trie = new Trie()
    trie.loadDictGroup(["发 出发|风帆 帆"])
    for (const clean of [true, false]) {
      const input = "　　🛶船长举起船帆"
      const view = projectText(input, titles, clean, "船长=>老船长发\n船帆=>风帆", trie)
      expect(view.text).toBe((clean ? "" : "　　") + "🛶老船长出发举起帆")
      expect(originalQuote(view, view.text.indexOf("出"), view.text.length)).toBe("船长举起船帆")
      const { start, end } = displayRange(view, input.indexOf("船长"), input.indexOf("举"))
      expect(view.text.slice(start, end)).toBe("老船长出发")
      expect(originalQuote(view, start - 2, start)).toBe("🛶")
    }
  })
  it("连续替换有长度上限且全部使用字面值", () => {
    const view = projectText("海风与浪海风", [], true, "海风=>风\n与=>\n浪=>$$")
    expect(view.text).toBe("风$$风")
    expect(originalQuote(view, 1, 3)).toBe("浪")
    expect(() => projectText("风".repeat(20000), [], true, "风=>" + "浪".repeat(120))).toThrow("过长")
  })
})
