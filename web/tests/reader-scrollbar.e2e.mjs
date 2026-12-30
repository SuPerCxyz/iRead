import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"
import { swipe } from "./reader-touch-fixture.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port),
  "Use a disposable empty loopback instance")
const browser = await chromium.launch()
const settings = "/api/v1/settings/reader"
const bar = "[data-reader-scrollbar]"
const thumb = "[data-reader-scroll-thumb]"
const feedback = "[data-reader-scroll-feedback]"
const portrait = { width: 382, height: 827 }
const landscape = { width: 740, height: 360 }
async function edgeImage(context) {
  const page = await context.newPage()
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 512
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, 512, 512)
    ctx.fillStyle = "#00f"
    for (const x of [0, 496]) ctx.fillRect(x, 0, 16, 512)
    return canvas.toDataURL().split(",")[1]
  })
  await page.close()
  return Buffer.from(image, "base64")
}

// 直接读合成后的屏幕像素，避免把被父容器裁掉的图像边缘当作可见。
async function blueEdge(page, x, y) {
  const shot = await page.screenshot({ type: "png", scale: "css" })
  const rgb = await page.evaluate(async ({ bytes, x, y }) => {
    const blob = new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))])
    const image = await createImageBitmap(blob)
    const ctx = document.createElement("canvas").getContext("2d")
    ctx.drawImage(image, Math.round(x), Math.round(y), 1, 1, 0, 0, 1, 1)
    image.close()
    return [...ctx.getImageData(0, 0, 1, 1).data]
  }, { bytes: shot.toString("base64"), x, y })
  assert.ok(rgb[0] < 50 && rgb[1] < 50 && rgb[2] > 200, JSON.stringify({ x, y, rgb }))
}

async function checkZoomedPdf(api, options) {
  // 等长替换合成样本中的蓝色矩形，使可见色带横贯页面，不改变 PDF 对象偏移。
  const source = pdfFixture(false, 7).toString("latin1").replaceAll("40 550 200 80", "00 550 600 80")
  const id = await uploadFixture(base, api, "pdf", Buffer.from(source, "latin1"))
  const page = await browser.newPage({ ...options, viewport: portrait, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(6000)
  await page.goto("/read/" + id)
  const first = page.locator('[data-pdf-page="1"][data-canvas-ready] canvas')
  await first.waitFor()
  const begin = await first.boundingBox()
  assert.ok(begin.width > portrait.width * 2 && begin.x >= 20, JSON.stringify(begin))
  const row = begin.y + begin.height * .21
  await blueEdge(page, begin.x + 3, row)
  for (let i = 0; i < 5; i++) {
    await swipe(page, true)
    if (await page.locator(".iread-pdf__viewport").evaluate(el => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)) break
  }
  await page.waitForFunction(() => {
    const el = document.querySelector(".iread-pdf__viewport")
    return el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
  })
  const end = await first.boundingBox()
  assert.ok(end.x + end.width <= portrait.width - 20, JSON.stringify(end))
  await blueEdge(page, end.x + end.width - 3, row)
  console.log("放大 PDF 两端蓝边可见", begin.x, end.x + end.width)
  await page.close()
}

// 直接量正文，而非推断 CSS 变量。EPUB 的段落坐标相对于内层 iframe。
function measure(format) {
  const view = document.querySelector("foliate-view")
  const doc = view?.renderer.getContents()[0]?.doc
  const frame = doc?.defaultView.frameElement
  const surface = {
    epub: frame?.parentElement.parentElement,
    txt: document.scrollingElement,
    pdf: document.querySelector(".iread-pdf__viewport"),
    cbz: document.querySelector(".iread-comic-reader"),
  }[format]
  const node = doc ? doc.getElementById("p1") : document.querySelector({
    txt: "[data-document-window]",
    pdf: "[data-pdf-page] canvas",
    cbz: ".iread-comic-reader__image",
  }[format])
  const rect = node.getBoundingClientRect()
  const x = frame?.getBoundingClientRect().x ?? 0
  const glyphs = doc && [0, 1, 2].flatMap(i => {
    const range = doc.createRange()
    range.selectNodeContents(doc.getElementById("p" + i))
    return [...range.getClientRects()].map(line => x + line.right)
  })
  const edge = surface.getBoundingClientRect().right
  return {
    textRight: glyphs && Math.max(...glyphs),
    scrollEdge: edge, native: getComputedStyle(surface).scrollbarWidth,
    width: rect.width, left: rect.left + x, right: innerWidth - rect.right - x,
    position: surface.scrollTop / (surface.scrollHeight - surface.clientHeight),
    fontSize: doc && doc.defaultView.getComputedStyle(node).fontSize,
    color: doc && doc.defaultView.getComputedStyle(doc.body).backgroundColor,
  }
}

async function selectAndHighlight(page, api, path) {
  await page.locator('[data-toolbars="hidden"]').waitFor({state:"attached"})
  // 用浏览器 Range 构造选区，真实点按浮层并从服务端读回。
  const selected = await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    const para = doc.getElementById("p0")
    const range = doc.createRange()
    range.setStart(para.firstChild, 0)
    range.setEnd(para.firstChild, 10)
    doc.getSelection().removeAllRanges()
    doc.getSelection().addRange(range)
    doc.dispatchEvent(new Event("selectionchange"))
    return range.toString()
  })
  const saved = page.waitForResponse(r => r.url().endsWith("/annotations") && r.request().method() === "PUT" && r.ok())
  void saved.catch(() => {})
  await page.getByRole("button", { name: "高亮", exact: true }).tap()
  await saved
  const items = (await api.get(path + "/annotations")).payload.data.items
  assert.ok(items.some(item => item.highlighted && item.quote === selected))
  await page.touchscreen.tap(191, 580)
}

async function drag(page, cdp, format, insets) {
  const slider = page.locator(bar)
  await page.locator('[data-toolbars="hidden"]').waitFor({ state: "attached" })
  await page.locator(bar + '[aria-hidden="false"]').waitFor()
  const dormant = () => page.waitForFunction(selector => {
    const rail = document.querySelector(selector)
    return rail?.dataset.active === "false" && Number(getComputedStyle(rail).opacity) === 0
  }, bar)
  await dormant()
  const track = await slider.boundingBox()
  const before = await page.evaluate(measure, format)
  assert.ok(before.left >= insets.left && before.right >= insets.right, JSON.stringify(before))
  assert.ok(Math.abs(before.left - insets.left - (before.right - insets.right)) <= 2, JSON.stringify(before))
  const size = await page.locator(thumb).boundingBox()
  const normalFill = await page.locator(thumb).evaluate(el => getComputedStyle(el).fill)
  assert.ok(Number(await page.locator(thumb).getAttribute("rx")) > 0)
  assert.ok(track.width >= size.width + 8)
  const x = track.x + 3
  const y = size.y + size.height / 2
  await page.touchscreen.tap(Math.round(x), Math.round(track.y + track.height * .64))
  await page.locator(bar + '[data-active="true"]').waitFor()
  const awake = await page.evaluate(measure, format)
  assert.equal(awake.width, before.width)
  assert.ok(Math.abs(awake.position - before.position) < .001, "隐藏时轻触右侧不应跳位")
  assert.equal(await page.locator(feedback).count(), 0)
  const touch = (type, top) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints:
    type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y: top, id: 1 }] })
  await touch("touchStart", y)
  await page.locator(bar + '[data-active="true"][data-dragging="true"]').waitFor()
  await page.waitForFunction(({ thumb, width }) => {
    const node = document.querySelector(thumb)
    return node.getBoundingClientRect().width > width + 1 && !node.getAnimations().length
  }, { thumb, width: size.width })
  const held = await page.locator(thumb).boundingBox()
  assert.ok(page.viewportSize().width - before.right <= held.x + 1, "加粗时遮挡正文")
  if (format === "epub") {
    assert.ok(before.scrollEdge - before.textRight >= 3.5, JSON.stringify(before))
    assert.ok(held.x - before.textRight >= 3.5, JSON.stringify({ before, held }))
    assert.ok(before.left - insets.left >= track.width - 1, "正文应避开触摸区")
    assert.ok(held.x + held.width <= page.viewportSize().width - insets.right + 1)
    console.log("文字、滚动边缘、加粗滑块", before.textRight, before.scrollEdge, held.x)
  }
  assert.equal((await page.evaluate(measure, format)).width, before.width)
  const positions = []
  for (const ratio of [.2, .41]) {
    await touch("touchMove", track.y + track.height * ratio)
    await page.locator(feedback).waitFor()
    await page.waitForFunction(([selector, last]) => document.querySelector(selector)?.textContent !== last,
      [feedback, positions.at(-1)])
    const label = await page.locator(feedback).textContent()
    assert.equal(label, await slider.getAttribute("aria-valuenow") + "%")
    assert.notEqual(await page.locator(feedback).evaluate(el => getComputedStyle(el).fill),
      await page.locator(thumb).evaluate(el => getComputedStyle(el).fill))
    positions.push(label)
  }
  assert.notEqual(positions[0], positions[1])
  await touch("touchEnd")
  await page.locator(feedback).waitFor({ state: "hidden" })
  await dormant()
  const after = await page.evaluate(measure, format)
  assert.ok(after.position > before.position + .15, JSON.stringify({ before, after }))
  assert.equal(after.width, before.width)
  assert.equal(await page.getByRole("dialog").count(), 0)
  const moved = await page.locator(thumb).boundingBox()
  assert.equal(moved.width, size.width)
  await touch("touchStart", moved.y + moved.height / 2)
  await page.locator(feedback).waitFor()
  await touch("touchCancel")
  await page.locator(bar + '[data-dragging="false"]').waitFor()
  console.log(format, page.viewportSize(), before.left, before.right, size.width, held.width, positions)
  return { ...after, normalFill }
}

async function verify({ api, options, id, format, installed, rotated }) {
  const page = await browser.newPage({ ...options, viewport: rotated ? landscape : portrait, isMobile: true, hasTouch: true })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.setDefaultTimeout(6500)
  if (installed) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  const cdp = await page.context().newCDPSession(page)
  const insets = rotated ? { left: 26, right: 9 } : { left: 0, right: 0 }
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets })
  const path = "/api/v1/books/" + id
  const text = format === "txt"
  const ready = async () => {
    await page.locator(text ? "[data-document-window]" : "[data-reader-engine-ready]").first().waitFor()
    await page.locator(bar).waitFor({ state: "attached" })
    if (format === "pdf") await page.locator("[data-pdf-page] canvas").first().waitFor()
    if (format === "cbz") await page.locator(".iread-comic-reader__image").first().waitFor()
  }
  await page.goto(text ? "/books/" + id + "/preview" : "/read/" + id)
  await ready()
  if (format === "cbz") {
    const image = page.locator(".iread-comic-reader__image").first()
    await image.waitFor()
    const box = await image.boundingBox()
    await blueEdge(page, box.x + 4, box.y + box.height / 2)
    await blueEdge(page, box.x + box.width - 4, box.y + box.height / 2)
  }
  if (format === "epub" && installed && !rotated) await selectAndHighlight(page, api, path)
  const stored = page.waitForResponse(response => {
    if (!response.ok() || response.request().method() !== "PUT" ||
      !response.url().endsWith(text ? "/document-position" : "/progress")) return false
    const data = response.request().postDataJSON()
    return text ? data.position.line > 3 : data.progressPercent > 0
  }, { timeout: 18000 })
  void stored.catch(() => {}) // 若手势断言先失败，关闭浏览器时保留原始错误。
  const after = await drag(page, cdp, format, insets)
  await stored
  const snapshot = (await api.get(path + (text ? "/document-preview" : "/progress"))).payload.data
  assert.ok(text ? snapshot.position.line > 3 : snapshot.progressPercent > 0)
  if (format === "epub") {
    assert.equal(after.fontSize, installed ? "32px" : "18px")
    assert.equal(snapshot.locatorPayload.spineIndex, 0)
    assert.ok(Math.abs(snapshot.locatorPayload.chapterProgress - after.position) < .04)
  }
  await page.reload()
  await ready()
  const until = Date.now() + 4500
  let restored
  do {
    await page.evaluate(() => new Promise(r => requestAnimationFrame(r)))
    restored = await page.evaluate(measure, format)
  } while (restored.position < .1 && Date.now() < until)
  assert.ok(Math.abs(after.position - restored.position) < .08, JSON.stringify({ format, after, restored }))
  if (format === "epub" && !rotated) {
    await swipe(page)
    await page.locator(bar + '[data-active="true"]').waitFor()
    await page.locator('[data-toolbars="hidden"]').waitFor({ state: "attached" })
    await page.touchscreen.tap(191, 414)
    await page.locator('[data-toolbars="visible"]').waitFor({ state: "attached" })
    await page.getByRole("button", { name: "下一章", exact: true }).tap()
    await page.locator("[data-reader-compact-position]").filter({ hasText: "第2章" }).waitFor()
  }
  assert.deepEqual(errors, [])
  await page.close()
  return { color: after.color, fill: after.normalFill }
}

async function windowedText(api, options) {
  // 相同行号跨多个窗口时，必须通过分块和块内偏移恢复。
  const text = "潮水慢慢漫过了台阶，".repeat(4600)
  const id = await uploadFixture(base, api, "txt", Buffer.from(text))
  const page = await browser.newPage({ ...options, viewport: portrait, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(7500)
  const cdp = await page.context().newCDPSession(page)
  await page.goto("/books/" + id + "/preview")
  const rail = page.locator(bar + '[aria-hidden="false"]')
  const track = await rail.boundingBox()
  const chip = await page.locator(thumb).boundingBox()
  const touch = (type, ratio) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints:
    type === "touchEnd" ? [] : [{ x: track.x + 10, y: track.y + chip.height / 2 + ratio * (track.height - chip.height), id: 1 }] })
  const saved = page.waitForResponse(r => r.ok() && r.url().endsWith("/document-position") &&
    r.request().method() === "PUT" && r.request().postDataJSON().position.chunk >= 3)
  void saved.catch(() => {})
  const requested = []
  page.on("request", r => { if (r.url().includes("/document-preview?")) requested.push(r.url()) })
  await touch("touchStart", .3)
  for (const ratio of [.4, .5, .6]) await touch("touchMove", ratio)
  await page.locator(feedback).filter({ hasText: "60%" }).waitFor()
  // 首屏允许独立预取其相邻块，不应提前加载滑过的远端分块。
  assert.ok(requested.length <= 1 && requested.every(url => new URL(url).searchParams.get("chunk") === "1"),
    "拖动时不应逐块加载")
  await touch("touchEnd")
  await saved
  const read = (await api.get("/api/v1/books/" + id + "/document-preview")).payload.data.position
  assert.equal(read.line, 1)
  assert.ok(read.chunk >= 3)
  await page.reload()
  await page.locator('[data-document-window="' + read.chunk + '"]').waitFor()
  await page.waitForFunction(selector => Math.abs(Number(document.querySelector(selector)?.getAttribute("aria-valuenow")) - 60) <= 3, bar)
  console.log("单行跨块重开", read.chunk, await rail.getAttribute("aria-valuenow"))
  await page.close()
}

try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const options = { baseURL: base.origin, storageState: await setup.storageState(), serviceWorkers: "block" }
  const previous = (await api.get(settings)).payload.data
  let revision = previous.revision
  const colors = new Set()
  const fills = new Set()
  const images = await edgeImage(setup)
  const files = [
    ["txt", Buffer.from(Array.from({ length: 220 }, (_, i) => "第" + i + "行　小路尽头是一座灯塔。").join("\n\n"))],
    ["pdf", pdfFixture(false, 20)],
    ["cbz", zipReaderFixture(Array.from({ length: 22 }, (_, i) => [i + ".png", images]))],
  ]
  try {
    for (const installed of [false, true]) {
      const value = {
        reflow: { pagination: "scroll", horizontalMargin: 0, fontSize: installed ? 32 : 18, theme: installed ? "midnight" : "white" },
        pdf: { layoutMode: "continuous", zoomMode: "fit-width" }, comic: { mode: "continuous", fit: "width" },
      }
      const saved = await api.put(settings, { schemaVersion: 1, baseRevision: revision, value })
      assert.equal(saved.status, 200, JSON.stringify(saved.payload))
      revision = saved.payload.data.revision
      for (const rotated of [false, true]) {
        const id = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "岸边 " + installed + rotated + Date.now() }))
        const { color, fill } = await verify({ api, options, id, format: "epub", installed, rotated })
        colors.add(color)
        fills.add(fill)
        if (!installed && !rotated) {
          const desktop = await browser.newPage({ ...options, viewport: { width: 1440, height: 900 } })
          await desktop.goto("/read/" + id)
          await desktop.locator("[data-reader-engine-ready]").waitFor()
          assert.equal(await desktop.locator(bar).count(), 0)
          await desktop.close()
        }
      }
      assert.equal((await api.get(settings)).payload.data.value.reflow.horizontalMargin, 0)
    }
    assert.equal(colors.size, 2)
    assert.equal(fills.size, 2, "亮色和深色阅读主题下的滑块应选用不同颜色")
    for (const [format, fixture] of files) {
      const id = await uploadFixture(base, api, format, fixture)
      await verify({ api, options, id, format, installed: true, rotated: false })
    }
    await windowedText(api, options)
    const manual = await api.put(settings, { schemaVersion: 1, baseRevision: revision,
      value: { pdf: { layoutMode: "continuous", zoomMode: "manual", manualScale: 1.5 } } })
    assert.equal(manual.status, 200)
    revision = manual.payload.data.revision
    await checkZoomedPdf(api, options)
  } finally {
    const saved = await api.put(settings, { schemaVersion: 1, baseRevision: revision, value: previous.value ?? {} })
    assert.equal(saved.status, 200)
  }
} finally { await browser.close() }
