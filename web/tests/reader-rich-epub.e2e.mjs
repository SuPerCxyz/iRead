import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { richEpub, tideCode } from "./reader-rich-epub-fixture.mjs"

// 仅用于可丢弃的本机空实例。复制经过真实按钮，截获写入以免触及系统剪贴板。
const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const shots = process.env.IREAD_PANEL_SHOTS
const browser = await chromium.launch()
const reader = "/api/v1/settings/reader"
const appearance = "/api/v1/settings/appearance"
const button = (page, name) => page.getByRole("button", { name, exact: true })
const received = (page, endpoint) => page.waitForResponse(r => r.ok() && r.request().method() !== "GET" && new URL(r.url()).pathname.endsWith(endpoint))
const docReady = (page, selector) => page.waitForFunction(target =>
  document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.querySelector(target) != null, selector)

async function open(context, id) {
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async text => { window.__copied = text } },
  }))
  await page.goto("/read/" + id)
  await page.locator("[data-reader-engine-ready]").waitFor()
  await docReady(page, "h1")
  return page
}

async function clickInside(page, selector) {
  await docReady(page, selector)
  const point = await page.evaluate(target => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const rect = doc.querySelector(target).getClientRects()[0]
    return { x: rect.x + frame.x + rect.width / 2, y: rect.y + frame.y + rect.height / 2 }
  }, selector)
  assert.ok(point.x > 0 && point.x < page.viewportSize().width && point.y > 0 && point.y < page.viewportSize().height, JSON.stringify({ selector, point }))
  await page.mouse.click(point.x, point.y)
}

async function shot(page, name) {
  if (!shots) return
  await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0].doc.fonts.ready.then(() => true))
  await page.screenshot({ path: shots + "/" + name + ".png", animations: "disabled" })
}

async function verifyFirst(page) {
  await docReady(page, "[data-iread-note]")
  const details = await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    return {
      tips: Array.from(doc.querySelectorAll("[data-iread-callout]"), el => el.dataset.ireadCallout),
      markup: ["blockquote cite", "p code", "h2", "strong", "em", "hr", "ol li ul li", "sup a", "a[href*='chapter2']"]
        .filter(s => doc.querySelector(s)?.getClientRects().length),
      extra: performance.getEntriesByType("resource").filter(e => e.name.includes("epub-syntax")).length,
    }
  })
  assert.deepEqual(details.tips, ["tip", "note", "warning", "important", "danger", "example"])
  assert.equal(details.markup.length, 9)
  assert.equal(details.extra, 0)
}

async function verifyLinks(page) {
  await clickInside(page, "#ref")
  await button(page, "返回原处").waitFor()
  await page.waitForFunction(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const el = doc.getElementById("datum").getBoundingClientRect()
    return el.x + frame.x > 0 && el.x + frame.x < innerWidth && el.y + frame.y > 0 && el.y + frame.y < innerHeight
  })
  await button(page, "返回原处").click()
  await button(page, "返回原处").waitFor({ state: "hidden" })
  await clickInside(page, "a[href*='chapter2']")
  await docReady(page, "#code")
}

async function verifyCode(page) {
  await docReady(page, 'pre[data-iread-language="JavaScript"] button[data-iread-code-copy]')
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.getContents()[0].doc.defaultView.CSS.highlights.has("iread-keyword"))
  const info = await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    return {
      code: doc.getElementById("code").textContent,
      bands: Array.from(doc.querySelectorAll("tbody tr td:first-of-type"), td => doc.defaultView.getComputedStyle(td).backgroundColor),
      unknown: doc.getElementById("unknown").hasAttribute("data-iread-language") ||
        [...doc.defaultView.CSS.highlights.values()].some(h => [...h].some(r => doc.getElementById("unknown").contains(r.startContainer))),
      plain: doc.getElementById("plain").hasAttribute("data-iread-language"),
      buttons: doc.querySelectorAll("[data-iread-code-copy]").length,
      math: doc.querySelector("math msub")?.namespaceURI,
      lines: doc.getElementById("long").textContent.split("\n").length,
    }
  })
  assert.equal(info.code, tideCode)
  assert.equal(info.bands.length, 3)
  assert.notEqual(info.bands[0], info.bands[1])
  assert.equal(info.bands[0], info.bands[2])
  assert.equal(info.plain, false)
  assert.equal(info.buttons, 4)
  assert.equal(info.unknown, false)
  assert.equal(info.math, "http://www.w3.org/1998/Math/MathML")
  assert.equal(info.lines, 32)
  await clickInside(page, "#code button")
  await docReady(page, '#code button[aria-label="已复制"]')
  assert.equal(await page.evaluate(() => window.__copied), tideCode)
}

async function verifyMarks(page, api, id) {
  await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    const range = doc.createRange()
    range.setStart(doc.getElementById("sample").firstChild, 0)
    range.setEnd(doc.getElementById("sample").firstChild, 5)
    doc.getSelection().removeAllRanges()
    doc.getSelection().addRange(range)
    doc.dispatchEvent(new Event("selectionchange"))
  })
  const saved = received(page, "/annotations")
  await button(page, "绿色高亮").click()
  await saved
  const mark = (await api.get("/api/v1/books/" + id + "/annotations")).payload.data.items[0]
  assert.ok(mark.highlighted && mark.color === "green" && mark.quote === "清晨的海湾")
  assert.match(JSON.stringify(mark), /epubcfi/)
  await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0].doc.getSelection().removeAllRanges())
  await button(page, "绿色高亮").waitFor({ state: "hidden" })
  await button(page, "目录与书签").click()
  await page.getByRole("tab", { name: "书签" }).click()
  const added = received(page, "/bookmarks")
  await button(page, "添加当前位置书签").click()
  assert.match(JSON.stringify(await (await added).json()), /epubcfi/)
  await button(page, "关闭面板").click()
}

async function checkFragments(page) {
  const seen = new Set()
  for (let turn = 0; turn < 6; turn++) {
    const { visible, total, position } = await page.evaluate(() => {
      const view = document.querySelector("foliate-view")
      const doc = view.renderer.getContents()[0].doc
      const text = doc.querySelector("#long code").firstChild
      const host = view.getBoundingClientRect()
      const frame = doc.defaultView.frameElement.getBoundingClientRect()
      const range = doc.createRange()
      const visible = []
      for (let i = 0; i < text.length; i++) {
        if (!text.data[i].trim()) continue
        range.setStart(text, i)
        range.setEnd(text, i + 1)
        const rect = range.getBoundingClientRect()
        if (rect.width && rect.left + frame.x >= host.left - 1 && rect.right + frame.x <= host.right + 1 &&
          rect.top + frame.y >= host.top - 1 && rect.bottom + frame.y <= host.bottom + 1) visible.push(i)
      }
      return { visible, total: text.data.replace(/\s/g, "").length, position: view.renderer.page }
    })
    for (const i of visible) seen.add(i)
    if (seen.size === total) {
      assert.ok(turn >= 1)
      return
    }
    await button(page, "下一处").click()
    await page.waitForFunction(p => document.querySelector("foliate-view").renderer.page !== p, position)
  }
  assert.fail("分页后的代码字符未全部可见")
}

async function verifySearch(page) {
  await button(page, "搜索 EPUB 内容").click()
  const field = page.getByPlaceholder("输入关键词搜索全书")
  await field.fill("灯塔在海面上的倒影")
  await field.press("Enter")
  await page.locator("[data-reader-epub-search] button").filter({ hasText: "灯塔在海面上的倒影" }).first().click()
  await docReady(page, "figure figcaption")
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.getContents()[0].doc.querySelector("figure img")?.naturalWidth > 0)
  await shot(page, "figure")
}

async function setValue(api, path, value) {
  const previous = (await api.get(path)).payload.data
  const result = await api.put(path, { schemaVersion: 1, baseRevision: previous.revision, value })
  assert.equal(result.status, 200, path)
}

async function fixedLayout(context, api) {
  const bytes = richEpub({ fixed: true })
  const id = await uploadFixture(base, api, "epub", bytes)
  const page = await context.newPage()
  await page.goto("/read/" + id)
  await page.getByText(/固定布局 EPUB 暂不支持/).first().waitFor({ timeout: 8000 })
  const original = await context.request.get("/api/v1/books/" + id + "/download")
  assert.ok(original.ok())
  assert.ok(bytes.equals(await original.body()))
  await page.close()
}

async function compareModes(page, api, id) {
  await button(page, "阅读设置").click()
  await page.getByRole("tab", { name: "排版" }).click()
  for (const [mode, title] of [["original", "原书排版"], ["simple", "简约"], ["smart", "智能增强"]]) {
    await page.locator("#reader-setting-reflow-styleMode").click()
    const [done] = await Promise.all([
      received(page, "/reader-overrides"),
      page.getByRole("option", { name: title, exact: true }).click(),
    ])
    assert.equal(done.status(), 200)
    const record = (await api.get("/api/v1/books/" + id + "/reader-overrides?profile=web")).payload.data
    assert.equal(record.overrides.reflow.styleMode, mode)
    await page.waitForFunction(original => {
      const doc = document.querySelector("foliate-view").renderer.getContents()[0]?.doc
      return doc?.getElementById("code") && Boolean(doc.querySelector("#code [data-iread-code-copy]")) !== original
    }, mode === "original").catch(async error => {
      const current = await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0]?.doc.title)
      throw new Error(mode + " 模式未保留代码章节或控件显示异常 " + current, { cause: error })
    })
    assert.equal(await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0].doc.getElementById("code").textContent), tideCode)
  }
  await page.getByRole("tab", { name: "翻页", exact: true }).click()
  await page.locator("#reader-setting-reflow-columns").click()
  await Promise.all([
    received(page, "/reader-overrides"),
    page.getByRole("option", { name: "双栏（可用时）", exact: true }).click(),
  ])
  await button(page, "关闭面板").click()
  await page.waitForFunction(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0]?.doc
    return doc?.getElementById("code") &&
      parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).columnWidth) < innerWidth / 2
  })
  await shot(page, "columns")
}

async function verifyPalettes(api, context, id, previous) {
  const palettes = ["pearl", "mist", "rice", "sage", "ink", "wisteria", "rose", "oat", "celadon"]
  for (const [i, palette] of palettes.entries()) {
    const dark = i % 2 === 1
    await setValue(api, appearance, { ...previous, themeMode: dark ? "dark" : "light", darkPreset: palette, lightPreset: palette })
    const page = await open(context, id)
    await page.waitForFunction(([palette, dark]) => document.documentElement.dataset.palette === palette &&
      document.documentElement.classList.contains("dark") === dark, [palette, dark])
    await docReady(page, "[data-iread-callout]")
    const rgb = await page.evaluate(() => {
      const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
      return ["h1", "blockquote", "#sample", "code", "[data-iread-callout]"].map(sel =>
        doc.defaultView.getComputedStyle(doc.querySelector(sel)).color)
    })
    for (const color of rgb) {
      const [r, g, b] = color.match(/\d+/g).map(Number)
      assert.equal((r + g + b) / 3 > 127, dark, palette + " " + color)
    }
    if (palette === "mist") await shot(page, "dark")
    await page.close()
  }
}

async function verifyPhone(browser, api, options, id) {
  await setValue(api, reader, { reflow: { pagination: "scroll", fontSize: 18, horizontalMargin: 0 } })
  const context = await browser.newContext({ ...options, viewport: { width: 382, height: 827 }, isMobile: true, hasTouch: true })
  await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  const page = await open(context, id)
  await page.locator("[data-reader-scrollbar]").waitFor({ state: "attached" })
  await page.locator('[data-toolbars="hidden"]').waitFor()
  await shot(page, "pwa")
  await page.touchscreen.tap(186, 356)
  await button(page, "下一章").tap()
  await docReady(page, "#long button")
  const report = await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    return ["#long", "table"].map(sel => {
      const el = doc.querySelector(sel)
      el.scrollLeft = 80
      return { left: el.scrollLeft, width: el.clientWidth, full: el.scrollWidth, frame: doc.defaultView.innerWidth }
    })
  })
  assert.ok(report[0].left === 0 && report[0].full <= report[0].width + 1, JSON.stringify(report))
  assert.ok(report[1].left > 0 && report.every(item => item.width <= item.frame), JSON.stringify(report))
  const rail = page.locator('[data-reader-scrollbar][aria-hidden="false"]')
  await rail.waitFor()
  const track = await rail.boundingBox()
  const thumb = await page.locator("[data-reader-scroll-thumb]").boundingBox()
  const cdp = await context.newCDPSession(page)
  const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ x: track.x + 3, y, id: 1 }],
  })
  await touch("touchStart", thumb.y + thumb.height / 2)
  await touch("touchMove", track.y + track.height * 0.65)
  await page.locator("[data-reader-scroll-feedback]").waitFor()
  await touch("touchEnd")
  await cdp.detach()
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.getContents()[0].doc
    .defaultView.frameElement.parentElement.parentElement.scrollTop > 100)
  await context.close()
}

try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 1366, height: 930 }, serviceWorkers: "block" })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const options = { baseURL: base.origin, storageState: await context.storageState(), serviceWorkers: "block" }
  const id = await uploadFixture(base, api, "epub", richEpub())
  const previous = (await api.get(appearance)).payload.data.value
  const original = (await api.get(reader)).payload.data.value
  try {
    const page = await open(context, id)
    await verifyFirst(page)
    await shot(page, "smart")
    await verifyMarks(page, api, id)
    await verifyLinks(page)
    await shot(page, "code")
    await verifyCode(page)
    await compareModes(page, api, id)
    await checkFragments(page)
    const stored = page.waitForResponse(r => r.ok() && r.request().method() === "PUT" && r.url().endsWith("/progress") &&
      r.request().postDataJSON().locatorPayload?.spineIndex === 2)
    await verifySearch(page)
    await stored
    await page.reload()
    await docReady(page, "figure figcaption")
    await button(page, "目录与书签").click()
    await page.getByRole("tab", { name: "书签" }).click()
    await page.locator(".iread-reader-bookmarks__label").first().click()
    await docReady(page, "#sample")
    await page.waitForFunction(() => document.querySelector("foliate-view").renderer.getContents()[0]
      ?.overlayer.element.querySelector("[data-iread-highlight] rect") != null)
    await page.close()
    console.log("PASS 脚注、代码、三种排版、划线、书签和跨章检索")
    await fixedLayout(context, api)
    const another = await uploadFixture(base, api, "epub", richEpub({ title: "东岬潮汐记录" }))
    await verifyPalettes(api, context, another, previous)
    await setValue(api, appearance, previous)
    console.log("PASS 九主题、引文、提示、语义与按需加载")
    await verifyPhone(browser, api, options, another)
    console.log("PASS 固定版式边界、原件与 PWA 连续局部滚动")
  } finally {
    await setValue(api, appearance, previous)
    await setValue(api, reader, original ?? {})
  }
} finally {
  await browser.close()
}
