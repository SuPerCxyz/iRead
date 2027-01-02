import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port),
  "Use a disposable empty loopback instance")
const browser = await chromium.launch()
const button = (page, name) => page.getByRole("button", { name, exact: true })
const shots = process.env.IREAD_PANEL_SHOTS

async function inspect(page, tag) {
  await page.waitForFunction(() => !document.getAnimations().some(a =>
    a.playState === "running" && a.effect.getTiming().iterations !== Infinity))
  const gaps = await page.evaluate(() => {
    const errors = []
    if (document.documentElement.scrollWidth > innerWidth + 1) errors.push("horizontal overflow")
    for (const el of document.querySelectorAll("div,section,header")) {
      if (el.offsetHeight < 100 || !el.lastElementChild) continue
      const container = getComputedStyle(el.parentElement)
      const basis = getComputedStyle(el).flexBasis
      if (container.display !== "flex" || container.flexDirection !== "column" || !basis.endsWith("px") || parseFloat(basis) < 100) continue
      const slack = el.getBoundingClientRect().bottom - el.lastElementChild.getBoundingClientRect().bottom
      if (slack > 75) errors.push([el.className, basis, slack])
    }
    return errors
  })
  assert.deepEqual(gaps, [], tag)
  if (shots && ["library", "cache", "epub", "pdf"].includes(tag)) {
    await page.screenshot({ path: shots + "/" + tag + "-" + page.viewportSize().width + ".png" })
  }
}

async function navigation(page, mobile) {
  await page.goto("/")
  const menu = page.locator(mobile ? ".iread-mobile-nav" : '[data-sidebar="content"] [data-sidebar="menu"]').first()
  await menu.waitFor()
  const links = menu.locator(':scope > ul > li > a, :scope > li > a')
  const routes = ["/", "/library", "/excerpts", "/settings"]
  assert.deepEqual(await links.evaluateAll(items => items.map(item => item.pathname)), routes)
  assert.deepEqual(await links.allInnerTexts(), ["首页", "书库", "书摘", "设置"])
  if (mobile) {
    const boxes = await links.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()))
    const width = page.viewportSize().width
    assert.ok(boxes.every(box => Math.abs(box.width - boxes[0].width) <= 1 && box.width >= width / routes.length - 8 &&
      box.x >= 0 && box.right <= width + 1 && box.y === boxes[0].y), JSON.stringify(boxes))
  }
  for (const path of routes.slice(1)) {
    const link = menu.locator('a[href="' + path + '"]').first()
    if (mobile) await link.tap()
    else await link.click()
    await page.waitForURL(url => url.pathname === path)
    await menu.locator('a[aria-current="page"][href="' + path + '"]').waitFor()
    await page.locator("main h1,main h2").first().waitFor()
  }
}

async function sections(page, id) {
  const settings = ["appearance", "bookshelf", "reading", "cache", "tasks", "privacy", "backups", "account"]
  const paths = Object.fromEntries(settings.map(name => [name, "/settings?group=" + name]))
  Object.assign(paths, { metadata: "/settings/metadata-sources", home: "/", library: "/library",
    book: "/books/" + id, excerpts: "/excerpts" })
  for (const [name, path] of Object.entries(paths)) {
    await page.goto(path)
    await page.locator("main h1,main h2").first().waitFor()
    if (name === "cache") {
      const headings = page.locator(".iread-cache-section__header > div")
      await headings.nth(2).waitFor()
      const heights = await headings.evaluateAll(nodes => nodes.map(el => [
        el.offsetHeight, Math.round(el.getBoundingClientRect().bottom - el.lastElementChild.getBoundingClientRect().bottom),
      ]))
      assert.ok(heights.every(([, gap]) => gap <= 2), JSON.stringify(heights))
      console.log(page.viewportSize().width, heights)
    }
    await inspect(page, name)
    if (name === "library") {
      await button(page, "上传图书").first().click()
      await page.getByRole("dialog").waitFor()
      await inspect(page, "upload")
    }
  }
}

async function drag(page, field, name, installed, id) {
  const slider = field.getByRole("slider")
  const value = field.locator(".iread-reader-settings__value")
  assert.equal(await field.locator("[data-slot=field-label] .iread-reader-settings__value").count(), installed ? 1 : 0)
  assert.equal(await field.locator("[data-source]").count(), 1)
  const before = await value.innerText()
  const old = Number(await slider.getAttribute("aria-valuenow"))
  await slider.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }))
  const track = await field.locator("[data-slot=slider]").boundingBox()
  const box = await field.boundingBox()
  if (installed) {
    const label = await field.locator("[data-slot=field-label]").boundingBox()
    const number = await value.boundingBox()
    const left = track.x - box.x, right = box.x + box.width - track.x - track.width
    assert.ok(Math.abs(left - right) <= 1 && left <= 6 && label.y + label.height <= track.y, name + JSON.stringify({ left, right, track, label }))
    assert.ok(number.x > label.x && number.y < label.y + label.height && number.x < box.x + box.width * 0.7)
  }
  const thumb = await slider.boundingBox()
  const x = thumb.x + thumb.width / 2, y = thumb.y + thumb.height / 2
  const dx = (x > track.x + track.width / 2 ? -1 : 1) * Math.max(52, Math.round(track.width * .16))
  const touch = await page.context().newCDPSession(page)
  const moved = page.waitForResponse(r => r.request().method() === "PUT" &&
    new URL(r.url()).pathname === "/api/v1/books/" + id + "/reader-overrides" && r.status() !== 403)
  const points = offset => [{ x: x + offset, y, id: 1 }]
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(0) })
  for (let i = 1; i <= 4; i++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(dx * i / 4) })
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await touch.detach()
  assert.notEqual(Number(await slider.getAttribute("aria-valuenow")), old, name)
  assert.notEqual(await value.innerText(), before, name)
  assert.equal((await moved).status(), 200)
  await page.locator('[data-reader-autosave="saved"]').waitFor()
  return value.innerText()
}

async function reader(page, format, id, installed) {
  const groups = format === "pdf" ? [["", ["手动缩放"]]] :
    [["字体", ["字号", "字重", "行高"]], ["排版", ["段间距", "首行缩进", "最小左右留白", "上下页边距"]]]
  const saved = new Map()
  for (const reopen of [false, true]) {
    await page.goto("/read/" + id)
    await page.locator("[data-reader-engine-ready]").waitFor()
    if (installed) {
      assert.equal(await page.locator("[data-browser-document-scroll]").count(), 0)
      assert.equal(await page.evaluate(() => window.scrollY), 0)
    }
    await button(page, "阅读设置").tap()
    const panel = page.locator('[data-reader-panel="settings"]')
    await panel.locator(".iread-reader-settings__field").first().waitFor()
    await inspect(page, format)
    for (const [tab, labels] of groups) {
      if (tab) await panel.getByRole("tab", { name: tab, exact: true }).click()
      for (const name of labels) {
        const field = panel.locator(".iread-reader-settings__field").filter({ has: page.getByRole("slider", { name, exact: true }) })
        if (!reopen) saved.set(name, await drag(page, field, name, installed, id))
        else assert.equal(await field.locator(".iread-reader-settings__value").innerText(), saved.get(name), name)
      }
    }
    await button(panel, "关闭面板").click()
    await page.locator(".iread-reader-shell__back-button").click()
    await page.waitForURL(url => !url.pathname.startsWith("/read/"))
  }
  console.log(page.viewportSize().width, installed, Object.fromEntries(saved))
}

try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const epub = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "潮汐来信", translationSample: "灯塔亮起。" + Date.now() }))
  const pdf = await uploadFixture(base, api, "pdf", pdfFixture(false, 3))
  const desktop = await setup.newPage()
  desktop.setDefaultTimeout(7000)
  for (const width of [1152, 1380]) {
    await desktop.setViewportSize({ width, height: 850 })
    await desktop.goto("/read/" + pdf)
    await desktop.locator("[data-reader-engine-ready]").waitFor()
    const bar = desktop.locator(".iread-reader-shell__bottombar")
    assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "PDF 底栏横向溢出")
    await button(desktop, "更多阅读工具").click()
    await desktop.getByText("朗读与 AI 助手", { exact: true }).click()
    await desktop.getByRole("heading", { name: "AI 阅读助手" }).waitFor()
    console.log(width, "desktop PDF assistant OK")
  }
  await desktop.close()
  const storageState = await setup.storageState()
  for (const [width, height, installed] of [[382, 827, true], [720, 320, true], [1380, 850, false], [390, 820, false]]) {
    const page = await browser.newPage({ baseURL: base.origin, storageState, viewport: { width, height },
      isMobile: width < 768, hasTouch: width < 768, serviceWorkers: "block" })
    page.setDefaultTimeout(7000)
    if (installed) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    await navigation(page, width < 768)
    if (installed || width > 768) await sections(page, epub)
    if (width < 768) {
      await reader(page, "epub", epub, installed)
      await reader(page, "pdf", pdf, installed)
    }
    await page.close()
  }
} finally {
  await browser.close()
}
