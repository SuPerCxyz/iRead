import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_LIBRARY_WINDOW_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_LIBRARY_WINDOW_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin, serviceWorkers: "block", viewport: { width: 1360, height: 850 } })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await uploadFixture(base, api, "txt", Buffer.from("Navigation anchor"))
  const source = (await api.get("/api/v1/books/" + id)).payload.data
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const count = 10000
  const books = Array.from({ length: count }, (_, index) => index === count - 1 ? source :
    { ...source, title: "Book " + index, bookId: String(index + 1).padStart(32, "0") })
  await page.route("**/api/v1/books?*", route => route.fulfill({
    status: 200, json: { data: books, meta: { total: count, nextCursor: null } },
  }))
  await page.goto("/library")
  const cards = page.locator("[data-book-card]")
  const last = page.locator(`[data-book-card="${id}"]`)
  for (const mode of ["网格视图", "列表视图"]) {
    await page.getByRole("button", { name: mode, exact: true }).click()
    await cards.first().waitFor()
    await page.getByRole("button", { name: "多选", exact: true }).click()
    await page.getByRole("button", { name: "选择已加载的前 1000 本" }).click()
    await page.getByText("已选 1000 本，已达单次上限").waitFor()
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2))
    await page.waitForFunction(() => [...document.querySelectorAll("[data-book-card]")].some(e =>
      Number(e.dataset.bookCard) > 4950 && Number(e.dataset.bookCard) < 5050))
    const size = await cards.count()
    assert.ok(size < 150, "DOM must be bounded")
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await last.waitFor()
    assert.ok(await last.getByRole("checkbox").isDisabled())
    const batch = page.locator(".iread-batch")
    assert.ok(await batch.evaluate(node => {
      const rect = node.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom < innerHeight && node.scrollWidth <= node.clientWidth + 1
    }))
    await batch.getByRole("button", { name: "取消选择" }).click()
    await last.locator(".iread-book-select").click()
    await batch.getByText("已选 1 本", { exact: true }).waitFor()
    await batch.getByRole("button", { name: "退出多选" }).click()
    await last.locator("a").first().click()
    await page.waitForURL("**/books/" + id)
    await page.goBack()
    await last.waitFor()
    await page.waitForFunction(id => {
      const node = document.querySelector(`[data-book-card="${id}"]`)
      return node && node.getBoundingClientRect().top < innerHeight && node.getBoundingClientRect().bottom > 0
    }, id)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForFunction(() => Number(document.querySelector("[data-book-card]")?.dataset.bookCard) === 1)
    console.log("PASS", mode, "万本模拟书库，远跳与返回，滚动中点卡片数", size)
  }
} finally {
  await browser.close()
}
