import { describe, expect, it } from "vitest"
import { usesTouchNavigation } from "../src/app/use-bottom-navigation"

describe("应用主导航的设备识别", () => {
  it("不以窗口宽度或触摸点数量单独判断桌面浏览器", () => {
    expect(usesTouchNavigation("Windows NT 10.0", 10, false, false)).toBe(false)
    expect(usesTouchNavigation("Macintosh", 0, false, false)).toBe(false)
    expect(usesTouchNavigation("Linux x86_64", 0, false, false)).toBe(false)
  })
  it("识别手机、桌面 UA 的 iPad 和触控平板", () => {
    expect(usesTouchNavigation("Macintosh; Intel Mac OS X", 5, false, false)).toBe(true)
    expect(usesTouchNavigation("Android 15", 5, false, false)).toBe(true)
    expect(usesTouchNavigation("iPhone OS 19", 1, false, false)).toBe(true)
    expect(usesTouchNavigation("touch device", 5, false, true)).toBe(true)
    expect(usesTouchNavigation("", 0, true, false)).toBe(true)
  })
})
