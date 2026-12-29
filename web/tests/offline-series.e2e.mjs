import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_OFFLINE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_OFFLINE_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const data = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))
  const ids = []
  const series = "Offline-Series"
  for (let n = 1; n <= 100; n++) {
    const id = await uploadFixture(base, api, "cbz", zipReaderFixture([[`${series}-${n}.png`, data]]))
    ids.push(id)
    const result = await api.requestJson("PATCH", "/api/v1/books/" + id + "/metadata/manual", { data: { series, seriesIndex: n } })
    assert.equal(result.status, 200)
  }
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const click = name => page.getByRole("button", { name, exact: true }).click()
  await page.goto("/library?manage=series&series=" + series)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await click("选择已加载的 100 本")
  await click("下载所选图书")
  const start = Date.now()
  await click("确认处理")
  await page.getByText("处理结束，请查看逐本结果。").waitFor({ timeout: 120000 })
  assert.equal(await page.locator("details li").filter({ hasText: /已下载$/ }).count(), 100)
  console.log("PASS 100 本真实单页 CBZ 顺序下载，耗时 ms", Date.now() - start)
  await context.setOffline(true)
  await page.goto("/library?downloaded=1")
  await page.getByRole("link", { name: "打开" }).nth(99).waitFor()
  for (const id of [ids[0], ids[49], ids[99]]) {
    await page.goto("/read/" + id + "?offline=1")
    await page.waitForFunction(() => document.querySelector(".iread-comic-reader__image")?.naturalWidth === 192)
  }
  console.log("PASS 断网 100 本离线列表，真实第 1/50/100 冷开图片")
  await context.setOffline(false)
  await page.goto("/read/" + ids[0])
  await page.waitForFunction(() => document.querySelector(".iread-comic-reader__image")?.naturalWidth === 192)
  await page.keyboard.press("ArrowRight")
  await click("阅读下一卷")
  await page.waitForURL("**/read/" + ids[1])
  await page.waitForFunction(() => document.querySelector(".iread-comic-reader__image")?.naturalWidth === 192)
  console.log("PASS 末页保存、打开系列下一卷")
} finally {
  await browser.close()
}
