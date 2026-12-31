import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture, pdfFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const engine = process.env.IREAD_BROWSER ?? "chromium"
const browser = await ({ chromium, webkit })[engine].launch()
const button = (page, name) => page.getByRole("button", { name, exact: true })
const select = (page, name) => page.getByRole("combobox", { name, exact: true })
const series = "灯塔观察"
const shot = async (page, name) => {
  if (process.env.IREAD_PANEL_SHOTS) await page.screenshot({
    path: process.env.IREAD_PANEL_SHOTS + "/" + engine + "-" + name + ".png", animations: "disabled",
  })
}

async function ring(control) {
  const state = await control.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
    const s = getComputedStyle(el)
    const box = el.getBoundingClientRect()
    return {
      kind: el.getAttribute("aria-label") ?? el.tagName,
      width: s.outlineWidth, offset: s.outlineOffset, style: s.outlineStyle,
      active: el.matches(":focus") || el.dataset.state === "open",
      shadow: s.boxShadow, left: box.left, right: box.right, height: box.height,
      viewport: document.documentElement.clientWidth,
    }
  })
  assert.ok(state.active && state.width === "2px" && state.offset === "-2px" && state.style === "solid" &&
    state.shadow === "none" && Math.abs(state.height - 36) < 1 &&
    state.left >= -1 && state.right <= state.viewport + 1, JSON.stringify(state))
}

async function change(control, value) {
  await control.focus()
  await ring(control)
  await control.selectOption(value)
  await control.page().waitForFunction(([node, expected]) => node.value === expected, [await control.elementHandle(), value])
}

async function softPicker(picker, focused) {
  const state = await picker.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(a => a.finished))
    const css = getComputedStyle(el)
    const probe = document.createElement("span")
    probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none"
    document.body.append(probe)
    probe.style.backgroundColor = "var(--card)"
    const card = getComputedStyle(probe).backgroundColor
    probe.style.backgroundColor = ""
    probe.style.border = "1px solid var(--border)"
    const expectedBorder = getComputedStyle(probe).borderTopColor
    probe.remove()
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext("2d")
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data]
    }
    const background = css.backgroundColor
    const backgroundRgba = rgba(background)
    const borders = ["Top", "Right", "Bottom", "Left"].map(side => ({
      width: Number.parseFloat(css["border" + side + "Width"]),
      color: css["border" + side + "Color"],
    }))
    const borderRgba = rgba(borders[0].color)
    const borderDistance = Math.hypot(
      borderRgba[0] - backgroundRgba[0],
      borderRgba[1] - backgroundRgba[1],
      borderRgba[2] - backgroundRgba[2],
    )
    return {
      active: el.matches(":focus"), hovered: el.matches(":hover"),
      background, card, backgroundRgba,
      borderVisible: borders.every(side => side.width >= 1) && borderRgba[3] > 0 &&
        borderDistance >= 8 && borderDistance <= 96,
      borderConsistent: borders.every(side =>
        side.width === borders[0].width && side.color === borders[0].color &&
        side.color === expectedBorder),
      shadow: css.boxShadow,
      height: el.getBoundingClientRect().height,
      line: css.outlineStyle === "none" || css.outlineWidth === "0px" || css.outlineColor === "rgba(0, 0, 0, 0)",
    }
  })
  assert.ok(state.active === focused, JSON.stringify(state))
  if (!focused && !state.hovered) {
    assert.equal(state.background, state.card, JSON.stringify(state))
    assert.ok(state.backgroundRgba[3] === 255 && state.backgroundRgba.slice(0, 3).every(channel => channel >= 245),
      "浅色主题字段背景应为白色/卡片色：" + JSON.stringify(state))
  }
  assert.ok(state.borderVisible && state.borderConsistent, "字段应使用一致且可见的柔和边框：" + JSON.stringify(state))
  assert.ok(state.line, "指针模式保持无外轮廓：" + JSON.stringify(state))
  assert.ok(Math.abs(state.height - 36) < 1, "字段高度应保持 36px：" + JSON.stringify(state))
  assert.ok(focused
    ? state.shadow !== "none" && !state.shadow.includes("inset") && !state.shadow.includes("0px 0px 0px 2px")
    : state.shadow === "none", JSON.stringify(state))
}

async function settings(page, mobile) {
  await page.goto("/settings")
  const picker = select(page, "设置分组")
  await picker.waitFor()
  await softPicker(picker, false)
  await shot(page, mobile ? "default-touch" : "default-mouse")
  if (mobile) await picker.tap()
  else await picker.click()
  await softPicker(picker, true)
  await shot(page, mobile ? "touch" : "mouse")
  await page.keyboard.press("Escape")
  assert.equal(await picker.inputValue(), "appearance")
  assert.equal(await picker.evaluate(el => getComputedStyle(el.closest("nav")).overflow), "visible")
  await picker.press("Tab")
  await softPicker(picker, false)
  await page.keyboard.press("Shift+Tab")
  await ring(picker)
  await shot(page, mobile ? "keyboard-mobile" : "keyboard")
  if (engine === "chromium") {
    await picker.press("ArrowDown")
    await picker.press("Enter")
  } else await change(picker, "bookshelf")
  await page.getByRole("heading", { name: "书库视图" }).waitFor()
  assert.equal(new URL(page.url()).searchParams.get("group"), "bookshelf")
  const view = page.locator('[id$="-view-mode"][data-slot="select-trigger"]').first()
  await view.waitFor()
  await softPicker(view, false)
  await view.click()
  await page.getByRole("listbox").waitFor()
  await ring(view)
  await page.keyboard.press("Escape")
  await page.getByRole("listbox").waitFor({ state: "hidden" })
  await change(picker, "appearance")
  const custom = page.locator("#light-preset")
  await custom.waitFor()
  await softPicker(custom, false)
  const original = await custom.innerText()
  await custom.click()
  await page.getByRole("listbox").waitFor()
  await ring(custom)
  await page.keyboard.press("Escape")
  await page.getByRole("listbox").waitFor({ state: "hidden" })
  assert.equal(await custom.innerText(), original)
  if (engine === "chromium") {
    await page.emulateMedia({ forcedColors: "active" })
    if (mobile) await picker.tap()
    else await picker.click()
    await ring(picker)
    await page.keyboard.press("Escape")
    await shot(page, mobile ? "forced-mobile" : "forced-desktop")
    await page.emulateMedia({ forcedColors: "none" })
  }
}

async function shelves(page, mobile, collectionId) {
  await page.goto("/library")
  await button(page, "筛选与排序").click()
  const filters = page.getByRole("dialog", { name: "筛选与排序" })
  const format = select(filters, "格式")
  await format.click()
  await page.getByRole("listbox").waitFor()
  await ring(page.locator('[data-slot="select-trigger"][data-state="open"]'))
  await page.getByRole("option", { name: "PDF", exact: true }).click()
  if (mobile) await button(filters, "应用筛选").click()
  await page.waitForURL(url => url.searchParams.get("format") === "pdf")
  await page.goto("/library?manage=batch")
  await button(page, "选择已加载的 1 本").click()
  await change(select(page, "目标书架"), collectionId)
  assert.ok(await button(page, "加入书架").isEnabled())

  const current = "series:" + series
  await page.goto("/library?shelf=" + encodeURIComponent(current))
  const container = mobile ? page.getByRole("dialog", { name: "管理书架" }) : page.locator('[data-sidebar="sidebar"]')
  if (mobile) await button(page, "管理书架").tap()
  const group = container.getByRole("button", { name: /^系列/ })
  await group.waitFor()
  if (await group.getAttribute("aria-expanded") !== "true") await group.click()
  const chosen = container.locator('[data-shelf="' + current + '"]')
  await chosen.waitFor()
  assert.equal(await chosen.getAttribute("aria-current"), "page")
  assert.ok(await chosen.evaluate(el => {
    const style = getComputedStyle(el)
    return ["none", "normal"].includes(getComputedStyle(el, "::before").content) &&
      style.backgroundColor !== "rgba(0, 0, 0, 0)" && Number(style.fontWeight) >= 600
  }))
  await shot(page, mobile ? "shelves-mobile" : "shelves")
  await chosen.click()
  if (mobile) await container.waitFor({ state: "hidden" })
  await page.goto("/library?manage=series&shelf=" + encodeURIComponent(current))
  const status = select(page, "系列阅读状态")
  await change(status, "finished")
  await page.getByText("这里还没有图书。").waitFor()
  await change(status, "all")
  await page.getByText("当前显示 1 本").waitFor()
}

async function excerpts(page) {
  await page.goto("/excerpts")
  await change(select(page, "分组"), "chapter")
  await page.waitForURL(url => url.searchParams.get("group") === "chapter")
  await button(page, "筛选").click()
  const panel = page.getByRole("dialog", { name: "筛选书摘" })
  const tag = select(panel, "图书标签")
  await change(tag, "自然观察")
  await button(panel, "关闭筛选").click()
  assert.equal(new URL(page.url()).searchParams.has("tag"), false)
  await button(page, "筛选").click()
  assert.equal(await tag.inputValue(), "")
  await change(tag, "自然观察")
  await button(panel, "确定筛选").click()
  await page.getByRole("button", { name: "移除标签：自然观察" }).waitFor()
}

async function detail(page, id) {
  await page.goto("/books/" + id + "?tab=log")
  const first = page.locator(".iread-book__reading-log strong").first()
  await page.getByText("第 2 → 3 页", { exact: true }).waitFor()
  await change(select(page, "排序"), "oldest")
  await first.getByText("第 1 → 2 页").waitFor()
  await page.getByRole("tab", { name: "划线与收藏" }).click()
  const panel = page.getByRole("tabpanel", { name: "划线与收藏" })
  await change(select(panel, "类型"), "note")
  await change(select(panel, "颜色"), "green")
  await change(select(panel, "分组"), "chapter")
}

async function reader(page, id, mobile) {
  await page.goto("/read/" + id)
  await page.locator("[data-reader-engine-ready]").waitFor()
  if (mobile) await page.getByRole("button", { name: /^打开目录，/ }).tap()
  else await button(page, "目录与书签").click()
  await page.getByRole("tab", { name: "书签" }).click()
  await button(page, "管理与导出书签").click()
  await change(page.getByLabel("筛选书签分类"), "c:")
  await page.getByText(/匹配 1 条/).waitFor()
}

try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const collection = await api.post("/api/v1/collections", { name: series })
  const id = await uploadFixture(base, api, "pdf", pdfFixture())
  const path = "/api/v1/books/" + id
  const fileVersion = (await api.get(path)).payload.data.fileVersion
  assert.equal((await api.requestJson("PATCH", path + "/metadata/manual", { data: { series, seriesIndex: 1 } })).status, 200)
  assert.equal((await api.post("/api/v1/books/batch", { action: "tag", tag: "自然观察", bookIds: [id] })).status, 200)
  assert.equal((await api.post(path + "/bookmarks", {
    schemaVersion: 1, fileVersion, clientMutationId: randomUUID(), label: "初春", format: "pdf", locatorType: "pdf-page",
    locatorPayload: { locatorVersion: 1, page: 1, pageOffset: 0, relativeViewport: null, view: null },
  })).status, 201)
  for (const n of [1, 2]) {
    const started = Date.now() - (4 - n) * 60000
    assert.equal((await api.post("/api/v1/reading/sessions", {
      bookId: id, profile: "web", runId: randomUUID(), durationSeconds: 30, startPage: n, endPage: n + 1,
      startedAt: new Date(started).toISOString(), endedAt: new Date(started + 30000).toISOString(),
    })).status, 201)
  }
  for (const mobile of [true, false]) {
    const page = await browser.newPage({
      baseURL: base.origin, locale: "zh-CN", storageState: await context.storageState(),
      isMobile: mobile, hasTouch: mobile, viewport: { width: mobile ? 320 : 860, height: 820 },
    })
    page.setDefaultTimeout(5500)
    if (mobile) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    await settings(page, mobile)
    if (!mobile) await page.setViewportSize({ width: 1440, height: 900 })
    await shelves(page, mobile, collection.payload.data.collectionId)
    await excerpts(page)
    await detail(page, id)
    await reader(page, id, mobile)
    await page.close()
    console.log("PASS", engine, mobile ? "PWA" : "桌面", "设置、书架、系列、书摘、日志与阅读器焦点及选择")
  }
} finally {
  await browser.close()
}
