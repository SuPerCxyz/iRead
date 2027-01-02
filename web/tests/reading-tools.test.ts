import { describe, expect, it } from "vitest"
import { legacyDestination, readingTool } from "../src/features/hub/routes"
import { APP_NAV_ITEMS } from "../src/app/nav-items"

describe("阅读工具归属", () => {
  it.each([
    ["", "/library", "daily", "书库"],
    ["?tab=daily", "/library", "daily", "书库"],
    ["?tab=content&id=42", "/library", "content", "书库"],
    ["?tab=works", "/library", "works", "书库"],
    ["?tab=audio", "/library", "audio", "书库"],
    ["?tab=assistant", "/library", "assistant", "书库"],
    ["?tab=assistant&book=b-1", "/books/b-1", "assistant", "书库"],
    ["?text=https%3A%2F%2Fexample.org&title=测试", "/library", "content", "书库"],
  ])("旧链接 %s 保留参数且只有一个导航项高亮", (search, path, id, title) => {
    const url = new URL(legacyDestination(search), "https://example.org")
    expect(url.pathname).toBe(path)
    new URLSearchParams(search).forEach((value, name) => expect(url.searchParams.get(name)).toBe(value))
    expect(readingTool(url.pathname, url.search)?.id).toBe(id)
    expect(APP_NAV_ITEMS.filter(item => item.isActive(path)).map(item => item.title)).toEqual([title])
  })

  it("新分享、回顾和常规筛选互不干扰", () => {
    expect(readingTool("/library", "?url=https%3A%2F%2Fexample.org")?.id).toBe("content")
    expect(readingTool("/excerpts", "?tab=review")?.id).toBe("review")
    for (const search of ["?sort=title", "?scope=text", "?manage=trash", "?downloaded=1"]) {
      expect(readingTool("/library", search)).toBeNull()
    }
  })
})
