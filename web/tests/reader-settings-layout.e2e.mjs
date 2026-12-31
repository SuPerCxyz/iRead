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
const panelOf = page => page.locator('[data-reader-panel="settings"]')
async function open(page, id, mobile) {
  await page.goto("/read/" + id)
  await page.locator("[data-reader-engine-ready]").waitFor()
  const trigger = button(page, "阅读设置")
  if (mobile) await trigger.tap()
  else await trigger.click()
  const panel = panelOf(page)
  await panel.locator(".iread-reader-settings__field").first().waitFor()
  await page.waitForFunction(() => document.getAnimations().every(anim =>
    anim.effect.getTiming().iterations === Infinity || anim.playState !== "running"))
  return panel
}

function geometry(panel) {
  const get = selector => panel.querySelector(selector)
  const rect = selector => get(selector).getBoundingClientRect()
  const box = panel.getBoundingClientRect()
  const title = rect('[data-slot="drawer-title"],.iread-reader-panel__sidebar-title')
  const list = rect('[role="tablist"]')
  const sw = rect('[role="switch"]')
  const label = rect('label[for="reader-setting-reflow-publisherFont"]')
  const tabWidths = [...panel.querySelectorAll('[role="tab"]')].map(tab => tab.getBoundingClientRect().width)
  const actions = [...panel.querySelectorAll(".iread-reader-settings__actions button")].map(b => b.getBoundingClientRect())
  const select = get(".iread-reader-settings__select")
  const field = select.closest(".iread-reader-settings__field").getBoundingClientRect()
  return {
    pwa: panel.hasAttribute("data-reader-pwa-settings"),
    titleOffset: Math.round(title.left + title.width / 2 - box.left - box.width / 2),
    close: !!get('button[aria-label="关闭面板"]'),
    sides: [field.left - box.left, box.right - field.right],
    tabSides: [list.left - box.left, box.right - list.right],
    tabWidths, duplicate: !!select.parentElement.querySelector(".iread-reader-settings__value"),
    switchOffset: Math.round(sw.top + sw.height / 2 - label.top - label.height / 2),
    scrollHeight: rect('[data-slot="scroll-area-viewport"]').height,
    overflow: Math.max(...[panel, get(".iread-reader-settings__content"), get(".iread-reader-settings__footer")]
      .map(node => node.scrollWidth - node.clientWidth)),
    actionWidths: actions.map(a => a.width),
    bottom: innerHeight - actions[0].bottom,
  }
}

async function fieldMetrics(page, selector) {
  return page.locator(selector).evaluate((node) => {
    const field = node.closest(".iread-reader-settings__field")
    if (!field) return null
    const control = field.querySelector(".iread-reader-settings__control")
    const select = field.querySelector(".iread-reader-settings__select")
    const head = field.querySelector(".iread-reader-settings__field-head")
    const label = field.querySelector('[data-slot="field-label"]')
    if (!control || !select || !head || !label) return null
    const selectRect = select.getBoundingClientRect()
    const controlRect = control.getBoundingClientRect()
    const style = getComputedStyle(select)
    return {
      duplicate: field.querySelector(".iread-reader-settings__value") !== null,
      selectRatio: controlRect.width > 0 ? selectRect.width / controlRect.width : 0,
      selectHeight: Math.round(selectRect.height),
      borderRadius: style.borderRadius,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      maxWidth: style.maxWidth,
      headHeight: Math.round(head.getBoundingClientRect().height),
      labelFlexGrow: getComputedStyle(label).flexGrow,
    }
  })
}

function verify(rect, mobile, pwa) {
  assert.equal(rect.pwa, pwa && mobile)
  assert.ok(rect.close && Math.abs(rect.titleOffset) <= 1)
  assert.ok(rect.sides.every(n => Math.abs(n - 16) <= 1))
  assert.ok(rect.tabSides.every(n => Math.abs(n - 16) <= 1))
  assert.equal(rect.tabWidths.length, 4)
  assert.ok(Math.max(...rect.tabWidths) - Math.min(...rect.tabWidths) <= 1)
  assert.ok(!rect.duplicate && Math.abs(rect.switchOffset) <= 1)
  assert.ok(rect.scrollHeight >= 70 && rect.overflow <= 1)
  assert.ok(rect.bottom >= 10 && Math.abs(rect.actionWidths[0] - rect.actionWidths[1]) <= 1)
}

async function verifySync(id, api, storageState) {
  const path = "/api/v1/books/" + id + "/reader-overrides"
  const read = async path => {
    const { status, payload } = await api.get(path)
    assert.equal(status, 200)
    return payload.data
  }
  const overrides = (profile = "mobile") => read(path + "?profile=" + profile)
  const pref = () => read("/api/v1/settings/reader")
  const before = await overrides(), web = await overrides("web"), initial = await pref()
  const mobile = async () => {
    const page = await browser.newPage({ baseURL: base.origin, storageState, viewport: { width: 382, height: 827 },
      isMobile: true, hasTouch: true, serviceWorkers: "block" })
    page.setDefaultTimeout(9000)
    const panel = await open(page, id, true)
    const slider = panel.locator(".iread-reader-settings__field").filter({ has: page.getByText("字号", { exact: true }) }).getByRole("slider")
    const size = async () => Number(await slider.getAttribute("aria-valuenow"))
    const change = async (action, status = 200) => {
      const response = page.waitForResponse(r => r.request().method() === "PUT" && r.status() !== 403 && new URL(r.url()).pathname === path)
      await action()
      assert.equal((await response).status(), status)
      await panel.locator('[data-reader-autosave="' + (status === 200 ? "saved" : "conflict") + '"]').waitFor()
    }
    return { page, panel, slider, size, change }
  }
  const a = await mobile()
  const book = url => url.pathname === path
  const fail = route => route.request().method() === "PUT" ? route.abort("failed") : route.continue()
  await a.page.route(book, fail)
  const old = await a.size()
  await a.slider.scrollIntoViewIfNeeded()
  const box = await a.slider.boundingBox()
  const touch = await a.page.context().newCDPSession(a.page)
  const send = (type, offset = 0) => touch.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ x: box.x + box.width / 2 + offset, y: box.y + box.height / 2, id: 1 }],
  })
  await send("touchStart")
  for (let x = 5; x <= 45; x += 5) await send("touchMove", x)
  await send("touchEnd")
  await button(a.panel, "重新同步").waitFor()
  assert.ok(await a.size() > old)
  assert.equal((await overrides()).revision, before.revision)
  await a.page.setViewportSize({ width: 720, height: 320 })
  await a.page.addStyleTag({ content: 'html{font-size:20px}[data-reader-panel=settings]{--iread-settings-bottom:30px}' })
  await a.page.unroute(book, fail)
  if (shots) await a.page.screenshot({ path: shots + "/retry.png" })
  await a.change(() => button(a.panel, "重新同步").tap())
  assert.equal((await overrides()).overrides.reflow.fontSize, await a.size())
  const b = await mobile()
  await b.change(() => b.slider.press("ArrowRight"))
  await a.change(() => a.slider.press("ArrowLeft"), 409)
  await a.page.waitForFunction(() => {
    const thumb = document.activeElement
    const area = thumb?.closest('[data-slot="scroll-area-viewport"]')
    if (!area || !thumb.matches('[role="slider"]')) return false
    const { top, bottom } = area.getBoundingClientRect()
    const box = thumb.getBoundingClientRect()
    return box.top >= top + 4 && box.bottom <= bottom - 4
  })
  if (shots) await a.page.screenshot({ path: shots + "/conflict.png" })
  assert.equal((await overrides()).overrides.reflow.fontSize, await b.size())
  await a.change(() => button(a.panel, "保留本机选择并重新保存").tap())
  const chosen = await a.size()
  assert.equal((await overrides()).overrides.reflow.fontSize, chosen)
  await b.change(() => b.slider.press("ArrowRight"), 409)
  await button(b.panel, "载入服务器设置").tap()
  await b.panel.getByText(/已载入服务器设置/).waitFor()
  assert.equal(await b.size(), chosen)
  const next = await overrides("web")
  assert.equal(next.revision, (await overrides()).revision)
  for (const key of ["overrides", "effectiveValues", "fieldSources"]) assert.deepEqual(next[key], web[key])
  assert.deepEqual(await pref(), initial)
  await button(a.panel, "设为全局默认").tap()
  await a.panel.getByText(/已设为全局默认值/).waitFor()
  assert.equal((await pref()).value.reflow.fontSize, chosen)
  assert.deepEqual((await overrides("web")).overrides, web.overrides)
  await button(a.panel, "恢复本书默认").tap()
  await a.panel.getByText("已恢复本书默认设置。").waitFor()
  assert.deepEqual((await overrides()).overrides, {})
  assert.equal((await pref()).value.reflow.fontSize, chosen)
  console.log("PASS 触控拖动、断连重试、双端冲突两方向、配置隔离、设为全局与恢复本书默认")
  await a.page.close()
  await b.page.close()
}

try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "潮汐来信", translationSample: "天还没有亮，码头尽头的灯已经熄了。" }))
  const storageState = await setup.storageState()
  for (const [width, height, pwa] of [[382, 827, false], [382, 827, true], [320, 580, false], [720, 320, true], [1440, 900, false]]) {
    const mobile = width < 768
    const context = await browser.newContext({ baseURL: base.origin, storageState, viewport: { width, height },
      isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" })
    if (pwa) await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const longName = "MyLongFontWithoutAnySeparator".repeat(4)
    if (width === 320) await page.route("**/api/v1/reader-fonts", route => route.fulfill({
      json: { data: [{ id: "1".repeat(64), name: longName, format: "woff2" }] },
    }))
    const panel = await open(page, id, mobile)
    const rect = await panel.evaluate(geometry)
    console.log(width, pwa, JSON.stringify(rect))
    if (shots) await page.screenshot({ path: shots + "/panel-" + width + (pwa ? "-app" : "") + ".png" })
    verify(rect, mobile, pwa)
    assert.equal(await panel.getByText(/自动保存到本书/).count(), 1)
    if (width === 320) {
      await panel.locator(".iread-reader-settings__select").first().tap()
      const option = page.getByRole("option", { name: longName })
      await option.waitFor()
      assert.ok(await option.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth))
      await page.keyboard.press("Escape")
    }
    for (const label of ["排版", "翻页", "主题", "字体"]) {
      await panel.getByRole("tab", { name: label, exact: true }).click()
      const fields = panel.getByRole("tabpanel", { name: label }).locator(".iread-reader-settings__field:visible")
      if (label === "主题") await panel.locator("summary").last().click()
      const last = fields.last()
      await last.scrollIntoViewIfNeeded()
      assert.ok(await last.evaluate(node => {
        const parent = node.closest('[data-slot="scroll-area-viewport"]')
        const box = parent.getBoundingClientRect(), field = node.getBoundingClientRect()
        return field.bottom > box.top && field.top < box.bottom && parent.scrollWidth <= parent.clientWidth + 1
      }), label + " 应可滚到最后一项")
      if (pwa) assert.equal(await panel.locator('[data-slot="scroll-area-scrollbar"]:visible').count(), 0)
    }
    if (width === 720 || width === 320) {
      await page.addStyleTag({ content: 'html {font-size: 20px} [data-reader-panel="settings"] { --iread-settings-bottom: 30px }' })
      const thumb = panel.getByRole("slider").last()
      await thumb.focus()
      assert.ok(await thumb.evaluate(node => {
        const view = node.closest('[data-slot="scroll-area-viewport"]').getBoundingClientRect()
        const box = node.getBoundingClientRect()
        return box.top >= view.top && box.bottom <= view.bottom
      }))
      if (shots) await page.screenshot({ path: shots + "/enlarged-" + width + ".png" })
      const enlarged = await panel.evaluate(geometry)
      assert.ok(enlarged.bottom >= 40 && enlarged.overflow <= 1 && enlarged.scrollHeight >= 58, JSON.stringify(enlarged))
    }
    if (mobile) await button(panel, "关闭面板").tap()
    else await page.keyboard.press("Escape")
    await panel.waitFor({ state: "hidden" })
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "阅读设置")
    if (!mobile) {
      await page.locator(".iread-reader-shell__stage").focus()
      await assert.rejects(page.locator('[data-toolbars="hidden"]').waitFor({ timeout: 3300 }), { name: "TimeoutError" })
      assert.ok(await button(page, "阅读设置").isVisible())
    }
    await context.close()
  }

  {
    const context = await browser.newContext({
      baseURL: base.origin,
      storageState,
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await open(page, id, false)
    const readerField = await fieldMetrics(
      page,
      "#reader-setting-reflow-fontFamily",
    )
    assert.ok(readerField !== null, "阅读器设置应渲染字体下拉字段")
    await page.goto("/settings?group=reading")
    await page.getByTestId("reader-defaults").waitFor({ timeout: 10000 })
    await page
      .locator('[data-reader-format="epub"]')
      .waitFor({ state: "visible" })
    const globalField = await fieldMetrics(
      page,
      '[data-setting-path="reflow.fontFamily"]',
    )
    assert.ok(globalField !== null, "全局阅读默认应渲染字体下拉字段")
    assert.equal(globalField.duplicate, false, "全局下拉字段不得重复显示值")
    assert.equal(readerField.duplicate, false, "阅读器下拉字段不得重复显示值")
    assert.ok(
      Math.abs(globalField.selectRatio - 1) <= 0.01 &&
        Math.abs(readerField.selectRatio - 1) <= 0.01,
      `两处选择框都应占满控制列：${globalField.selectRatio}/${readerField.selectRatio}`,
    )
    for (const key of [
      "selectHeight",
      "borderRadius",
      "backgroundColor",
      "borderColor",
      "maxWidth",
      "headHeight",
      "labelFlexGrow",
    ]) {
      assert.equal(
        globalField[key],
        readerField[key],
        `全局与阅读器字段 ${key} 应一致`,
      )
    }
    await context.close()
  }

  const comic = zipReaderFixture([["p1.png", readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))]])
  for (const [format, data] of [["pdf", pdfFixture()], ["cbz", comic]]) {
    const bookId = await uploadFixture(base, api, format, data)
    const page = await browser.newPage({ baseURL: base.origin, storageState, viewport: { width: 382, height: 827 }, isMobile: true, hasTouch: true })
    page.setDefaultTimeout(8000)
    const panel = await open(page, bookId, true)
    assert.equal(await panel.getByRole("tab").count(), 0)
    assert.equal(await panel.locator(".iread-reader-settings__select + .iread-reader-settings__value").count(), 0)
    await panel.locator(".iread-reader-settings__field").last().scrollIntoViewIfNeeded()
    await button(panel, "关闭面板").tap()
    await panel.waitFor({ state: "hidden" })
    await page.close()
    console.log("PASS", format, "单组布局与关闭")
  }
  await verifySync(id, api, storageState)
} finally {
  await browser.close()
}
