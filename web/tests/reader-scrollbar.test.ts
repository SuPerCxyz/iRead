import { describe, expect, it } from "vitest"

import { computeLayout, defaultSettings } from "../src/features/reader/epub/settings"
import { proportion, scrollPosition, scrollThumb } from "../src/features/reader/shell/scrollbar-model"

describe("连续阅读安全边距", () => {
  const settings = defaultSettings({ pagination: "scroll", horizontalMargin: 0, maxWidth: "auto" })
  it("只在手机连续模式应用两侧 6px 下限，保留已足够的留白和用户值", () => {
    expect(computeLayout(settings, 350, 700, true).maxInlineSize).toBe(338)
    expect(computeLayout({ ...settings, horizontalMargin: 1 }, 350, 700, true).maxInlineSize).toBe(338)
    expect(computeLayout({ ...settings, horizontalMargin: 2 }, 350, 700, true).maxInlineSize).toBe(336)
    expect(computeLayout(settings, 245, 400, true).maxInlineSize).toBe(233)
    expect(computeLayout(settings, 350, 700).maxInlineSize).toBe(350)
    expect(computeLayout({ ...settings, pagination: "pagination" }, 350, 700, true).maxInlineSize).toBe(350)
    expect(settings.horizontalMargin).toBe(0)
  })
})

describe("滚动条定位", () => {
  it("两端贴齐，过长或接近一屏时仍可拖动", () => {
    for (const ratio of [0.001, 0.5, 0.99]) {
      const start = scrollThumb(360, ratio, 0)
      const end = scrollThumb(360, ratio, 1)
      expect(start.length).toBeGreaterThanOrEqual(52)
      expect(start.top).toBe(0)
      expect(end.top + end.length).toBe(360)
      expect(end.travel).toBeGreaterThanOrEqual(72)
      expect(scrollThumb(360, ratio, 0.2).top).toBeCloseTo(end.travel * 0.2)
    }
  })
  it("键盘按可见区域翻动，抵御系统滚动回弹", () => {
    expect(proportion(-0.3)).toBe(0)
    expect(proportion(1.2)).toBe(1)
    expect(scrollPosition("PageDown", 0, 0.2)).toBe(0.25)
    expect(scrollPosition("PageUp", 0.25, 0.2)).toBe(0)
    expect(scrollPosition("ArrowDown", 1, 0.1)).toBe(1)
    expect(scrollPosition("ArrowUp", 0, 0.1)).toBe(0)
    expect(scrollPosition("End", 0, 0.1)).toBe(1)
    expect(scrollPosition("Home", 1, 0.1)).toBe(0)
    expect(scrollPosition("Tab", 0, 0.1)).toBe(null)
  })
})
