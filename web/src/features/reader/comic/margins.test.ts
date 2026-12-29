import { expect, it } from "vitest"

import { detectWhiteMargins, displayOffset, originalOffset } from "./margins"

it("只裁白边，保留文字边缘并避免裁空白页、深色页和大留白", () => {
  const pixels = new Uint8ClampedArray(100 * 100 * 4).fill(255)
  expect(detectWhiteMargins(pixels, 100, 100)).toBeNull()
  for (let y = 15; y < 85; y++) pixels.fill(0, (y * 100 + 10) * 4, (y * 100 + 90) * 4)
  expect(detectWhiteMargins(pixels, 100, 100)).toBeNull()
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
  expect(detectWhiteMargins(pixels, 100, 100)).toEqual({ left: .08, right: .08, top: .13, bottom: .13 })
  for (let i = 0; i < pixels.length; i += 4) pixels[i] = 0
  expect(detectWhiteMargins(pixels, 100, 100)).toBeNull()
})

it("以原图记录条漫纵向位置，边界留白钳制到显示范围内", () => {
  const margins = { left: 0, right: 0, top: 0.1, bottom: 0.2 }
  expect(displayOffset(0, margins)).toBe(0)
  expect(displayOffset(1, margins)).toBe(1)
  expect(originalOffset(0.5, margins)).toBeCloseTo(0.45)
  expect(displayOffset(originalOffset(0.735, margins), margins)).toBeCloseTo(0.735)
  expect(originalOffset(0.735)).toBe(0.735)
})
