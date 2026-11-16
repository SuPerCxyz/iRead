import { describe, expect, it } from "vitest"

import {
  readerScrollKeyDirection,
  readerScrollKeyIsScreen,
} from "../src/features/reader/shell/reader-shell-model"

/**
 * 上下键映射是“滚轮/方向键直接滚动”的核心契约：
 * 分页模式由引擎折算成翻页，滚动模式按视口滚动，Shell 只负责方向与步长类别。
 */
function key(
  value: string,
  modifiers: Partial<Pick<KeyboardEvent, "shiftKey" | "ctrlKey" | "metaKey" | "altKey">> = {},
): KeyboardEvent {
  return {
    key: value,
    shiftKey: modifiers.shiftKey === true,
    ctrlKey: modifiers.ctrlKey === true,
    metaKey: modifiers.metaKey === true,
    altKey: modifiers.altKey === true,
  } as KeyboardEvent
}

describe("阅读器上下键映射", () => {
  it("ArrowDown/PageDown 向下，ArrowUp/PageUp 向上", () => {
    expect(readerScrollKeyDirection(key("ArrowDown"))).toBe(1)
    expect(readerScrollKeyDirection(key("PageDown"))).toBe(1)
    expect(readerScrollKeyDirection(key("ArrowUp"))).toBe(-1)
    expect(readerScrollKeyDirection(key("PageUp"))).toBe(-1)
  })

  it("Space 向下、Shift+Space 向上", () => {
    expect(readerScrollKeyDirection(key(" "))).toBe(1)
    expect(readerScrollKeyDirection(key(" ", { shiftKey: true }))).toBe(-1)
  })

  it("Shift+方向键是键盘扩选，不映射为滚动", () => {
    for (const value of ["ArrowDown", "ArrowUp", "PageDown", "PageUp"]) {
      expect(readerScrollKeyDirection(key(value, { shiftKey: true }))).toBe(0)
    }
  })

  it("左右键、字母键与修饰键组合不参与上下滚动", () => {
    for (const value of ["ArrowLeft", "ArrowRight", "a", "Enter", "Escape"]) {
      expect(readerScrollKeyDirection(key(value))).toBe(0)
    }
    expect(readerScrollKeyDirection(key("ArrowDown", { ctrlKey: true }))).toBe(0)
    expect(readerScrollKeyDirection(key("ArrowDown", { metaKey: true }))).toBe(0)
    expect(readerScrollKeyDirection(key("ArrowDown", { altKey: true }))).toBe(0)
  })

  it("PageDown/PageUp/Space 按整屏推进，方向键按较小步长", () => {
    expect(readerScrollKeyIsScreen(key("PageDown"))).toBe(true)
    expect(readerScrollKeyIsScreen(key("PageUp"))).toBe(true)
    expect(readerScrollKeyIsScreen(key(" "))).toBe(true)
    expect(readerScrollKeyIsScreen(key(" ", { shiftKey: true }))).toBe(true)
    expect(readerScrollKeyIsScreen(key("ArrowDown"))).toBe(false)
    expect(readerScrollKeyIsScreen(key("ArrowUp"))).toBe(false)
  })
})
