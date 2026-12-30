import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture, pdfFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"
import { swipe } from "./reader-touch-fixture.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const browser = await chromium.launch()
const settings = "/api/v1/settings/reader"
const pic = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))
const comic = zipReaderFixture(Array.from({ length: 14 }, (_, i) => [i + ".png", pic]))
const lines = Array.from({ length: 500 }, (_, i) => "第" + i + "行 海边的夏天，蓝色的小船").join("\n\n")
const scrollPosition = format => {
  if (format === "epub") {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    return doc.defaultView.frameElement.parentElement.parentElement.scrollTop
  }
  if (format === "cbz") return document.querySelector(".iread-comic-reader").scrollTop
  if (format === "pdf") return document.querySelector(".iread-pdf__viewport").scrollTop
  return window.scrollY
}
try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const options = { baseURL: base.origin, storageState: await setup.storageState(),
    viewport: { width: 382, height: 827 }, isMobile: true, hasTouch: true, serviceWorkers: "block" }
  const previous = (await api.get(settings)).payload.data
  const saved = await api.put(settings, { schemaVersion: 1, baseRevision: previous.revision,
    value: { reflow: { pagination: "scroll" }, pdf: { layoutMode: "continuous" }, comic: { mode: "continuous" } } })
  assert.equal(saved.status, 200, JSON.stringify(saved.payload))
  try {
    for (const [format, fixture] of [["epub", buildReaderEpub({ title: "手势阅读" })], ["pdf", pdfFixture(false, 16)], ["cbz", comic],
      ["txt", Buffer.from(lines)], ["md", Buffer.from("# 夏天\n\n" + lines)]]) {
      const id = await uploadFixture(base, api, format, fixture)
      const text = ["txt", "md"].includes(format)
      const page = await browser.newPage(options)
      page.setDefaultTimeout(6500)
      await page.goto(text ? "/books/" + id + "/preview" : "/read/" + id)
      await page.locator(text ? "[data-document-window]" : "[data-reader-engine-ready]").first().waitFor()
      if (!text) await page.locator("[data-browser-continuous]").waitFor()
      const before = await page.evaluate(scrollPosition, format)
      const stored = page.waitForResponse(r => {
        if (!r.ok() || r.request().method() !== "PUT" || !r.url().endsWith(text ? "/document-position" : "/progress")) return false
        const data = r.request().postDataJSON()
        return text ? data.position.line > 1 : data.progressPercent > 0
      }, { timeout: 13000 })
      await swipe(page)
      await page.locator('[data-toolbars="hidden"]').waitFor({ state: "attached" })
      const after = await page.evaluate(scrollPosition, format)
      assert.ok(after - before > 100, format)
      if (!text) assert.equal(await page.evaluate(() => window.scrollY), 0)
      await page.touchscreen.tap(191, 414)
      await page.locator('[data-toolbars="visible"]').waitFor()
      if (format === "cbz" || format === "pdf") await swipe(page)
      await stored
      const path = "/api/v1/books/" + id + (text ? "/document-preview" : "/progress")
      const result = (await api.get(path)).payload.data
      assert.ok(text ? result.position.line > 1 : result.progressPercent > 0, format)
      await page.reload()
      await page.locator(text ? "[data-document-window]" : "[data-reader-engine-ready]").first().waitFor()
      const deadline = Date.now() + 5000
      while (await page.evaluate(scrollPosition, format) < 100 && Date.now() < deadline) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
      }
      const restored = await page.evaluate(scrollPosition, format)
      assert.ok(restored >= 100, format + " 未恢复连续阅读位置")
      console.log(format, "首次触摸", before, "→", after, "重开", restored)
      if (format === "epub") {
        assert.ok(Math.abs(restored - after) < 110, "首轮触摸后应恢复到同一段正文")
        const second = page.waitForResponse(r => r.url().endsWith("/progress") && r.ok() &&
          r.request().method() === "PUT" && r.request().postDataJSON().locatorPayload.spineIndex === 1)
        await page.getByRole("button", { name: "下一章", exact: true }).tap()
        await page.locator("[data-reader-compact-position]").filter({ hasText: "第2章" }).waitFor()
        await second
        assert.equal((await api.get(path)).payload.data.locatorPayload.spineIndex, 1)
      }
      if (format === "pdf") {
        await page.getByRole("button", { name: "进入全屏", exact: true }).tap()
        await page.waitForFunction(() => !!document.fullscreenElement && !document.querySelector("[data-browser-continuous]"))
        await page.getByRole("button", { name: "退出全屏", exact: true }).tap()
        await page.waitForFunction(() => !document.fullscreenElement && !!document.querySelector("[data-browser-continuous]"))
      }
      await page.close()
    }
  } finally {
    const reset = await api.put(settings, { schemaVersion: 1, baseRevision: saved.payload.data.revision, value: previous.value ?? {} })
    assert.equal(reset.status, 200)
  }
  const book = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "横向分页" }))
  const paged = await browser.newPage(options)
  paged.setDefaultTimeout(6000)
  await paged.goto("/read/" + book)
  await paged.locator("[data-reader-engine-ready]").waitFor()
  assert.equal(await paged.locator("[data-browser-continuous]").count(), 0)
  const first = await paged.evaluate(() => document.querySelector("foliate-view").renderer.page)
  await swipe(paged, true)
  assert.equal(await paged.evaluate(() => document.querySelector("foliate-view").renderer.page), first)
  await paged.touchscreen.tap(325, 414)
  await paged.waitForFunction(from => document.querySelector("foliate-view").renderer.page > from, first)
  await paged.touchscreen.tap(55, 414)
  await paged.waitForFunction(from => document.querySelector("foliate-view").renderer.page === from, first)
  assert.equal(await paged.evaluate(() => window.scrollY), 0)
  console.log("横向分页左右轻触和长划防误触通过")
} finally { await browser.close() }
