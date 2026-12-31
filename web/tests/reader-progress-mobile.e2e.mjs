import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture, pdfFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_LAYOUT_URL && base.hostname === "127.0.0.1" &&
  !["8080", "8081"].includes(base.port), "Use a disposable empty loopback instance")
const browser = await chromium.launch()
const shots = process.env.IREAD_PANEL_SHOTS
const button = (scope, name) => scope.getByRole("button", { name, exact: true })
const shot = async (page, name) => {
  await page.waitForFunction(() => document.getAnimations().every(a => a.effect.getTiming().iterations === Infinity || a.playState !== "running"))
  if (shots) await page.screenshot({ path: shots + "/" + name + ".png" })
}
const shell = page => page.locator(".iread-reader-shell")
const slider = page => page.getByRole("slider", { name: "阅读位置", exact: true })
async function wake(page) {
  if (await shell(page).getAttribute("data-toolbars") === "hidden") {
    const { width, height } = page.viewportSize()
    await page.touchscreen.tap(width / 2, height / 2)
    await page.locator('[data-toolbars="visible"]').waitFor()
  }
}
async function ready(page, id) {
  await page.goto("/read/" + id)
  await page.locator("[data-reader-engine-ready]").waitFor()
  await wake(page)
  await slider(page).waitFor()
  assert.equal(await page.getByRole("button", { name: /全屏说明|进入全屏/ }).count(), 0)
  const bounds = await page.locator("[data-mobile-progress]").evaluate(node => {
    const box = node.getBoundingClientRect()
    return [Math.round(box.left), Math.round(innerWidth - box.right), Math.round(innerHeight - box.bottom), node.scrollWidth - node.clientWidth]
  })
  assert.deepEqual(bounds, [6, 6, 6, 0])
}
async function nav(page, format, count) {
  await wake(page)
  await page.getByRole("button", { name: /^打开目录，/ }).tap()
  const panel = page.locator("[data-reader-panel=toc]")
  await panel.getByRole("heading", { name: "阅读导航" }).waitFor()
  await shot(page, format + "-nav")
  const geometry = await panel.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const title = el.querySelector("h2").getBoundingClientRect()
    const tabs = el.querySelector('[role=tablist]').getBoundingClientRect()
    return { offset: Math.abs(title.left + title.width / 2 - rect.left - rect.width / 2),
      sides: [tabs.left - rect.left, rect.right - tabs.right],
      widths: [...el.querySelectorAll("[role=tab]")].map(n => n.getBoundingClientRect().width) }
  })
  assert.ok(geometry.offset <= 1)
  assert.deepEqual(geometry.sides, [16, 16])
  assert.equal(geometry.widths.length, count)
  assert.ok(Math.max(...geometry.widths) - Math.min(...geometry.widths) < 1)
  for (const tab of await panel.getByRole("tab").all()) {
    await tab.tap()
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
  await button(panel, "关闭面板").tap()
  await panel.waitFor({ state: "hidden" })
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("打开目录，"))
  console.log("PASS", format, "导航", geometry)
}
async function seek(page, target) {
  await wake(page)
  await button(page, "按百分比跳转").tap()
  const input = page.getByLabel("全书百分比")
  await input.fill("101")
  assert.ok(await button(page, "跳转").isDisabled())
  await input.fill(String(target))
  await button(page, "跳转").tap()
  await input.waitFor({ state: "hidden" })
}
try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const context = await browser.newContext({ baseURL: base.origin, storageState: await setup.storageState(),
    viewport: { width: 382, height: 827 }, isMobile: true, hasTouch: true, serviceWorkers: "block" })
  await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const errors = []
  page.on("pageerror", error => { errors.push(error.message); console.log("ERROR", error.message) })
  const id = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "潮汐来信",
    translationSample: "天还没有亮，码头尽头的灯已经熄了。" }))
  await ready(page, id)
  await shot(page, "epub-open")
  await nav(page, "epub-open", 3)
  assert.equal(await page.locator("[data-reader-mini]").count(), 0)
  const cfi = () => page.evaluate(() => document.querySelector("foliate-view").lastLocation?.cfi)
  const origin = await cfi()
  const rail = await page.locator(".iread-mobile-track__rail").boundingBox()
  const drag = await context.newCDPSession(page)
  const touch = (type, ratio = 0) => drag.send("Input.dispatchTouchEvent", { type,
    touchPoints: type === "touchEnd" || type === "touchCancel" ? [] :
      [{ x: rail.x + rail.width * ratio, y: rail.y + rail.height / 2, id: 3 }] })
  await touch("touchStart", .03)
  await touch("touchMove", .64)
  assert.ok(Number(await slider(page).getAttribute("aria-valuenow")) > 55)
  assert.equal(await cfi(), origin)
  await shot(page, "epub-drag")
  await touch("touchCancel")
  assert.equal(await cfi(), origin)
  assert.ok(Number(await slider(page).getAttribute("aria-valuenow")) < 5)
  await touch("touchStart", .04)
  await touch("touchMove", .64)
  await touch("touchEnd")
  await drag.detach()
  await button(page, "返回原处").waitFor()
  assert.notEqual(await cfi(), origin)
  await shot(page, "epub")
  await page.locator('[data-toolbars="hidden"]').waitFor()
  await nav(page, "epub", 3)
  await button(page, "返回原处").tap()
  await button(page, "返回原处").waitFor({ state: "hidden" })
  assert.ok(Number(await slider(page).getAttribute("aria-valuenow")) < 5)
  await button(page, "下一章").tap()
  await page.locator("[data-reader-compact-position]").filter({ hasText: "第2章" }).waitFor()
  await button(page, "上一章").tap()
  await page.locator("[data-reader-compact-position]").filter({ hasText: "第1章" }).waitFor()
  await seek(page, 53.5)
  assert.ok(Number(await slider(page).getAttribute("aria-valuenow")) >= 50)
  const more = button(page, "更多阅读工具")
  await more.waitFor()
  assert.equal(await more.locator("svg.lucide-ellipsis-vertical").count(), 1, "更多阅读工具应使用竖向三点")
  assert.equal(await more.locator("svg.lucide-ellipsis").count(), 0, "更多阅读工具不应使用横向省略号")
  await more.tap()
  await shot(page, "more")
  const mini = page.getByRole("switch", { name: "极简状态栏" })
  assert.equal(await mini.getAttribute("aria-checked"), "false")
  await mini.tap()
  await page.keyboard.press("Escape")
  await mini.waitFor({ state: "hidden" })
  await page.touchscreen.tap(191, 414)
  await page.locator("[data-reader-mini]").waitFor()
  await shot(page, "mini")
  console.log("PASS EPUB 预览、撤销、跳转与返回、前后章、输入、极简状态")
  const pdf = await uploadFixture(base, api, "pdf", pdfFixture(false, 11))
  await ready(page, pdf)
  await nav(page, "pdf", 4)
  await seek(page, 40)
  await page.locator('.iread-pdf[data-pdf-page="5"]').waitFor()
  await shot(page, "pdf")
  await page.locator("[data-reader-mini]").waitFor()
  const pic = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))
  const comic = await uploadFixture(base, api, "cbz", zipReaderFixture([1, 2, 3].map(n => [n + ".png", pic])))
  await page.setViewportSize({ width: 320, height: 580 })
  await ready(page, comic)
  await seek(page, 50)
  await page.locator('.iread-comic-reader[data-current-page="2"]').waitFor()
  await shot(page, "comic")
  await page.setViewportSize({ width: 827, height: 382 })
  await ready(page, id)
  await shot(page, "landscape")
  await nav(page, "landscape", 3)
  await button(page, "搜索 EPUB 内容").tap()
  const search = page.getByLabel("搜索 EPUB 正文")
  await search.fill("分页")
  await search.press("Enter")
  const lastResult = page.locator("[data-reader-epub-search] .iread-reader-pdf-search__result").last()
  await page.locator("[data-reader-epub-search] [role=status]").filter({ hasText: /^找到/ }).waitFor()
  await lastResult.waitFor()
  await lastResult.scrollIntoViewIfNeeded()
  assert.ok(await lastResult.evaluate(node => {
    const viewport = node.closest("[data-reader-epub-search]").getBoundingClientRect()
    const item = node.getBoundingClientRect()
    return item.bottom <= viewport.bottom + 1 && item.top >= viewport.top - 1
  }))
  await shot(page, "search-end")
  await button(page, "关闭面板").tap()
  await page.locator("[data-reader-panel=search]").waitFor({ state: "hidden" })

  const long = await uploadFixture(base, api, "epub", buildReaderEpub({
    title: "海边的松树", chapterSuffix: " 航海者的长信".repeat(10),
  }))
  await page.setViewportSize({ width: 320, height: 568 })
  await ready(page, long)
  const saved = page.waitForResponse(r => r.url().endsWith("/progress") && r.request().method() === "PUT" &&
    r.request().postDataJSON()?.locatorPayload?.spineIndex === 2 && r.ok(), { timeout: 15000 })
  await seek(page, 63)
  await saved
  const session = await api.post("/api/v1/reading/sessions", {
    bookId: long, profile: "mobile", durationSeconds: 140, pagesDelta: 3,
    startedAt: new Date(Date.now() - 180000).toISOString(), endedAt: new Date(Date.now() - 40000).toISOString(),
  })
  assert.equal(session.status, 201)
  await ready(page, long)
  await page.locator(".iread-mobile-progress__estimate").filter({ hasText: "余约" }).waitFor()
  await seek(page, 35)
  await shot(page, "estimate")
  assert.ok(await page.locator(".iread-mobile-progress__estimate").evaluate(n => n.scrollWidth <= n.clientWidth + 1))
  assert.equal(await button(page, "返回原处").count(), 1)
  assert.ok(await page.locator("[data-mobile-progress]").evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  await button(page, "按百分比跳转").tap()
  const dialog = page.locator("[data-reader-seek-dialog]")
  await page.getByLabel("全书百分比").fill("52")
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { value: 240, configurable: true })
    window.visualViewport.dispatchEvent(new Event("resize"))
  })
  await page.waitForFunction(() => document.querySelector("[data-reader-seek-dialog]").getBoundingClientRect().bottom <= 240)
  await shot(page, "keyboard")
  assert.ok(await button(dialog, "跳转").evaluate(n => n.getBoundingClientRect().bottom <= 240))
  await button(dialog, "取消").tap()
  await dialog.waitFor({ state: "hidden" })
  await page.evaluate(() => {
    delete window.visualViewport.height
    window.visualViewport.dispatchEvent(new Event("resize"))
  })
  console.log("PASS 搜索横屏列表、长章名与实际会话估时、模拟键盘可见高度 240px")
  assert.deepEqual(errors, [])
  console.log("PASS PDF、漫画百分比及横屏")
} finally {
  await browser.close()
}
