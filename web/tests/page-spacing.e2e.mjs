import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const browser = await chromium.launch()
const downloaded = "/library?downloaded=1"
const button = (page, name) => page.getByRole("button", { name, exact: true })

async function shot(page, name) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name)
  if (process.env.IREAD_PANEL_SHOTS) await page.screenshot({
    path: process.env.IREAD_PANEL_SHOTS + "/" + page.viewportSize().width + "-" + name + ".jpg",
    quality: 93, animations: "disabled",
  })
}

async function gaps(container, min, max = 24) {
  const values = await container.evaluate(el => {
    const boxes = Array.from(el.children).map(node => node.getBoundingClientRect()).filter(rect => rect.height > 2)
    return boxes.slice(1).map((rect, i) => Math.round(rect.top - boxes[i].bottom))
  })
  assert.ok(values.length && values.every(g => g >= min && g <= max), JSON.stringify(values))
}

async function uniqueTitle(page, title) {
  const visible = await page.getByText(title, { exact: true }).evaluateAll(nodes => nodes.filter(node => {
    const r = node.getBoundingClientRect()
    return r.width > 1 && r.height > 1 && getComputedStyle(node).visibility === "visible"
  }).length)
  assert.equal(visible, 1, title)
}

async function checkDownloads(page, id) {
  const content = page.locator(".iread-offline-library .iread-page__content")
  await page.goto(downloaded)
  await page.getByText(/^此浏览器还没有下载图书/).waitFor()
  await uniqueTitle(page, "已下载")
  await gaps(content, 12, 16)
  await shot(page, "download")
  await content.locator("summary").click()
  const limit = page.getByLabel("下载预算（MiB）")
  await limit.fill("18")
  await button(page, "保存下载预算").click()
  await page.getByText("已保存本机下载预算。").waitFor()
  await gaps(content, 12, 16)
  await shot(page, "budget")
  if (page.viewportSize().width === 390) {
    await page.setViewportSize({ width: 844, height: 390 })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForFunction(() => {
      const end = document.querySelector(".iread-offline-library .iread-page__content")?.lastElementChild
      const nav = document.querySelector(".iread-mobile-nav")
      return end && nav && end.getBoundingClientRect().bottom <= nav.getBoundingClientRect().top + 1
    })
    await shot(page, "budget-landscape")
    await page.setViewportSize({ width: 390, height: 844 })
  }
  await page.reload()
  await content.locator("summary").click()
  assert.equal(await limit.inputValue(), "18")
  await page.getByRole("link", { name: "返回书库", exact: true }).click()
  await page.waitForURL(base.origin + "/library")
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await page.goto("/books/" + id)
  await button(page, "下载到本机").first().click()
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await page.goto(downloaded)
  await page.locator("[data-offline-pack-bytes]").first().waitFor()
  await gaps(content, 12, 16)
  await shot(page, "nonempty")
  const ctx = page.context()
  const phone = page.viewportSize().width === 390
  const cdp = phone ? await ctx.newCDPSession(page) : null
  await cdp?.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 28, bottom: 24, left: 18, right: 18 } })
  await ctx.setOffline(true)
  await page.goto("/excerpts")
  const gate = page.locator(".iread-offline-gate")
  await gate.getByText("无法连接服务").waitFor()
  await gaps(gate.locator(".iread-page__content"), 8)
  if (phone) assert.ok((await gate.locator("h1").boundingBox()).y >= 28)
  await shot(page, "offline-gate")
  await gate.getByText("查看已下载", { exact: true }).click()
  await content.locator("[data-offline-pack-bytes]").first().waitFor()
  await uniqueTitle(page, "已下载")
  await button(page, "退出登录").waitFor()
  await gaps(content, 12, 16)
  if (phone) {
    const r = await content.boundingBox()
    assert.ok(r.y >= 28 && r.x >= 18 && r.x + r.width <= 372, JSON.stringify(r))
  }
  await shot(page, "offline-library")
  await cdp?.detach()
  await ctx.setOffline(false)
  if (await button(page, "重新连接").isVisible()) await button(page, "重新连接").click({ timeout: 1200 }).catch(() => {})
  await page.getByRole("link", { name: "返回书库", exact: true }).waitFor()
}

async function inspectPages(page, id) {
  for (const group of ["privacy", "backups", "metadata"]) {
    await page.goto(group === "metadata" ? "/settings/metadata-sources" : "/settings?group=" + group)
    const panel = page.locator(".iread-settings-layout")
    await panel.getByText({ privacy: "内容服务联网权限", backups: "备份与恢复", metadata: "内置来源" }[group], { exact: true }).filter({ visible: true }).last().waitFor()
    if (page.viewportSize().width < 768) await gaps(panel, 20, 20)
    await shot(page, group)
  }
  await page.goto("/library?manage=batch")
  const row = page.locator(".iread-organize li").filter({ has: page.getByRole("link", { name: "详情" }) }).first()
  await row.locator("img").waitFor()
  const bounds = await row.evaluate(item => ["input", "img", "strong", "a"].map(sel => {
    const r = item.querySelector(sel).getBoundingClientRect()
    return [r.x, r.right, r.top, r.bottom]
  }))
  assert.ok(bounds.every(([x, right, top, bottom], i) =>
    x >= 0 && right <= page.viewportSize().width && right > x && (i === 0 || x >= bounds[i - 1][1] - 1) && top <= bounds[1][3] && bottom >= bounds[1][2]), JSON.stringify(bounds))
  if (page.viewportSize().width < 768) assert.ok(await row.locator("strong").evaluate(el =>
    el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"))
  await shot(page, "batch")
  if (page.viewportSize().width === 390) {
    await page.setViewportSize({ width: 844, height: 390 })
    await shot(page, "batch-landscape")
    await page.setViewportSize({ width: 390, height: 844 })
  }
  await row.getByRole("checkbox").check()
  await page.getByText("已选 1 本", { exact: true }).waitFor()
  await row.getByRole("link", { name: "详情" }).click()
  await page.waitForURL(base.origin + "/books/" + id)
  await page.goto("/missing-page")
  await page.getByText("404", { exact: true }).waitFor()
  await uniqueTitle(page, "页面不存在")
  await gaps(page.locator(".iread-not-found"), 8, 32)
  await shot(page, "missing")
  await page.getByRole("link", { name: "返回首页" }).click()
  await page.waitForURL(base.origin + "/")
}

try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  assert.equal((await api.get("/api/v1/books?limit=1")).payload.data.length, 0)
  const id = await uploadFixture(base, api, "pdf", pdfFixture())
  const title = "远山来信 · 乘着夜航船去寻找群岛间的灯火 " + "SeaAndSky".repeat(5)
  assert.equal((await api.requestJson("PATCH", "/api/v1/books/" + id, { data: { title } })).status, 200)
  for (const width of [390, 320, 1440]) {
    const page = await browser.newPage({ baseURL: base.origin, locale: "zh-CN", storageState: await setup.storageState(),
      viewport: { width, height: width < 768 ? 844 : 920 }, hasTouch: width < 768, isMobile: width < 768 })
    if (width === 390) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    page.setDefaultTimeout(6000)
    await checkDownloads(page, id)
    await inspectPages(page, id)
    await page.close()
    console.log("PASS", width, "下载空/有、预算保存、断网、重连、设置、批量、404")
  }
} finally {
  await browser.close()
}
