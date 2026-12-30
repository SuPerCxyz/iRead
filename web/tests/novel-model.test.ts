import { describe, expect, it } from "vitest"
import { applyRules, findAnchor, matchingEntry, normalized, originalLink, progressMatches, type Entry } from "../src/features/novels/model"
import { layoutValues } from "../src/features/novels/layout"
import { isShellPath, safeReturnTo } from "../src/lib/path"

const entries = (...titles: string[]): Entry[] => titles.map((title, index) =>
  ({ id: String(index), title, index, url: "", locked: false, cached: false }))

describe("小说书架", () => {
  it("仅接受已定义的站内链接", () => {
    expect(isShellPath("/novels")).toBe(true)
    expect(isShellPath("/novels/a/read")).toBe(true)
    expect(safeReturnTo("/novels/a/read?source=s&chapter=c", "")).toBe("/novels/a/read?source=s&chapter=c")
    expect(isShellPath("/novels/a/unknown")).toBe(false)
  })
  it.each(["https://a:b@test.com/a", "javascript:alert()", "http://example.org/a", "https://example.org/?t=1", "https://example.org/a#token", "https://example.org:8080"])("拒绝含凭据、参数或不安全的链接 %s", u => {
    expect(originalLink(u)).toBeUndefined()
  })
  it("替换为字面文本，不执行正则、模板或无限扩张", () => {
    expect(applyRules("雨.*后，灯亮", ".*=>$&\n灯=>")).toBe("雨$&后，亮")
    expect(() => applyRules("a", "a=>aa\n".repeat(24))).toThrow("过长")
    expect(() => applyRules("水", "=>河")).toThrow("格式")
  })
  it("用相邻章节区分重名，不能靠序号猜测", () => {
    const source = entries("一", "重逢", "回去")
    const targets = entries("序", "重逢", "前情", "一", "重 逢", "回去")
    expect(matchingEntry(source, targets, "1")).toEqual(targets[4])
    expect(matchingEntry(source, entries("一", "重逢", "一", "重逢"), "1")).toBeNull()
    expect(matchingEntry(source, entries("另章", "重逢"), "1")).toBeNull()
    expect(normalized("第 ２ 章 · 春风")).toBe("第2章春风")
  })
  it("失效或重复正文锚点不静默定位", () => {
    expect(findAnchor("月光落在岸上", "落在")).toBe(2)
    expect(findAnchor("月光月光", "月光")).toBeNull()
    expect(findAnchor("月光", "满月")).toBeNull()
  })
  it("位置比较同时核对来源、章节、偏移", () => {
    const p = { chapterId: "a", sourceId: "x", offset: 0.13, anchor: "" }
    expect(progressMatches(p, { ...p, offset: 0.1300001 })).toBe(true)
    expect(progressMatches(p, { ...p, sourceId: "y" })).toBe(false)
    expect(progressMatches(p, { ...p, chapterId: "b" })).toBe(false)
  })
  it("小说内置分段仅用于未配置的字段", () => {
    for (const installed of [true, false]) {
      expect(layoutValues({}, undefined, installed)).toMatchObject({ paragraphSpacing: 0.4, textIndent: 2 })
      const zero = { paragraphSpacing: 0, textIndent: 0 }
      expect(layoutValues({}, { reflow: zero }, installed)).toMatchObject(zero)
      expect(layoutValues({ reflow: zero }, { reflow: { paragraphSpacing: 0.9, textIndent: 1 } }, installed)).toMatchObject(zero)
      expect(layoutValues({ reflow: { textIndent: 1 } }, { "reflow.paragraphSpacing": 0 }, installed)).toMatchObject({
        paragraphSpacing: 0, textIndent: 1,
      })
    }
  })
  it("保留全局和本书的显式值，独立手机才使用较窄边距", () => {
    expect(layoutValues({}, undefined, true).verticalMargin).toBe(2)
    expect(layoutValues({}, undefined, false).verticalMargin).toBe(4)
    expect(layoutValues({}, { reflow: { verticalMargin: 0 } }, true).verticalMargin).toBe(0)
    expect(layoutValues({ reflow: { verticalMargin: 4 } }, { "reflow.verticalMargin": 1 }, true).verticalMargin).toBe(4)
    expect(layoutValues({ reflow: { fontSize: 800 } }, undefined, true).fontSize).toBe(16)
  })
})
