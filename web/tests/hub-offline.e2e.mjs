import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"

const baseURL = process.env.IREAD_HUB_TEST_URL
assert.match(baseURL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/)
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL })
  const api = new AuthedApi(context.request, baseURL)
  await ensureAdmin(api, baseURL)
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.goto("/")
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const source = await api.post("/api/v1/publications", {
    action: "save", source: {kind: "article", url: "https://example.com/read", title: "离线剪藏"},
    text: "这是测试用的剪藏文章。"
  })
  assert.equal(source.status, 200)
  const listing = await api.get("/api/v1/publications?id=" + source.payload.data)
  const part = listing.payload.data[0].firstId
  const cache = await api.post("/api/v1/publications", {action: "cache", parts: [part]})
  assert.equal(cache.status, 200)
  const book = cache.payload.data
  await page.goto("/books/" + book)
  await page.getByRole("button", {name: "下载到本机", exact: true}).click()
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await page.close()
  await context.setOffline(true)
  const offline = await context.newPage()
  offline.setDefaultTimeout(15000)
  await offline.goto("/read/" + book + "?offline=1")
  await offline.waitForFunction(() =>
    document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.body.textContent.includes("测试用的剪藏文章"))
  console.log("PASS authenticated clip → local EPUB → offline cold start")
} finally {
  await browser.close()
}
