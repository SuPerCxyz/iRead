// 定向移动视口验证。仅用隔离端口和临时浏览器上下文，不改动部署目录、发布产物或 SW 脚本。
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium, firefox, webkit } from "playwright"
import { AuthedApi, E2E_PASSWORD, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_MOBILE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_MOBILE_E2E_URL && base.protocol === "http:" && base.hostname === "127.0.0.1" &&
  base.port && !["8080","8081"].includes(base.port), "Use a dedicated loopback instance")
const name = process.env.IREAD_BROWSER ?? "chromium"
const browser = await ({chromium,firefox,webkit})[name].launch()
const context = await browser.newContext({
  baseURL:base.origin, viewport:{width:390,height:844}, hasTouch:true, isMobile:name !== "firefox",
})
context.setDefaultTimeout(20_000)
const errors = []
context.on("page", page => page.on("pageerror", error => errors.push(error.message)))
let page = await context.newPage()
const click = text => page.getByRole("button",{name:text,exact:true}).first().click()
const ready = n => page.waitForFunction(number => {
  const canvas = document.querySelector('[data-pdf-page="' + number + '"][data-canvas-ready] canvas')
  return canvas && canvas.width > 100 && canvas.getBoundingClientRect().top < innerHeight && canvas.getBoundingClientRect().bottom > 0
}, n)
try {
  const prep = await browser.newContext({baseURL:base.origin})
  const api = new AuthedApi(prep.request,base.origin)
  await ensureAdmin(api,base.origin)

  // 相同版本使用两次不同 URL 注册。验证等待、手动升级与接管，不模拟历史数据库迁移。
  await page.route("**/initial-worker", route => route.fulfill({contentType:"text/html",body:"<!doctype html><title>Initial worker</title>"}))
  await page.goto("/initial-worker")
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js?initial=1", {scope:"/"})
    await navigator.serviceWorker.ready
  })
  await page.goto("/library")
  await page.getByLabel("密码",{exact:true}).fill(E2E_PASSWORD)
  await click("登录")
  await page.getByLabel("密码",{exact:true}).waitFor({state:"hidden"})
  await page.getByRole("button", { name: "上传图书", exact: true }).first().waitFor()
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.ready).waiting)
  const loaded = page.waitForEvent("load")
  await click("立即更新")
  await loaded
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js")
  console.log("PASS", name, browser.version(), "触控视口登录、SW 等待与手动接管")

  await click("上传图书")
  const uploaded = page.waitForResponse(r => r.url().includes("/uploads/") && r.url().endsWith("/content") && r.request().method() === "PUT")
  await page.locator('input[type="file"]').first().setInputFiles({
    name:"mobile.pdf", mimeType:"application/pdf", buffer:Buffer.concat([pdfFixture(), Buffer.from("\n%" + randomUUID())]),
  })
  const response = await uploaded
  assert.ok(response.ok())
  const id = (await response.json()).data.bookId
  await page.getByText(/已保存|已入库/).first().waitFor()
  const epubId = await uploadFixture(base,api,"epub",buildReaderEpub())
  await page.goto("/read/" + epubId)
  await page.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.body.textContent.includes("这是可重复测试"))
  await page.waitForLoadState("networkidle")
  await page.goto("/read/" + id)
  await ready(1)
  const saved = page.waitForResponse(r => r.url().endsWith("/progress") && r.request().method() === "PUT" && r.ok() &&
    r.request().postDataJSON()?.locatorPayload?.page === 2)
  await page.keyboard.press("ArrowRight")
  await ready(2)
  await saved
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const other = await context.newPage()
  await other.goto("/library")
  await other.bringToFront()
  await page.bringToFront()
  await ready(2)
  await other.close()
  console.log("PASS 上传 PDF、EPUB 阅读、PDF 翻页与位置回写、切换标签")

  await page.goto("/books/" + id)
  // Firefox 等浏览器中，已接管页面的 SW 会跳过 Playwright 网络拦截。
  // 仅在此页的 fetch 边界注入一次 503。重试仍访问真实内容接口。
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : input, location.href).pathname.endsWith("/content")) {
        window.fetch = original
        return new Response(null, {status:503})
      }
      return original(input, init)
    }
  })
  await click("下载到本机")
  await page.getByRole("button",{name:"重新下载",exact:true}).waitFor({timeout:60000})
  await click("重新下载")
  await page.getByText(/^已下载到本机 ·/).waitFor({timeout:60000})
  await page.close()
  await context.setOffline(true)
  page = await context.newPage()
  await page.goto("/read/" + id + "?offline=1")
  await ready(2)
  assert.deepEqual(errors, [])
  console.log("PASS 下载 503 后恢复、断网新标签重新打开、恢复第 2 页")
} catch (error) {
  console.error("Page errors", errors, "Current route",new URL(page.url()).pathname, await page.locator("[data-book-offline]").allTextContents())
  throw error
} finally { await browser.close() }
