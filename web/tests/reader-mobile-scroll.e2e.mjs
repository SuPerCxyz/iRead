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
const documentScroll = () => ({
  y: Math.round(window.scrollY),
  height: document.scrollingElement?.scrollHeight ?? 0,
  innerHeight: window.innerHeight,
})
const pagedPosition = format => {
  if (format === "epub") return document.querySelector("foliate-view").renderer.page
  if (format === "pdf") return Number(document.querySelector(".iread-pdf")?.dataset.pdfPage ?? 0)
  return Number(document.querySelector(".iread-comic-reader")?.dataset.currentPage ?? 0)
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
      if (!text) {
        await page.locator("[data-browser-continuous]").waitFor()
        await page.locator('[data-browser-document-scroll="continuous"]').waitFor()
      }
      const before = await page.evaluate(scrollPosition, format)
      const beforeDocument = await page.evaluate(documentScroll)
      assert.ok(beforeDocument.height > beforeDocument.innerHeight, format + " 文档应可滚动")
      const stored = page.waitForResponse(r => {
        if (!r.ok() || r.request().method() !== "PUT" || !r.url().endsWith(text ? "/document-position" : "/progress")) return false
        const data = r.request().postDataJSON()
        return text ? data.position.line > 1 : data.progressPercent > 0
      }, { timeout: 13000 })
      await swipe(page)
      await page.locator('[data-toolbars="hidden"]').waitFor({ state: "attached" })
      const after = await page.evaluate(scrollPosition, format)
      const afterDocument = await page.evaluate(documentScroll)
      assert.ok(after - before > 100, format)
      assert.ok(afterDocument.y - beforeDocument.y > 100, format + " 根滚动应推进")
      assert.ok(afterDocument.height > afterDocument.innerHeight, format + " 文档应保持可滚动")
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
      const restoredDocument = await page.evaluate(documentScroll)
      assert.ok(restoredDocument.y >= 100, format + " 未恢复文档根滚动")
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
        await page.waitForFunction(() => !!document.fullscreenElement &&
          !document.querySelector("[data-browser-continuous]") &&
          !document.querySelector("[data-browser-document-scroll]"))
        assert.equal(await page.evaluate(() => window.scrollY), 0)
        await page.getByRole("button", { name: "退出全屏", exact: true }).tap()
        await page.waitForFunction(() => !document.fullscreenElement &&
          !!document.querySelector("[data-browser-continuous]") &&
          document.querySelector("[data-browser-document-scroll]")?.getAttribute("data-browser-document-scroll") === "continuous")
      }
      await page.close()
    }
  } finally {
    const reset = await api.put(settings, { schemaVersion: 1, baseRevision: saved.payload.data.revision, value: previous.value ?? {} })
    assert.equal(reset.status, 200)
  }
  const pagedPrevious = (await api.get(settings)).payload.data
  const pagedSaved = await api.put(settings, {
    schemaVersion: 1,
    baseRevision: pagedPrevious.revision,
    value: { reflow: { pagination: "pagination" }, pdf: { layoutMode: "single" }, comic: { mode: "single" } },
  })
  assert.equal(pagedSaved.status, 200, JSON.stringify(pagedSaved.payload))
  try {
    for (const [format, fixture] of [
      ["epub", buildReaderEpub({ title: "纵向分页" })],
      ["pdf", pdfFixture(false, 18)],
      ["cbz", zipReaderFixture(Array.from({ length: 15 }, (_, i) => [i + ".png", pic]))],
    ]) {
      const book = await uploadFixture(base, api, format, fixture)
      const paged = await browser.newPage(options)
      paged.setDefaultTimeout(6500)
      await paged.goto("/read/" + book)
      await paged.locator("[data-reader-engine-ready]").waitFor()
      await paged.locator('[data-browser-document-scroll="page"]').waitFor()
      assert.equal(await paged.locator("[data-browser-continuous]").count(), 0)
      const first = await paged.evaluate(pagedPosition, format)
      const beforeSwipe = await paged.evaluate(documentScroll)
      assert.ok(beforeSwipe.height > beforeSwipe.innerHeight, format + " 分页文档应可滚动")
      await swipe(paged)
      await paged.waitForFunction(({ format, first }) => {
        const current = format === "epub"
          ? document.querySelector("foliate-view").renderer.page
          : format === "pdf"
            ? Number(document.querySelector(".iread-pdf")?.dataset.pdfPage ?? 0)
            : Number(document.querySelector(".iread-comic-reader")?.dataset.currentPage ?? 0)
        return current > first
      }, { format, first })
      await paged.waitForFunction(format => {
        const current = format === "epub"
          ? document.querySelector("foliate-view").renderer.page
          : format === "pdf"
            ? Number(document.querySelector(".iread-pdf")?.dataset.pdfPage ?? 0)
            : Number(document.querySelector(".iread-comic-reader")?.dataset.currentPage ?? 0)
        return Math.abs(window.scrollY - (current - 1) * window.innerHeight) <= 2
      }, format)
      const afterPage = await paged.evaluate(pagedPosition, format)
      const afterSwipe = await paged.evaluate(documentScroll)
      assert.ok(afterSwipe.y > beforeSwipe.y + 100, format + " 纵向翻页应触发根滚动")
      const beforeHorizontal = await paged.evaluate(documentScroll)
      await swipe(paged, true)
      await paged.waitForTimeout(350)
      assert.equal(await paged.evaluate(pagedPosition, format), afterPage, format + " 横向滑动不得翻页")
      assert.ok(Math.abs((await paged.evaluate(documentScroll)).y - beforeHorizontal.y) <= 2,
        format + " 横向滑动不得改变页槽")
      if (format === "epub") {
        await paged.touchscreen.tap(325, 414)
        await paged.waitForFunction(from => document.querySelector("foliate-view").renderer.page > from, afterPage)
        await paged.waitForFunction(() => {
          const renderer = document.querySelector("foliate-view").renderer
          return Math.abs(window.scrollY - (renderer.page - 1) * window.innerHeight) <= 2
        })
        await paged.touchscreen.tap(55, 414)
        await paged.waitForFunction(from => document.querySelector("foliate-view").renderer.page === from, afterPage)
        await paged.waitForFunction(from => {
          const renderer = document.querySelector("foliate-view").renderer
          return renderer.page === from &&
            Math.abs(window.scrollY - (renderer.page - 1) * window.innerHeight) <= 2
        }, afterPage)
      }
      console.log(format, "分页纵滑", first, "→", afterPage, "根滚动", beforeSwipe.y, "→", afterSwipe.y)
      await paged.close()
    }
  } finally {
    const reset = await api.put(settings, {
      schemaVersion: 1,
      baseRevision: pagedSaved.payload.data.revision,
      value: pagedPrevious.value ?? {},
    })
    assert.equal(reset.status, 200)
  }
} finally { await browser.close() }
