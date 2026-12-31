import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { richEpub } from "./reader-rich-epub-fixture.mjs"

const base = new URL(process.env.IREAD_EXCERPT_E2E_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const series = "海岸巡访"
const browser = await chromium.launch()
const routes = ["/", "/library", "/excerpts", "/settings"]
const bottom = ".iread-mobile-nav"
const sidebar = '[data-slot="sidebar-container"]'
const trigger = '[data-slot="sidebar-trigger"], .iread-sidebar-trigger'
const menu = page => page.getByRole("dialog", { name: "主要导航" })
const screen = (width, height) => ({ width, height })
const shots = process.env.IREAD_PANEL_SHOTS

async function heading(page, title, isBottom = true, selector = '[data-slot="breadcrumb-page"]') {
  const current = page.locator(selector).filter({ hasText: title })
  await current.waitFor()
  const data = await current.evaluate(async el => {
    await document.fonts.ready
    const bar = el.closest(".iread-topbar")
    const style = getComputedStyle(el)
    const range = document.createRange()
    range.selectNodeContents(el)
    const text = range.getBoundingClientRect()
    const end = bar?.querySelector(".iread-topbar__end").getBoundingClientRect()
    const clipped = style.overflow === "hidden" && style.textOverflow === "ellipsis"
    const elementRight = el.getBoundingClientRect().right
    return {
      width: innerWidth, title: el.textContent, size: parseFloat(style.fontSize), weight: Number(style.fontWeight),
      left: text.left, height: bar?.clientHeight, hasBack: Boolean(bar?.querySelector(".iread-topbar__back")),
      fits: elementRight <= (end?.left ?? innerWidth) + 1 &&
        (clipped || (text.right <= (end?.left ?? innerWidth) + 1 && el.scrollWidth <= el.clientWidth + 1)) &&
        document.documentElement.scrollWidth <= innerWidth + 1,
    }
  })
  const reason = JSON.stringify(data)
  assert.equal(data.title, title)
  assert.ok(data.fits, reason)
  assert.equal(data.size, isBottom ? 20 : 14, reason)
  assert.equal(data.weight, isBottom ? 650 : 600, reason)
  if (data.height != null) assert.equal(data.height, 64, reason)
  if (isBottom && !data.hasBack &&
    (data.width < 768 || title === "首页" || !data.height) && title !== "书籍") {
    assert.equal(data.left, 16, reason)
  }
}

async function actions(page) {
  await page.locator(".iread-topbar__upload").click()
  const upload = page.getByRole("dialog", { name: "上传图书" })
  await upload.waitFor()
  await page.keyboard.press("Escape")
  await upload.waitFor({ state: "hidden" })
  await page.locator(".iread-account-trigger").click()
  await page.getByRole("menuitem", { name: "账号设置" }).waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("menu").waitFor({ state: "hidden" })
}

async function bottomOnly(page, size) {
  await page.setViewportSize(size)
  const nav = page.locator(bottom)
  await nav.waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll(".iread-mobile-nav a")].every(el => el.offsetWidth > 0))
  assert.equal(await page.locator([sidebar, trigger, ".iread-topbar__separator"].join(",")).count(), 0)
  assert.equal(await menu(page).count(), 0)
  const links = await nav.locator("a").evaluateAll(items => items.map(el => ({
    path: el.pathname, box: el.getBoundingClientRect().toJSON(),
  })))
  assert.deepEqual(links.map(link => link.path), routes)
  assert.ok(links.every(({ box }) => box.left >= -1 && box.right <= size.width + 1 &&
    box.bottom <= size.height + 1 && box.top > size.height / 2 && box.height >= 40 &&
    Math.abs(box.width - links[0].box.width) <= 1), JSON.stringify({ size, links }))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
}

async function seriesLink(scope, page) {
  const group = scope.getByRole("button", { name: /^系列/ })
  await group.waitFor()
  if (await group.getAttribute("aria-expanded") !== "true") await group.click()
  await scope.locator('[data-shelf="series:' + series + '"]').click()
  await page.waitForURL(url => url.searchParams.get("shelf") === "series:" + series)
  await page.locator("[data-book-card]").first().waitFor()
}

async function onlyReader(page, id) {
  await page.goto("/read/" + id)
  await page.locator("[data-reader-engine-ready]").waitFor()
  assert.equal(await page.locator([sidebar, trigger, bottom, ".iread-topbar"].join(",")).count(), 0)
}

async function pages(page, sizes, id, capture) {
  await page.goto("/")
  await page.locator(".iread-home-widget").first().waitFor()
  for (const size of sizes) {
    await page.setViewportSize(size)
    await heading(page, "首页")
    if (capture && size.width === 390) await page.screenshot({ path: shots + "/home.png", animations: "disabled" })
  }
  await page.setViewportSize(sizes[0])
  await actions(page)
  await page.locator(".iread-topbar__search").click()
  await page.waitForURL("**/library")
  await page.locator("[data-book-card]").first().waitFor()
  const search = page.getByRole("searchbox", { name: "搜索图书" })
  await search.waitFor()
  await search.press("Escape")
  await search.waitFor({ state: "hidden" })
  await heading(page, "书库")
  if (capture) await page.screenshot({ path: shots + "/library.png", animations: "disabled" })
  await actions(page)
  await page.goto("/books/" + id)
  await heading(page, "书籍")
  await page.locator(".iread-topbar__detail-back").click()
  await page.waitForURL("**/library")
  await page.goto("/settings/metadata-sources")
  for (const size of sizes) {
    await page.setViewportSize(size)
    await heading(page, "元数据来源")
  }
  const metadataBack = page.locator(".iread-topbar__back")
  assert.equal(await metadataBack.getAttribute("aria-label"), "返回设置")
  await metadataBack.click()
  await page.waitForURL("**/settings")
  for (const size of sizes) {
    await page.setViewportSize(size)
    await heading(page, "设置")
  }
  const longSeries = "Coastline".repeat(10)
  for (const [query, title] of [
    ["scope=text", "搜索正文"],
    ["manage=trash", "回收站"],
    ["manage=series&shelf=series%3A" + longSeries, longSeries],
  ]) {
    await page.goto("/library?" + query)
    const shelf = new URL(page.url()).searchParams.get("shelf")
    for (const size of sizes) {
      await page.setViewportSize(size)
      await heading(page, title)
    }
    const back = page.locator(".iread-topbar__back")
    assert.equal(await back.getAttribute("aria-label"), "返回书库")
    await back.click()
    await page.waitForURL(url => url.pathname === "/library" &&
      !url.searchParams.has("manage") && !url.searchParams.has("scope") &&
      url.searchParams.get("shelf") === shelf)
  }
}

async function mobile(page, sizes, id, capture) {
  await pages(page, sizes, id, capture)
  await page.goto("/excerpts")
  await page.getByLabel("搜索书摘内容").waitFor()
  for (const size of sizes) {
    await bottomOnly(page, size)
    await heading(page, "书摘")
    await page.keyboard.press("Control+b")
    assert.equal(await menu(page).count(), 0)
  }
  const nav = page.locator(bottom)
  await nav.locator('a[href="/library"]').click()
  await page.waitForURL("**/library")
  await nav.locator('a[aria-current="page"][href="/library"]').waitFor()
  const open = page.locator(".iread-shelf-shortcuts__trigger").filter({ hasText: "管理书架" })
  await open.waitFor()
  for (const size of sizes.slice().reverse()) {
    await bottomOnly(page, size)
    await heading(page, "书库")
    await open.scrollIntoViewIfNeeded()
    const box = await open.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= size.width + 1)
  }
  await open.click()
  const dialog = page.getByRole("dialog", { name: "管理书架" })
  await dialog.getByRole("button", { name: "新建书架" }).waitFor()
  await dialog.getByRole("button", { name: /^智能书架/ }).waitFor()
  await seriesLink(dialog, page)
  await dialog.waitFor({ state: "hidden" })
  await onlyReader(page, id)
}

async function desktop(page, id) {
  await page.goto("/")
  const toggle = page.getByRole("button", { name: "切换导航", exact: true })
  for (const width of [1440, 1024, 1023, 768, 390, 320]) {
    await page.setViewportSize(screen(width, 820))
    if (width >= 1024) {
      await page.locator(sidebar).waitFor()
      assert.equal(await toggle.count(), 0)
    } else {
      await toggle.click()
      await menu(page).waitFor()
      await page.keyboard.press("Escape")
      await menu(page).waitFor({ state: "hidden" })
      assert.ok(await toggle.evaluate(el => el === document.activeElement))
    }
    assert.equal(await page.locator(bottom).count(), 0)
    await heading(page, "首页", false)
  }
  await toggle.click()
  await menu(page).waitFor()
  await page.setViewportSize(screen(1180, 820))
  await page.locator(sidebar).waitFor()
  await menu(page).waitFor({ state: "hidden" })
  await page.setViewportSize(screen(390, 820))
  await toggle.waitFor()
  assert.equal(await menu(page).count(), 0)
  await toggle.click()
  await seriesLink(menu(page), page)
  await menu(page).waitFor({ state: "hidden" })
  await onlyReader(page, id)
}

try {
  const ctx = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(ctx.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await uploadFixture(base, api, "epub", richEpub())
  const saved = await api.requestJson("PATCH", "/api/v1/books/" + id + "/metadata/manual", { data: { series, seriesIndex: 1 } })
  assert.equal(saved.status, 200)
  const options = { baseURL: base.origin, locale: "zh-CN", serviceWorkers: "block", storageState: await ctx.storageState() }
  const computer = await browser.newPage(options)
  computer.setDefaultTimeout(6500)
  await desktop(computer, id)
  await computer.close()
  console.log("PASS 普通电脑 320–1440 全程无底栏，固定、抽屉、跨断点、系列与阅读")
  const phone = [screen(390, 844), screen(844, 390), screen(320, 640)]
  const tablet = [screen(820, 1180), screen(1180, 820)]
  for (const [name, sizes, overrides, installed] of [
    ["手机网页", phone, { isMobile: true, hasTouch: true }],
    ["Android 平板", tablet, { userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36" }],
    ["iPad 桌面 UA", tablet, { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15" }],
    ["手机 PWA", phone, { isMobile: true, hasTouch: true }, true],
    ["桌面 PWA", [screen(1440, 900), screen(390, 800)], {}, true],
  ]) {
    const page = await browser.newPage({ ...options, ...overrides, viewport: sizes[0] })
    page.setDefaultTimeout(6500)
    if (installed) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    if (name === "iPad 桌面 UA") await page.addInitScript(() => Object.defineProperty(navigator, "maxTouchPoints", { value: 5 }))
    await mobile(page, sizes, id, shots && name === "手机 PWA")
    await page.close()
    console.log("PASS", name, "横竖屏、底栏、书架系列及沉浸阅读")
  }
} finally {
  await browser.close()
}
