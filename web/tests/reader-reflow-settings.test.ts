import { describe, it, expect } from "vitest"
import { epubSettingsPatch, type ReaderSurfaceColors } from "../src/features/reader/shell/epub-settings"
import { defaultSettings, buildReaderCss } from "../src/features/reader/epub/settings"
import { READER_REFLOW_TABS, READER_SETTING_GROUPS } from "../src/features/reader/shell/settings-model"
const light = { background: "#ffffff", textColor: "#000000", linkColor: "#111111", selectionColor: "#dddddd" }
const dark = { background: "#000000", textColor: "#ffffff", linkColor: "#eeeeee", selectionColor: "#333333" }
const colors: ReaderSurfaceColors = { ...light, presets: { midnight: dark } }
describe("EPUB 设置分组", () => {
  it("每个重排字段只出现在一个 tab 且没有遗漏", () => {
    const fields = READER_SETTING_GROUPS.find((group) => group.id === "reflow")!
      .fields
      .map((field) => field.key)
    const tabKeys = READER_REFLOW_TABS.flatMap((tab) => [
      ...tab.fieldKeys,
      ...(tab.subsections ?? []).flatMap((subsection) => subsection.fieldKeys),
    ])
    expect(new Set(tabKeys).size).toBe(tabKeys.length)
    expect(new Set(tabKeys)).toEqual(new Set(fields))
    expect(READER_REFLOW_TABS.map((tab) => tab.label)).toEqual([
      "字体",
      "排版",
      "翻页",
      "主题",
    ])
  })
})

describe("EPUB 已保存偏好到实际正文", () => {
  it("支持已存在的theme、weight及四色字段，pending优先于三级有效值", () => {
    const patch = epubSettingsPatch({ reflow: { theme: "midnight", fontWeight: 600, text: "inherit", background: "inherit" } }, { "reflow.fontWeight": 700, "reflow.link": "#dddddd", "reflow.selection": "#444444" }, colors)
    expect(patch).toMatchObject({ fontWeight: 700, ...dark, linkColor: "#dddddd", selectionColor: "#444444" })
    const css = buildReaderCss(defaultSettings(patch))
    expect(css).toContain("font-weight: 700 !important"); expect(css).toContain("background-color: #000000 !important"); expect(css).toContain("a { color: #dddddd !important"); expect(css).toContain("::selection { background-color: #444444 !important")
  })
  it("出版方字体开关、固定主题及单独颜色遵守各自作用域", () => {
    expect(epubSettingsPatch({ reflow: { fontFamily: "publisher", publisherFont: false, theme: "midnight", background: "white", text: "#333333" } }, {}, { ...colors, presets: { ...colors.presets, white: light } })).toMatchObject({ fontFamily: "system-sans", background: "#ffffff", textColor: "#333333" })
    expect(epubSettingsPatch({ reflow: { fontFamily: "serif", publisherFont: false } }, {}, colors).fontFamily).toBe("serif")
  })
  it("新增字段全部有控件且字重拒绝非有限/越界", () => {
    const fields = READER_SETTING_GROUPS.find(group => group.id === "reflow")!.fields.map(field => field.key)
    expect(fields).toEqual(expect.arrayContaining(["theme", "fontWeight", "publisherFont", "background", "text", "link", "selection"]))
    expect(defaultSettings({ fontWeight: 2000 }).fontWeight).toBe(900)
    expect(defaultSettings({ fontWeight: Number.NaN }).fontWeight).toBe(400)
  })
})

describe("EPUB 用户排版覆盖出版方块级样式", () => {
  it("正文块级元素强制用户字号、文字色和字体", () => {
    const css = buildReaderCss(defaultSettings({
      fontSize: 20,
      fontFamily: "serif",
      textColor: "#222222",
      paragraphSpacing: 0.5,
      textIndent: 1,
      align: "justify",
    }))
    expect(css).toMatch(/:root:root body p[^{]*\{[^}]*font-size: 20px !important/)
    expect(css).toMatch(/:root:root body p[^{]*\{[^}]*font-family: Georgia[^}]*!important/)
    expect(css).toMatch(/:root:root body p[^{]*\{[^}]*color: #222222 !important/)
    expect(css).toContain("margin-block: 0.5em !important")
    expect(css).toContain("text-indent: 1em !important")
    expect(css).toContain("text-align: justify !important")
  })

  it("出版方字体开启时保留出版方 font-family", () => {
    const css = buildReaderCss(defaultSettings({
      fontSize: 20,
      fontFamily: "publisher",
      publisherCSSMode: "publisher",
      textColor: "#222222",
    }))
    expect(css).toMatch(/:root:root body p[^{]*\{[^}]*font-size: 20px !important/)
    expect(css).not.toMatch(/:root:root body p[^{]*\{[^}]*font-family/)
    expect(css).not.toContain("body { font-family")
  })

  it("关闭出版方样式时回退系统字体并继续强制用户值", () => {
    const css = buildReaderCss(defaultSettings({
      fontSize: 20,
      fontFamily: "publisher",
      publisherCSSMode: "off",
    }))
    expect(css).toMatch(/:root:root body p[^{]*\{[^}]*font-family: system-ui[^}]*!important/)
  })
})

describe("EPUB 分页模式解除出版方分栏阻断", () => {
  it("分页模式覆盖正文包装的 overflow/contain/height/float/position", () => {
    const css = buildReaderCss(defaultSettings({ pagination: "pagination" }))
    // 基础规则：body 及其直接块级子级
    expect(css).toMatch(
      /:root:root body[^{]*\{[^}]*overflow: visible !important[^}]*contain: none !important[^}]*height: auto !important[^}]*float: none !important[^}]*position: static !important/,
    )
    // 关键回归点：出版方 `.section { overflow: hidden }` 必须被压过
    expect(css).toContain("overflow-x: visible !important")
    expect(css).toContain("overflow-y: visible !important")
    expect(css).toContain("max-height: none !important")
    expect(css).toContain("will-change: auto !important")
    // 深层包装用 :has(p) 精确命中，不误伤 pre/table/img
    expect(css).toContain(
      ":root:root body :is(div, section, article, main, aside, header, footer, nav):has(p)",
    )
    expect(css).toMatch(/:not\(pre\):not\(code\)/)
  })

  it("滚动模式不注入分栏阻断覆盖", () => {
    const css = buildReaderCss(defaultSettings({ pagination: "scroll" }))
    expect(css).not.toContain("contain: none !important")
    expect(css).not.toContain(":has(p)")
    expect(css).not.toContain("overflow-x: visible !important")
    // 上下留白由 paginator 按外层视口设置，不得在章节 body 内使用 vh 或重复 padding
    expect(css).not.toContain("padding-block")
  })

  it("分页规则不影响图片、表格与代码块的自身 overflow/高度", () => {
    const css = buildReaderCss(defaultSettings({ pagination: "pagination" }))
    const rootRule = css
      .split("\n")
      .find((line) => line.startsWith(":root:root body, :root:root body > :not"))
    expect(rootRule).toBeDefined()
    expect(rootRule).toContain(":not(table)")
    expect(rootRule).toContain(":not(pre)")
    expect(rootRule).toContain(":not(code)")
    expect(rootRule).toContain(":not(img)")
    // 深层规则只匹配含段落的块级容器，不是通配 div
    expect(rootRule).not.toContain("body div")
  })
})
