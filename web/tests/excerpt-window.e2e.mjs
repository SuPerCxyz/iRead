import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"

const base = new URL(process.env.IREAD_EXCERPT_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_EXCERPT_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin, serviceWorkers: "block", viewport: { width: 390, height: 844 } })
  await ensureAdmin(new AuthedApi(context.request, base.origin), base.origin)
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const books = [1, 2].map(n => ({ id: String(n).repeat(32), title: "Fixture " + n }))
  const item = n => {
    const book = books[n % 2]
    return { kind: "chapter", createdAt: new Date(1750000000000 - 1000 * n).toISOString(),
      chapter: { id: n + 1, source: "pdf-outline", path: [n], bookId: book.id, bookTitle: book.title,
        fileVersion: "a".repeat(64), available: n !== 0, saved: true, note: "Note " + n, titles: ["Chapter " + n], locator: { page: n + 1 } } }
  }
  const all = Array.from({ length: 10000 }, (_, n) => item(n))
  let calls = 0
  await page.route("**/api/v1/tags", route => route.fulfill({ json: { data: { items: ["Sample"] } } }))
  await page.route("**/api/v1/reading-entries?*", async route => {
    const args = new URL(route.request().url()).searchParams
    const source = args.has("bookId") ? all.filter(item => item.chapter.bookId === args.get("bookId")) : all
    const start = Number((args.get("before") ?? "pos:0").split(":")[1])
    if (calls++ === 0) await new Promise(resolve => setTimeout(resolve, 500))
    await route.fulfill({ json: { data: { books: start ? [] : books, items: source.slice(start, start + 50),
      next: start + 50 < source.length ? "pos:" + (start + 50) : null } } })
  })
  const button = name => page.getByRole("button", { name, exact: true })
  await page.goto("/excerpts")
  await page.getByText("正在加载阅读记录…").waitFor()
  await page.getByText("Note 0", { exact: true }).waitFor()
  assert.equal(calls, 1)
  assert.equal(await page.locator(".iread-annotation-list > li").count(), 50)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button("逐条回顾").focus()
  await page.keyboard.press("Enter")
  await button("下一条").click()
  await page.getByText("Note 1", { exact: true }).waitFor()
  assert.equal(await page.locator(".iread-annotation-list > li").count(), 1)
  await button("结束回顾").click()
  for (const name of ["Fixture 1", "Fixture 2", "全部书籍"]) {
    await button("按书籍筛选书摘").click()
    await page.locator("[data-search-choice]").filter({ hasText: name }).click()
    await page.getByText("Note " + (name === "Fixture 2" ? 1 : 0), { exact: true }).waitFor()
  }
  console.log("PASS 390px 窄屏，模拟弱网加载、首屏 50 条、键盘回顾及选择器连续切换")
  const ready = page.waitForEvent("download", { timeout: 60000 })
  await button("导出").click()
  await page.getByRole("menuitem", { name: "导出 Markdown" }).click()
  const markdown = await readFile(await (await ready).path(), "utf8")
  assert.equal(markdown.match(/^## Chapter /gm).length, 10000)
  assert.ok(markdown.includes("Note 9999"))
  assert.equal(await page.locator(".iread-annotation-list > li").count(), 50)
  console.log("PASS 模拟万条书摘，200 页不透明游标批量导出，DOM 仍 50 条")
  await page.getByRole("link", { name: "重新查找原文" }).click()
  assert.equal(await page.getByRole("searchbox", { name: "搜索正文" }).inputValue(), "Chapter 0")
  console.log("PASS 失效章节重新查找关键词")
} finally {
  await browser.close()
}
