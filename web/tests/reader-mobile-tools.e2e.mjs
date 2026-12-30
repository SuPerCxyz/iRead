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
const wait = (page, status, timeout = 5600) => page.locator('[data-toolbars="' + status + '"]').waitFor({ timeout, state: "attached" })
const visible = page => wait(page, "visible", 1500)
const hidden = page => wait(page, "hidden", 1500)
const tap = (page, ratio = .5) => {
  const { width, height } = page.viewportSize()
  return page.touchscreen.tap(Math.round(width * ratio), Math.round(height / 2))
}
async function stays(page) {
  await assert.rejects(wait(page, "hidden", 3300), { name: "TimeoutError" })
  await visible(page)
}
async function toggle(page) {
  await tap(page)
  await visible(page)
  await tap(page)
  await hidden(page)
  await tap(page)
  await visible(page)
}
try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const storageState = await setup.storageState()
  const pic = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))
  const comic = zipReaderFixture([1, 2, 3].map(n => [n + ".png", pic]))
  const lines = Array.from({ length: 500 }, (_, i) => "第" + i + "行 海边的夏天，蓝色的小船").join("\n\n")
  for (const [format, fixture] of [["epub", buildReaderEpub()], ["pdf", pdfFixture()], ["cbz", comic],
    ["txt", Buffer.from(lines)], ["md", Buffer.from("# 夏天\n\n" + lines)]]) {
    const id = await uploadFixture(base, api, format, fixture)
    const text = ["txt", "md"].includes(format)
    const page = await browser.newPage({ baseURL: base.origin, storageState, viewport: { width: 382, height: 827 },
      isMobile: true, hasTouch: true, serviceWorkers: "block" })
    page.setDefaultTimeout(6500)
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    if (format === "epub" || format === "md") {
      await page.addInitScript(installed => {
        Object.defineProperty(document, "fullscreenEnabled", { value: false })
        Object.defineProperty(navigator, "standalone", { value: installed })
        Object.defineProperty(navigator, "userAgent", { value: "iPhone Safari" })
      }, format === "md")
    } else if (format === "cbz") {
      await page.addInitScript(() => {
        Object.defineProperty(document, "fullscreenEnabled", { value: true })
        Element.prototype.requestFullscreen = () => Promise.reject(new DOMException("Denied"))
      })
    }
    await page.goto(text ? "/books/" + id + "/preview" : "/read/" + id)
    await page.locator(text ? "[data-document-window]" : "[data-reader-engine-ready]").first().waitFor()
    await visible(page)
    const body = page.locator(text ? ".iread-document-preview__source" : ".iread-reader-shell__stage")
    const before = await body.boundingBox()
    if (shots) await page.screenshot({ path: shots + "/tools-" + format + ".png" })
    const start = Date.now()
    await wait(page, "hidden")
    assert.ok(Date.now() - start > 2200)
    assert.deepEqual(await body.boundingBox(), before, "隐藏不重排")
    assert.equal(await page.locator("[data-reader-toolbar]:visible").count(), 0)
    await toggle(page)
    console.log("PASS", format, "空闲隐藏、点击往返、正文尺寸不变")
    if (format === "md") {
      assert.equal(await page.getByRole("button", { name: /进入全屏|全屏说明/ }).count(), 0)
    } else if (format === "epub" || format === "cbz") {
      await button(page, format === "cbz" ? "进入全屏" : "全屏说明").tap()
      const dialog = page.getByRole("dialog", { name: "全屏阅读" })
      await dialog.waitFor()
      const message = await dialog.textContent()
      if (format === "epub") assert.match(message, /Safari.*添加到主屏幕/)
      else assert.match(message, /未允许进入全屏/)
      await page.keyboard.press("Escape")
      await dialog.waitFor({ state: "hidden" })
    }
    if (format === "epub") {
      await button(page, "阅读设置").tap()
      await page.locator("[data-reader-panel=settings]").waitFor()
      await stays(page)
      await button(page, "关闭面板").tap()
      await wait(page, "hidden")
      await page.keyboard.press("Tab")
      await visible(page)
      assert.ok(await page.evaluate(() => !!document.activeElement.closest("[data-reader-toolbar]")))
      await stays(page)
    } else if (format === "pdf") {
      await button(page, "进入全屏").tap()
      await page.waitForFunction(() => !!document.fullscreenElement)
      await button(page, "退出全屏").tap()
      await page.waitForFunction(() => !document.fullscreenElement)
      const slider = page.getByRole("slider", { name: "阅读位置" })
      const box = await slider.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await stays(page)
      await page.mouse.up()
    }
    if (text) {
      const input = page.getByRole("spinbutton")
      await input.tap()
      await input.fill("23")
      await stays(page)
      await input.blur()
      await page.mouse.move(200, 500)
      await page.mouse.wheel(0, 240)
      await hidden(page)
      await tap(page, .84)
      await visible(page)
    } else {
      if (format === "epub") await body.focus()
      const cfi = format === "epub" ? await page.evaluate(() => document.querySelector("foliate-view").lastLocation?.cfi) : null
      await tap(page, .9)
      if (format === "epub") await page.waitForFunction(old => document.querySelector("foliate-view").lastLocation?.cfi !== old, cfi)
      await hidden(page)
    }
    assert.deepEqual(errors, [])
    await page.close()
    console.log("PASS", format, "交互保护、提前收起")
  }
} finally {
  await browser.close()
}
