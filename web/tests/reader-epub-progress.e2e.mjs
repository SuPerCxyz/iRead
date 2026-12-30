import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_LAYOUT_URL && base.hostname === "127.0.0.1" &&
  !["8080", "8081"].includes(base.port), "Use a disposable empty loopback instance")
const browser = await chromium.launch()
const errors = []
const button = (page, name) => page.getByRole("button", { name, exact: true })
const position = page => page.evaluate(() => {
  const view = document.querySelector("foliate-view")
  return [view.renderer.getContents()[0].index, view.renderer.page, view.lastLocation.cfi]
})
async function ready(page, id, margin = 16, offline = false) {
  await page.goto("/read/" + id + (offline ? "?offline=1" : ""))
  await page.locator("[data-reader-engine-ready]").waitFor()
  await page.waitForFunction(margin => {
    const view = document.querySelector("foliate-view")
    return !!view?.lastLocation?.cfi && parseInt(view.renderer.getAttribute("margin")) === margin
  }, margin)
}
async function wake(page) {
  if (await page.locator('[data-toolbars="hidden"]').count()) await page.touchscreen.tap(191, 420)
  await page.locator('[data-toolbars="visible"]').waitFor()
}
async function seek(page, percent) {
  await wake(page)
  await button(page, "按百分比跳转").tap()
  await page.getByLabel("全书百分比").fill(String(percent))
  await button(page, "跳转").tap()
}
async function reached(page, index) {
  await page.getByLabel("全书百分比").waitFor({ state: "hidden" })
  await page.waitForFunction(i => document.querySelector("foliate-view")?.renderer.getContents()[0]?.index === i, index)
}
async function setting(page, label) {
  await wake(page)
  await button(page, "阅读设置").tap()
  const panel = page.locator("[data-reader-panel=settings]")
  if (label === "上下页边距") await panel.getByRole("tab", { name: "排版" }).tap()
  const slider = panel.locator(".iread-reader-settings__field").filter({ has: page.getByText(label, { exact: true }) }).getByRole("slider")
  await slider.waitFor()
  return slider
}
async function save(page, slider, change) {
  const saved = page.waitForResponse(r => r.url().includes("/reader-overrides?profile=mobile") && r.request().method() === "PUT" && r.ok())
  for (let i = 0; i < change; i++) await slider.press("ArrowRight")
  const body = (await saved).request().postDataJSON()
  await page.locator('[data-reader-autosave="saved"]').waitFor()
  await button(page, "关闭面板").tap()
  return body.overrides.reflow
}
async function rapidNavigation(page, id, path, phone) {
  // 连续操作时提示可能仅出现一帧，不能只检查最终状态。
  await page.evaluate(() => {
    window.interruptedNavigation = false
    new MutationObserver(records => {
      for (const record of records) {
        const nodes = record.type === "characterData" ? [record.target] : record.addedNodes
        if (Array.from(nodes).some(n => n.textContent?.includes("位置已被新的导航取代"))) window.interruptedNavigation = true
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const start = await position(page)
  for (const x of [358, 358, 358, 24, 24, 358, 358, 358, 358]) await page.touchscreen.tap(x, 389)
  await page.waitForFunction(p => document.querySelector("foliate-view").renderer.page > p, start[1])
  const turn = await position(page)
  for (let i = 0; i < 3; i++) await page.touchscreen.tap(24, 389)
  await page.waitForFunction(p => document.querySelector("foliate-view").renderer.page < p, turn[1])
  await wake(page)
  await button(page, "上一章").tap()
  await reached(page, 2)
  await wake(page)
  await button(page, "下一章").tap()
  await wake(page)
  await page.getByRole("button", { name: /^打开目录，/ }).tap()
  const latest = page.waitForResponse(r => r.url().endsWith(path + "/progress") && r.request().method() === "PUT" &&
    r.request().postDataJSON().locatorPayload.spineIndex === 1 && r.ok())
  await page.locator("[data-reader-panel=toc]").getByRole("button", { name: "第2章", exact: true }).tap()
  await reached(page, 1)
  await latest
  assert.equal(await page.evaluate(() => window.interruptedNavigation), false)
  const final = await position(page)
  const next = await phone(true)
  await ready(next, id, 32)
  await reached(next, 1)
  assert.ok(Math.abs((await position(next))[1] - final[1]) <= 1)
  await next.close()
  console.log("PASS 连翻、回翻、跨章与目录交错、进度及重开")
}

try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const storageState = await setup.storageState()
  const phone = async (installed, serviceWorkers = "block") => {
    const page = await browser.newPage({ baseURL: base.origin, storageState, isMobile: true, hasTouch: true,
      viewport: { width: 382, height: 827 }, serviceWorkers })
    page.setDefaultTimeout(10000)
    page.on("pageerror", error => errors.push(error.message))
    if (installed) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    return page
  }
  const id = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "江海行记" + Date.now(), translationSample: "笔记样例" }))
  const path = "/api/v1/books/" + id
  const page = await phone(true)
  await ready(page, id)
  const font = await setting(page, "字号")
  assert.equal((await save(page, font, 1)).verticalMargin, undefined)
  await ready(page, id)
  const ordinary = await phone(false)
  await ready(ordinary, id, 32)
  await ordinary.close()
  const margin = await setting(page, "上下页边距")
  assert.equal(await margin.getAttribute("aria-valuenow"), "2")
  assert.equal((await save(page, margin, 2)).verticalMargin, 4)
  await ready(page, id, 32)
  console.log("PASS 内置 2% 不上传、浏览器 4%、显式 4% 保存后重开")

  const before = await position(page)
  const requests = []
  const target = (await api.get(path + "/manifest")).payload.data.formatData.spine[3].resourceId
  const resource = "**/resources/" + target + "*"
  await page.route(resource, async route => {
    requests.push(route.request().url())
    await route.fulfill({ status: 503, json: { error: { code: "temporary", message: "测试未就绪" } } })
  })
  await wake(page)
  await button(page, "按百分比跳转").tap()
  const input = page.getByLabel("全书百分比")
  for (let i = 76; i < 99; i++) await input.fill(String(i))
  assert.equal(requests.length, 0)
  await button(page, "跳转").tap()
  await page.locator("#reader-percent-hint").filter({ hasText: "重试" }).waitFor()
  assert.ok(requests.length > 0)
  assert.deepEqual(await position(page), before)
  await page.unroute(resource)
  await input.fill("85")
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/progress") && r.request().method() === "PUT" &&
    r.request().postDataJSON().locatorPayload.spineIndex === 3 && r.ok())
  await button(page, "跳转").tap()
  await reached(page, 3)
  const located = await position(page)
  assert.ok(located[1] > 1)
  const data = (await (await saved).json()).data
  assert.ok(Math.abs(data.progressPercent - 85) < 2)
  const other = await phone(false)
  await ready(other, id, 32)
  await reached(other, 3)
  assert.ok(Math.abs((await position(other))[1] - located[1]) <= 1)
  await other.close()
  await rapidNavigation(page, id, path, phone)
  await page.close()
  console.log("PASS 预览不取章节、503 保持位置、原位重试和跨端恢复", data.progressPercent)

  const offline = await phone(true, "allow")
  const context = offline.context()
  await offline.goto("/books/" + id)
  await offline.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20000 })
  await button(offline, "下载到本机").tap()
  await offline.getByText(/^已下载到本机 ·/).waitFor()
  await context.setOffline(true)
  await ready(offline, id, 16, true)
  await seek(offline, 37)
  await reached(offline, 1)
  await wake(offline)
  await button(offline, "返回已下载").tap()
  await offline.waitForURL(url => !url.pathname.startsWith("/read/"))
  await ready(offline, id, 16, true)
  await reached(offline, 1)
  await context.setOffline(false)
  await offline.goto("/library?downloaded=1")
  await offline.getByRole("heading", { name: "阅读进度同步" }).waitFor()
  await offline.waitForFunction(async path => {
    const data = (await (await fetch(path + "/progress")).json()).data
    return data?.locatorPayload?.spineIndex === 1 && Math.abs(data.progressPercent - 37) < 2
  }, path, { polling: 350 })
  await ready(offline, id, 32)
  console.log("PASS 下载、断网定位、冷开恢复和联网同步，显式边距保持")

  const overridePath = path + "/reader-overrides?profile=mobile"
  const current = (await api.get(overridePath)).payload.data
  const changed = await api.put(overridePath, {
    schemaVersion: 1, fileVersion: current.fileVersion, baseRevision: current.revision,
    overrides: { reflow: { ...current.overrides.reflow, pagination: "scroll", verticalMargin: 0 } },
  })
  assert.equal(changed.status, 200)
  await ready(offline, id, 0)
  await offline.waitForFunction(() => document.querySelector("foliate-view").renderer.scrolled)
  const closeTo = percent => offline.waitForFunction(percent => {
    const host = document.querySelector("[data-epub-progress]")
    return host && Math.abs(Number(host.dataset.epubProgress) - percent) < (percent === 100 || percent === 0 ? .01 : .45)
  }, percent)
  await seek(offline, 56)
  await reached(offline, 2)
  await closeTo(56)
  await seek(offline, 100)
  await reached(offline, 3)
  await closeTo(100)
  await wake(offline)
  await button(offline, "返回原处").tap()
  await reached(offline, 2)
  await closeTo(56)
  await seek(offline, 0)
  await reached(offline, 0)
  await closeTo(0)
  console.log("PASS 连续滚动模式显式零留白、0 与 100 端点和章内原处")
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
