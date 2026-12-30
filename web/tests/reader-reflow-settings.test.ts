import { describe, it, expect } from "vitest"
import { epubSettingsPatch, type ReaderSurfaceColors } from "../src/features/reader/shell/epub-settings"
import { defaultSettings, buildReaderCss, computeLayout } from "../src/features/reader/epub/settings"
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
    expect(css).toContain("margin-block: 0.5em 0 !important")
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
    // 深层包装用 :has([data-iread-paragraph]) 精确命中，不误伤 pre/table/img
    expect(css).toContain(
      ":root:root body :is(div, section, article, main, aside, header, footer, nav):has([data-iread-paragraph])",
    )
    expect(css).toMatch(/:not\(pre\):not\(code\)/)
  })

  it("滚动模式不注入分栏阻断覆盖", () => {
    const css = buildReaderCss(defaultSettings({ pagination: "scroll" }))
    expect(css).not.toContain("contain: none !important")
    expect(css).not.toContain(":has([data-iread-paragraph])")
    expect(css).not.toContain("overflow-x: visible !important")
    // 上下留白由 paginator 按外层视口设置，不得在章节 body 内使用 vh 或重复 padding
    expect(css).not.toMatch(/\bbody\s*\{[^}]*padding-block/)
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

describe("EPUB 可用正文宽度", () => {
  it("分页和滚动单栏均无额外内外间隙，并保住窄屏正文下限", () => {
    for (const pagination of ["pagination", "scroll"] as const) {
      const layout = (width: number, horizontalMargin: number) =>
        computeLayout(defaultSettings({ pagination, horizontalMargin, maxWidth: "auto" }), width, 800)
      expect([0, 1, 2, 12].map(value => layout(350, value).maxInlineSize)).toEqual([350, 343, 336, 266])
      expect(layout(350, 1).gapPercent).toBe(0)
      expect(layout(280, 12).maxInlineSize).toBe(240)
      expect(layout(220, 12).maxInlineSize).toBe(220)
      expect(layout(1800, 0)).toMatchObject({ maxInlineSize: 1600, inlineWidthCapped: true })
    }
  })

  it("双栏保留独立中缝，列宽上限或屏幕不足时回落单栏", () => {
    for (const horizontalMargin of [0, 1, 6, 12]) {
      const layout = computeLayout(defaultSettings({ columns: "2", horizontalMargin, maxWidth: "auto" }), 1200, 800)
      expect(layout.columns).toBe(2)
      const size = 2 * layout.maxInlineSize
      const gap = size * layout.gapPercent / (100 - layout.gapPercent)
      expect(gap).toBeCloseTo(24)
      expect(size - gap).toBeCloseTo(1200 - 24 * horizontalMargin)
      expect(1200 + 2 * layout.outerPadding).toBeGreaterThanOrEqual(size + gap - 0.01)
    }
    const compact = defaultSettings({ columns: "2", maxWidth: "40", fontSize: 12 })
    expect(computeLayout(compact, 1200, 800)).toMatchObject({ maxInlineSize: 480, columns: 1, inlineWidthCapped: true })
    expect(computeLayout(defaultSettings({ columns: "2" }), 1000, 1300).columns).toBe(1)
  })
})
