import { describe, expect, it } from "vitest"

import { tokens } from "../src/features/reader/epub/epub-syntax"
import { codeLanguage } from "../src/features/reader/epub/semantics"
import { buildReaderCss, defaultSettings, mergeSettings } from "../src/features/reader/epub/settings"
import { epubSettingsPatch } from "../src/features/reader/shell/epub-settings"

const colors = { background: "#ffffff", textColor: "#1e293b", linkColor: "#225577", selectionColor: "#abcdef" }

describe("重排风格与字体分工", () => {
  it("旧偏好默认智能增强，原书模式不增加标题与代码装饰", () => {
    const original = defaultSettings({ styleMode: "original" })
    expect(defaultSettings().styleMode).toBe("smart")
    expect(buildReaderCss(defaultSettings())).toContain("text-wrap: balance")
    expect(buildReaderCss(original)).not.toContain("data-iread-code-copy")
    expect(buildReaderCss(original)).not.toContain("text-wrap: balance")
    const simple = buildReaderCss(defaultSettings({ styleMode: "simple" }))
    expect(simple).toContain("background: transparent")
    expect(simple).toContain("white-space: pre-wrap")
  })

  it("四个文件分别注册，拉丁区间不覆盖中文", () => {
    const css = buildReaderCss(defaultSettings({
      customFontUrl: "blob:body", latinFontUrl: "blob:latin", headingFontUrl: "blob:head", codeFontUrl: "blob:code",
    }))
    expect(css).toContain('font-family: "iReadCustomFont"; src: url("blob:body")')
    expect(css).toContain('font-family: "iReadLatin"; src: url("blob:latin"); unicode-range: U+0000-024F')
    expect(css).toContain('font-family: "iReadHeading"; src: url("blob:head")')
    expect(css).toContain('font-family: "iReadCode"; src: url("blob:code")')
    expect(css).toContain('font-family: "iReadLatin", "iReadCustomFont"')
  })

  it("单书覆盖优先，失效文件回退且不保留上一册的 URL", () => {
    const old = defaultSettings({ latinFontUrl: "blob:previous", headingFontUrl: "blob:previous" })
    const patch = epubSettingsPatch({
      reflow: { styleMode: "simple", latinFontFamily: "serif", headingFontFamily: "custom:" + "c".repeat(64) },
    }, { "reflow.styleMode": "smart", "reflow.codeFontFamily": "monospace" }, colors)
    const result = mergeSettings(old, patch)
    expect(result).toMatchObject({ styleMode: "smart", latinFontFamily: "serif", headingFontFamily: "inherit", codeFontFamily: "monospace" })
    expect(buildReaderCss(result)).not.toContain("blob:previous")
    expect(buildReaderCss(defaultSettings({ latinFontUrl: "https://invalid.test/a", headingFontUrl: "blob:x;bad" }))).not.toContain("url(")
  })
})

describe("受控代码着色", () => {
  it("不猜测语言，未知标记和原型名不接受", () => {
    expect(codeLanguage("language-JS")).toBe("JavaScript")
    expect(codeLanguage("lang-c++")).toBe("C++")
    expect(codeLanguage("no-language")).toBeUndefined()
    expect(tokens("const x = 2", "constructor")).toEqual([])
  })
  it("不执行 HTML，索引按 UTF-16 原样映射到文本", () => {
    const source = 'const html = "<script>岛🌿</script>" // return true\nreturn 7'
    expect(tokens(source, "JavaScript").map(part => [part.tone, source.slice(part.start, part.end)])).toEqual([
      ["keyword", "const"], ["string", '"<script>岛🌿</script>"'], ["comment", "// return true"],
      ["keyword", "return"], ["number", "7"],
    ])
  })
  it("超长代码不着色，密集词元和未闭合文本有界", () => {
    expect(tokens("return ".repeat(6000), "JavaScript")).toHaveLength(0)
    expect(tokens("1 ".repeat(10000), "Python")).toHaveLength(1600)
    expect(tokens("/*" + "a".repeat(25000), "C")).toEqual([{ tone: "comment", start: 0, end: 25002 }])
  })
})
