import { expect, it, vi } from "vitest"

import { checkDownloadBudget, downloadBudget, MIB, setDownloadBudget } from "./budget"

it("默认不限，预算等于现有与新增资源总和时允许，超出一个字节即拒绝", () => {
  expect(() => checkDownloadBudget(0, 100 * MIB, 200 * MIB)).not.toThrow()
  expect(() => checkDownloadBudget(4 * MIB, MIB, 3 * MIB)).not.toThrow()
  expect(() => checkDownloadBudget(4 * MIB, MIB, 3 * MIB + 1)).toThrow("已超过本机下载预算")
})

it("按整 MiB 保存预算，非法输入不改写，零移除限制", () => {
  let value: string | null = null
  vi.stubGlobal("localStorage", {
    getItem: () => value, setItem: (_: string, text: string) => { value = text }, removeItem: () => { value = null },
  })
  try {
    expect(downloadBudget()).toBe(0)
    setDownloadBudget(640)
    for (const n of [-1, 0.75, 1e18, NaN, Infinity]) expect(() => setDownloadBudget(n)).toThrow()
    expect(downloadBudget()).toBe(640 * MIB)
    setDownloadBudget(0)
    expect(downloadBudget()).toBe(0)
  } finally { vi.unstubAllGlobals() }
})
