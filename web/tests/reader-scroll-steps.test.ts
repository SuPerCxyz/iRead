import { describe, expect, it } from "vitest"

import {
  READER_ARROW_MAX_STEP,
  READER_ARROW_MIN_STEP,
  READER_SCREEN_RATIO,
  READER_WHEEL_MAX_STEP,
  READER_WHEEL_MIN_STEP,
  readerArrowScrollStep,
  readerScreenScrollStep,
  readerWheelScrollStep,
} from "../src/features/reader/shell/reader-scroll"
import { isToolbarButtonTarget } from "../src/features/reader/shell/reader-shell-model"

/**
 * 滚动模式的步长契约：滚轮是一小段、方向键是固定小步、翻屏键才是一屏。
 * 这些常量同时被 Shell（键盘）和 EPUB 引擎（滚轮）使用。
 */
describe("阅读器滚动步长", () => {
  it("方向键固定 48–64px，不随大视口放大成一屏", () => {
    expect(readerArrowScrollStep(900)).toBe(READER_ARROW_MAX_STEP)
    expect(readerArrowScrollStep(600)).toBe(READER_ARROW_MIN_STEP)
    expect(readerArrowScrollStep(320)).toBe(READER_ARROW_MIN_STEP)
    expect(readerArrowScrollStep(0)).toBe(READER_ARROW_MIN_STEP)
    for (const height of [0, 320, 600, 798, 900, 1400]) {
      const step = readerArrowScrollStep(height)
      expect(step).toBeGreaterThanOrEqual(40)
      expect(step).toBeLessThanOrEqual(72)
    }
  })

  it("翻屏键按视口 86%，保留原有整屏行为", () => {
    expect(readerScreenScrollStep(798)).toBe(
      Math.round(798 * READER_SCREEN_RATIO),
    )
    expect(readerScreenScrollStep(900)).toBe(774)
    expect(readerScreenScrollStep(80)).toBe(120)
  })

  it("滚轮保留原生长度但夹在 24–160px", () => {
    expect(readerWheelScrollStep(100, 0, 798)).toBe(100)
    expect(readerWheelScrollStep(1, 0, 798)).toBe(READER_WHEEL_MIN_STEP)
    expect(readerWheelScrollStep(5, 0, 798)).toBe(READER_WHEEL_MIN_STEP)
    expect(readerWheelScrollStep(500, 0, 798)).toBe(READER_WHEEL_MAX_STEP)
    expect(readerWheelScrollStep(-500, 0, 798)).toBe(-READER_WHEEL_MAX_STEP)
    expect(readerWheelScrollStep(0, 0, 798)).toBe(0)
  })

  it("deltaMode 行/页换算后同样夹在 24–160px", () => {
    // 3 行 × 16px ≈ 48px
    expect(readerWheelScrollStep(3, 1, 798)).toBe(48)
    // 一页滚轮仍然只是 160px，不再整屏
    expect(readerWheelScrollStep(1, 2, 798)).toBe(READER_WHEEL_MAX_STEP)
    expect(readerWheelScrollStep(-1, 2, 798)).toBe(-READER_WHEEL_MAX_STEP)
  })
})

/**
 * 关闭设置面板后焦点可能停在工具栏按钮上。方向键仍要滚动正文，
 * 但输入框/下拉框/滑块/可编辑区必须保留自己的按键语义。
 */
describe("工具栏按钮上的滚动键判定", () => {
  /** 用选择器分组模拟 closest：只匹配对应元素类型的选择器。 */
  function target(
    kind: "button" | "input" | "slider" | "plain",
    inFrame = false,
  ): Element {
    const groups: Record<string, string[]> = {
      input: ["input", "textarea", "select", "[contenteditable]"],
      slider: [
        "[role='slider']",
        "[role='switch']",
        "[role='tab']",
        "[role='combobox']",
      ],
      button: ["button", "a[href]", "[role='button']"],
      plain: [],
    }
    const own = groups[kind]
    const self = {
      nodeType: 1,
      ownerDocument: { defaultView: { frameElement: inFrame ? {} : null } },
      closest(selector: string) {
        const parts = selector.split(",").map((part) => part.trim())
        return parts.some((part) => own.includes(part)) ? self : null
      },
    }
    return self as unknown as Element
  }

  it("工具栏按钮/链接上的方向键仍可滚动", () => {
    expect(isToolbarButtonTarget(target("button"))).toBe(true)
  })

  it("输入框、下拉框、滑块与空目标不当作工具栏按钮", () => {
    expect(isToolbarButtonTarget(target("input"))).toBe(false)
    expect(isToolbarButtonTarget(target("slider"))).toBe(false)
    expect(isToolbarButtonTarget(target("plain"))).toBe(false)
    expect(isToolbarButtonTarget(null)).toBe(false)
  })

  it("正文 iframe 内的链接/按钮保留原生按键与链接行为", () => {
    expect(isToolbarButtonTarget(target("button", true))).toBe(false)
  })
})
