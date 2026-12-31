import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { richEpub } from "./reader-rich-epub-fixture.mjs"

const base = new URL(process.env.IREAD_EXCERPT_E2E_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port), "仅使用隔离空库")
const browser = await chromium.launch()
const shots = process.env.IREAD_PANEL_SHOTS
const button = (scope, name) => scope.getByRole("button", { name, exact: true })
const menuItem = (page, name) => page.getByRole("menuitem", { name, exact: true })
const rows = ".iread-grouped-entries > li"
const title = "潮汐观测手册"
const longTitle = "沿海观察日志 · " + "从灯塔以北的旧码头一直走到海湾尽头".repeat(6)
const toolbar = ".iread-excerpts__toolbar"
const query = page => new URL(page.url()).searchParams
const input = page => page.getByRole("searchbox", { name: "搜索书摘内容" })
const filter = page => page.getByRole("dialog", { name: "筛选书摘" })
const texts = ["清晨的海湾还没有船", "潮水退去以后", "平均水位"]
const note = "比较同一时刻的水位，也要记下当天的风向。"

async function shot(page, name) {
  if (shots) {
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await page.screenshot({ path: shots + "/" + name + ".png", animations: "disabled" })
  }
}

async function totals(page, n, visible = Math.min(100, n)) {
  await page.waitForFunction(([n, count, rows]) => {
    const raw = document.querySelector(".iread-excerpts__total")?.textContent
    return raw?.match(/\d+/)?.[0] === String(n) && document.querySelectorAll(rows).length === count
  }, [n, visible, rows])
}

async function load(page, path = "/excerpts") {
  await page.goto(path)
  await input(page).waitFor()
}

async function markBook(page, api, title, multiple) {
  const id = await uploadFixture(base, api, "epub", richEpub({ title }))
  const path = "/api/v1/books/" + id
  const manifest = (await api.get(path + "/manifest")).payload.data
  await page.goto("/read/" + id)
  await page.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()[0]?.doc.getElementById("sample"))
  const selections = await page.evaluate(() => {
    const view = document.querySelector("foliate-view")
    const doc = view.renderer.getContents()[0].doc
    return ["#sample", "blockquote p", "strong"].map(selector => {
      const range = doc.createRange()
      range.selectNodeContents(doc.querySelector(selector).firstChild)
      return { quote: range.toString(), cfi: view.getCFI(0, range) }
    })
  })
  const first = manifest.formatData.spine[0]
  if (multiple) {
    assert.equal((await api.post("/api/v1/books/batch", { action: "tag", tag: "自然观察", bookIds: [id] })).status, 200)
    assert.equal((await api.put(path + "/chapter-favorites", {
      fileVersion: manifest.fileVersion, source: "epub-toc", path: [2], saved: true,
    })).status, 200)
  }
  for (const index of multiple ? [2, 1, 0] : [1]) {
    const { quote, cfi } = selections[index]
    const mark = await api.put(path + "/annotations", {
      fileVersion: manifest.fileVersion, sectionPath: [0], quote, rects: [], locatorType: "epub-cfi",
      locatorPayload: { locatorVersion: 1, spineIndex: 0, resourceId: first.resourceId, href: first.href, cfi, chapterProgress: .1, textQuote: null },
      field: "highlighted", value: true, color: ["green", "yellow", "blue"][index],
    })
    assert.equal(mark.status, 200)
    if (index === 0) {
      const url = path + "/annotations/" + mark.payload.data.id
      assert.equal((await api.put(url, { note })).status, 200)
      assert.equal((await api.put(url, { field: "saved", value: true })).status, 200)
    }
  }
  return id
}

async function layout(page, width, height) {
  await page.setViewportSize({ width, height })
  const positions = await page.evaluate(async selector => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const box = document.querySelector(selector)
    const rect = box.getBoundingClientRect()
    const controls = [...box.querySelectorAll('input[type="search"],button')]
      .filter(el => el.offsetWidth && el.getAttribute("aria-label") !== "清空搜索")
    const probe = document.createElement("span")
    probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none"
    document.body.append(probe)
    probe.style.backgroundColor = "var(--card)"
    const card = getComputedStyle(probe).backgroundColor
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
    return { width: document.documentElement.scrollWidth, left: rect.left, right: rect.right, height: rect.height,
      card, cardRgba: rgba(card),
      items: controls.map(el => {
        const r = el.getBoundingClientRect()
        const css = getComputedStyle(el)
        const backgroundRgba = rgba(css.backgroundColor)
        const borderRgba = rgba(css.borderTopColor)
        return {
          name: el.getAttribute("aria-label") || el.textContent,
          field: el.hasAttribute("data-search-field-trigger"),
          hovered: el.matches(":hover"),
          height: r.height, x: r.x, y: r.y + r.height / 2, end: r.right,
          background: css.backgroundColor, backgroundRgba,
          borderColor: css.borderTopColor, borderWidth: Number.parseFloat(css.borderTopWidth), borderRgba,
          borderDistance: Math.hypot(
            borderRgba[0] - backgroundRgba[0],
            borderRgba[1] - backgroundRgba[1],
            borderRgba[2] - backgroundRgba[2],
          ),
          shadow: css.boxShadow, radius: css.borderTopLeftRadius,
        }
      }) }
  }, toolbar)
  const { items } = positions
  assert.ok(positions.width <= width && positions.left >= 0 && positions.right <= width + 1, JSON.stringify(positions))
  const search = items.find(el => el.name === "搜索书摘内容")
  const book = items.find(el => el.name === "按书籍筛选书摘")
  const others = [book, ...items.filter(el => ["筛选", "导出"].includes(el.name))]
  assert.equal(others.length, 3, JSON.stringify(positions))
  assert.ok([search, ...others].every(node => Math.abs(node.height - 36) < 1), JSON.stringify(positions))
  assert.ok(positions.cardRgba[3] === 255 && positions.cardRgba.slice(0, 3).every(channel => channel >= 245),
    "浅色主题卡片应为白色")
  for (const control of [search, book]) {
    if (!control.hovered) {
      assert.equal(control.background, positions.card, "字段应使用主题卡片色")
      assert.deepEqual(control.backgroundRgba, positions.cardRgba, "字段应使用主题卡片色")
    }
    assert.ok(control.borderWidth >= 1 && control.borderRgba[3] > 0 &&
      control.borderDistance >= 8 && control.borderDistance <= 96,
      "字段应使用可见柔和边框：" + JSON.stringify(control))
  }
  assert.equal(book.field, true, "非 icon-only 的 picker 触发器应使用字段语义")
  assert.equal(book.background, search.background, "picker 触发器应与输入框共享卡片色表面")
  assert.equal(book.borderColor, search.borderColor, "picker 触发器应与输入框共享可见柔和边框")
  assert.equal(book.borderWidth, search.borderWidth, "picker 触发器应与输入框共享边框宽度")
  assert.equal(book.radius, search.radius, "picker 触发器应与输入框共享圆角")
  assert.equal(book.shadow, "none", "picker 触发器不应保留默认阴影")
  const filterAction = items.find(el => el.name === "筛选")
  const exportAction = items.find(el => el.name === "导出")
  assert.ok(filterAction && exportAction, JSON.stringify(positions))
  assert.ok(
    [filterAction, exportAction].every(action =>
      action.field === false && action.shadow !== "none" && action.shadow !== book.shadow &&
      action.backgroundRgba[3] === 255 && action.borderRgba[3] > 0),
    "普通筛选与导出动作应保留 outline 语义",
  )
  assert.ok(others.every(el => Math.abs(el.y - book.y) <= 4 && el.end <= positions.right + 1), JSON.stringify(positions))
  if (width <= 390) {
    assert.ok(positions.height <= 132 && book.y - search.y >= 32, JSON.stringify(positions))
    assert.ok(positions.right - search.end < 28 && search.x - positions.left < 28, JSON.stringify(positions))
  } else if (width >= 1100) assert.ok(Math.abs(search.y - book.y) <= 4, JSON.stringify(positions))
  return Math.round(positions.height)
}

async function openFilters(page) {
  await button(page, "筛选").click()
  const dialog = filter(page)
  await dialog.waitFor()
  return dialog
}

async function chooseBook(page, label) {
  await button(page, "按书籍筛选书摘").click()
  const picker = page.getByRole("dialog", { name: "按书籍筛选书摘" })
  await picker.getByLabel("搜索书摘书籍").fill(label.slice(0, 4))
  await picker.locator("[data-search-choice]").filter({ hasText: label }).click()
}

async function download(page) {
  await button(page, "导出").click()
  const [file] = await Promise.all([page.waitForEvent("download"), menuItem(page, "导出 Markdown").click()])
  return readFile(await file.path(), "utf8")
}

async function exportsForOne(page, id) {
  const select = async label => {
    await button(page, "导出").click()
    await menuItem(page, label).click()
  }
  const normal = await download(page)
  assert.ok(normal.includes(note) && normal.includes(texts[0]) && normal.includes("已保存的位置"))
  assert.ok(!normal.includes(texts[1]) && !normal.includes(longTitle))
  await select("导出模板设置")
  const template = page.getByRole("dialog", { name: "导出模板设置" })
  await template.getByRole("checkbox", { name: /精简模板/ }).check()
  await button(template, "完成").click()
  const concise = await download(page)
  assert.ok(concise.includes(note) && !concise.includes("已保存的位置"))
  // 文件选择器只返回当前临时浏览器的源私有文件，禁止获取宿主文件句柄。
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle("sample.md", { create: true })
  })
  await select("保存到 Obsidian")
  await page.getByText(/^已写入选定的 Markdown/).waitFor()
  const file = await page.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("sample.md")
    return (await handle.getFile()).text()
  })
  assert.equal(file, concise)

  // 服务未配置时必须给出授权入口。授权后的请求在浏览器中终止。
  const deliveries = []
  let enabled = false
  await page.route("**/api/v1/notes/siyuan", async route => {
    if (route.request().method() === "POST") deliveries.push(route.request().postDataJSON())
    await route.fulfill({ json: { data: { enabled, notebookId: "隔离笔记本" } } })
  })
  await select("发送到思源")
  await page.getByText(/思源尚未授权/).waitFor()
  enabled = true
  await select("发送到思源")
  await button(page, "取消").click()
  assert.equal(deliveries.length, 0)
  await select("发送到思源")
  await button(page, "确认发送").click()
  await page.getByText("已发送到思源。").waitFor()
  assert.equal(deliveries.length, 1)
  assert.deepEqual(deliveries[0].bookIds, [id])
  assert.equal(deliveries[0].markdown, concise)
}

async function checkFilters(page, id) {
  await page.getByLabel("分组", { exact: true }).selectOption("chapter")
  await page.locator(rows + " h3").filter({ hasText: "从潮线读懂海湾" }).first().waitFor()
  assert.equal(query(page).get("group"), "chapter")
  const before = page.url()
  const drawer = await openFilters(page)
  await button(drawer, "收藏").click()
  await button(drawer, "蓝色").click()
  await button(drawer, "关闭筛选").click()
  await drawer.waitFor({ state: "hidden" })
  assert.equal(page.url(), before)
  await totals(page, 5)
  await openFilters(page)
  assert.equal(await button(drawer, "全部颜色").getAttribute("aria-pressed"), "true")
  await button(drawer, "笔记").click()
  await button(drawer, "绿色").click()
  await drawer.getByLabel("图书标签").selectOption("自然观察")
  await shot(page, "filter")
  await button(drawer, "确定筛选").click()
  await totals(page, 1)
  for (const [key, value] of [["type", "note"], ["color", "green"], ["tag", "自然观察"]]) assert.equal(query(page).get(key), value)
  await page.reload()
  await totals(page, 1)
  await page.getByText(note, { exact: true }).waitFor()
  await exportsForOne(page, id)
  await button(page, "移除类型：笔记").click()
  assert.equal(query(page).get("type"), null)
  await button(page, "移除颜色：绿色").click()
  await totals(page, 4)
  await button(page, "移除标签：自然观察").click()
  await totals(page, 5)
  await chooseBook(page, title)
  await totals(page, 4)
  assert.equal(query(page).get("book"), id)
  await input(page).fill("风向")
  await totals(page, 1)
  assert.ok(!decodeURIComponent(page.url()).includes("风向"), "检索原文不进入地址栏")
  await button(page, "移除搜索：风向").click()
  await totals(page, 4)
  await openFilters(page)
  await button(drawer, "章节").click()
  await button(drawer, "确定筛选").click()
  await totals(page, 1)
  await page.getByRole("link", { name: "前往章节" }).waitFor()
  await openFilters(page)
  await button(drawer, "重置筛选").click()
  assert.equal(query(page).get("type"), "chapter")
  await button(drawer, "确定筛选").click()
  await totals(page, 4)
  assert.equal(query(page).get("book"), id)
  await button(page, "移除书籍：" + title).click()
  await totals(page, 5)
  await chooseBook(page, longTitle)
  await totals(page, 1)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button(page, "清除筛选").click()
  await totals(page, 5)
  assert.equal(query(page).get("group"), "chapter")
}

async function checkBook(page, id) {
  await page.goto("/books/" + id)
  await page.getByRole("tab", { name: "划线与收藏" }).click()
  const panel = page.getByRole("tabpanel").filter({ has: page.locator(".iread-book__reading-entries") })
  await panel.getByRole("combobox", { name: "类型", exact: true }).selectOption("note")
  await panel.getByRole("combobox", { name: "颜色", exact: true }).selectOption("green")
  await panel.getByRole("combobox", { name: "分组", exact: true }).selectOption("chapter")
  await panel.getByText(note, { exact: true }).waitFor()
  const ready = page.waitForEvent("download")
  await button(panel, "导出 Markdown").click()
  assert.ok((await readFile(await (await ready).path(), "utf8")).includes(note))
  await panel.getByRole("link", { name: "回到原文" }).click()
  await page.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()[0]?.overlayer?.element?.querySelector("[data-iread-highlight] rect"))
}

async function verifyPagination(api, page) {
  const id = await uploadFixture(base, api, "pdf", pdfFixture(false, 103))
  const path = "/api/v1/books/" + id
  const fileVersion = (await api.get(path)).payload.data.fileVersion
  for (let n = 1; n <= 103; n++) {
    const response = await api.put(path + "/annotations", {
      fileVersion, quote: "第 " + n + " 页观测表", field: "highlighted", color: n <= 101 ? "blue" : "green", value: true,
      locatorType: "pdf-page", locatorPayload: { locatorVersion: 1, page: n, pageOffset: 0 },
      rects: [{ page: n, left: 40, bottom: 680, right: 140, top: 710 }],
    })
    assert.equal(response.status, 200)
  }
  await load(page)
  await totals(page, 108)
  await load(page, "/excerpts?book=" + id + "&color=blue")
  await totals(page, 101)
  await button(page, "加载更多").click()
  await totals(page, 101, 101)
  await button(page, "加载更多").waitFor({ state: "hidden" })
  const text = await download(page)
  assert.equal(text.match(/^## /gm).length, 101)
  assert.ok(!text.includes("第 102 页"))
  console.log("PASS 108 条全库、101 条筛选、100/101 分页与导出")
}

async function checkLandscape(page) {
  const drawer = await openFilters(page)
  await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
  const bounds = await drawer.boundingBox()
  assert.ok(bounds.y >= -1 && bounds.y + bounds.height <= page.viewportSize().height + 1, JSON.stringify(bounds))
  await button(drawer, "收藏").click()
  await button(drawer, "确定筛选").click()
  await totals(page, 2)
  await button(page, "清除筛选").click()
  await totals(page, 5)
  await button(page, "导出").click()
  await menuItem(page, "导出模板设置").click()
  await button(page, "完成").click()
}

try {
  const seed = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(seed.request, base.origin)
  await ensureAdmin(api, base.origin)
  const options = { locale: "zh-CN", storageState: await seed.storageState(), baseURL: base.origin, serviceWorkers: "block" }
  const mobile = await browser.newContext({ ...options, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  await mobile.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  const phone = await mobile.newPage()
  const desktop = await browser.newPage({ ...options, viewport: { width: 1366, height: 820 } })
  const errors = []
  for (const page of [phone, desktop]) {
    page.setDefaultTimeout(7200)
    page.on("pageerror", e => errors.push(e.message))
  }
  await load(phone)
  await phone.getByText("暂无书摘", { exact: true }).waitFor()
  assert.ok(await button(phone, "导出").isDisabled())
  console.log("空库 390px 工具栏高度", await layout(phone, 390, 844))
  await shot(phone, "empty")
  await markBook(desktop, api, longTitle, false)
  const id = await markBook(desktop, api, title, true)
  const counts = (await api.get("/api/v1/reading-entries?view=all")).payload.data.counts
  assert.deepEqual(counts, { total: 5, highlighted: 4, saved: 2, notes: 1 })
  await load(phone)
  await totals(phone, 5)
  await shot(phone, "mobile")
  await button(phone, "导出").tap()
  await menuItem(phone, "导出模板设置").waitFor()
  await shot(phone, "export")
  await phone.keyboard.press("Escape")
  await checkFilters(phone, id)
  console.log("PASS 交叠计数、分组、筛选草稿与删除条件、书籍检索、模板与导出授权")
  await load(desktop)
  await totals(desktop, 5)
  console.log("桌面高度", await layout(desktop, 1366, 820))
  await shot(desktop, "desktop")
  await button(desktop, "筛选").focus()
  await desktop.keyboard.press("Enter")
  await filter(desktop).waitFor()
  await desktop.keyboard.press("Escape")
  await desktop.waitForFunction(() => document.activeElement?.textContent === "筛选")
  await button(desktop, "导出").focus()
  await desktop.keyboard.press("Enter")
  await menuItem(desktop, "导出 Markdown").waitFor()
  await desktop.keyboard.press("Escape")
  await desktop.waitForFunction(() => document.activeElement?.textContent === "导出")
  await checkBook(desktop, id)
  await load(phone)
  for (const [w, h] of [[320, 568], [390, 844], [568, 320], [844, 390]]) {
    console.log(w, h, await layout(phone, w, h))
    if (w > h) await checkLandscape(phone)
  }
  await phone.setViewportSize({ width: 320, height: 568 })
  await checkBook(phone, id)
  console.log("PASS PWA 横竖屏、键盘回焦和桌面/手机详情控件、深链回原文")
  await verifyPagination(api, desktop)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
