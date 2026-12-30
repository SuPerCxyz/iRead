import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { chromium, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture, pdfFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_BOOK_DETAIL_BASE ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const options = { baseURL: base.origin, locale: "zh-CN", timezoneId: "Asia/Shanghai" }
const mobile = { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } }
const shot = async (page, name) => {
  const dir = process.env.IREAD_LAYOUT_SHOTS
  if (dir) await page.screenshot({ path: dir + "/" + name + ".jpg", quality: 95, animations: "disabled" })
}
const button = (scope, name) => scope.getByRole("button", { name, exact: true })
const list = page => page.locator(".iread-book__reading-log li")
const log = id => "/api/v1/books/" + id + "/reading-log?tz=Asia%2FShanghai"
const upload = "/api/v1/reading/sessions"

async function pwa(browser, storageState) {
  const page = await browser.newPage({ ...options, ...mobile, storageState })
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  page.setDefaultTimeout(8000)
  return page
}

async function wake(page) {
  if (await page.locator(".iread-reader-shell").getAttribute("data-toolbars") === "hidden") {
    const { width, height } = page.viewportSize()
    await page.touchscreen.tap(width / 2, height / 2)
  }
  await page.locator(".iread-reader-shell__back-button").waitFor()
}

async function read(page, id) {
  await page.goto("/read/" + id)
  await page.locator("[data-reader-engine-ready]").waitFor()
  await button(page, "按百分比跳转").waitFor()
}

async function seek(page, percent) {
  await wake(page)
  await button(page, "按百分比跳转").tap()
  const input = page.getByLabel("全书百分比")
  await input.fill(String(percent))
  await button(page, "跳转").tap()
  await input.waitFor({ state: "hidden" })
}

function sent(page, bookId) {
  return page.waitForResponse(response => response.url().endsWith(upload) &&
    response.status() === 201 && response.request().postDataJSON().bookId === bookId)
    .then(response => response.request().postDataJSON())
}

async function leave(page, id) {
  // 阅读计时器每秒采样，只结算满一秒的部分。
  const start = Date.now()
  await page.waitForFunction(t => Date.now() - t >= 2100, start)
  await wake(page)
  const event = sent(page, id)
  await page.locator(".iread-reader-shell__back-button").tap()
  await page.locator("[data-reader-engine-ready]").waitFor({ state: "detached" })
  return event
}

async function actualReading(page, api) {
  const pdf = await uploadFixture(base, api, "pdf", pdfFixture(false, 11))
  await page.goto("/books/" + pdf)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await button(page, "下载到本机").click()
  await page.getByText(/^已下载到本机 ·/).waitFor({ timeout: 30000 })
  await page.context().setOffline(true)
  await read(page, pdf + "?offline=1")
  await page.bringToFront()
  await page.waitForFunction(() => document.hasFocus() && !document.hidden && !navigator.onLine)
  await seek(page, 70)
  await page.locator('.iread-pdf[data-pdf-page="8"]').waitFor()
  // 等待真实 60 秒心跳。禁网时应只入原有本机队列，重连后补传同一条。
  const queue = "iread.reading-session-outbox.v1"
  const first = await (await page.waitForFunction(key =>
    JSON.parse(localStorage.getItem(key) ?? "[]")[0], queue, { timeout: 75000, polling: 500 })).jsonValue()
  assert.equal(first.bookId, pdf)
  assert.deepEqual([first.startPage, first.endPage], [1, 8])
  assert.ok(first.runId)
  await seek(page, 20)
  await page.locator('.iread-pdf[data-pdf-page="3"]').waitFor()
  await page.waitForFunction(t => Date.now() - t >= 2100, Date.now())
  await wake(page)
  await page.locator(".iread-reader-shell__back-button").tap()
  await page.locator("[data-reader-engine-ready]").waitFor({ state: "detached" })
  const end = await (await page.waitForFunction(key =>
    JSON.parse(localStorage.getItem(key) ?? "[]")[1], queue)).jsonValue()
  const resumed = sent(page, pdf)
  await page.context().setOffline(false)
  const body = await resumed
  for (const field of ["startedAt", "endedAt", "runId", "startPage", "endPage", "durationSeconds"]) {
    assert.equal(body[field], first[field])
  }
  await page.waitForFunction(key => !localStorage.getItem(key), queue)
  assert.equal(end.runId, first.runId)
  assert.deepEqual([end.startPage, end.endPage], [8, 3])
  const merged = (await api.get(log(pdf))).payload.data.items
  assert.equal(merged.length, 1)
  assert.deepEqual([merged[0].startPage, merged[0].endPage], [1, 3])
  assert.equal(merged[0].durationSeconds, end.durationSeconds + first.durationSeconds)
  await read(page, pdf)
  await page.locator('.iread-pdf[data-pdf-page="3"]').waitFor()
  await seek(page, 10)
  await page.locator('.iread-pdf[data-pdf-page="2"]').waitFor()
  const again = await leave(page, pdf)
  assert.notEqual(again.runId, first.runId)
  assert.deepEqual([again.startPage, again.endPage], [3, 2])
  await page.goto("/books/" + pdf + "?tab=log")
  const records = list(page)
  await records.nth(1).waitFor()
  assert.equal(await records.count(), 2)
  assert.match(await records.first().locator("strong").innerText(), /3\D+2/)
  assert.match(await records.last().locator("strong").innerText(), /1\D+3/)
  console.log("PASS PDF 离线真实心跳、补发和反向页码，不同打开独立成行")

  const image = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))
  const comic = await uploadFixture(base, api, "cbz", zipReaderFixture([1, 2, 3].map(n => [n + ".png", image])))
  await read(page, comic)
  await seek(page, 50)
  await page.locator('.iread-comic-reader[data-current-page="2"]').waitFor()
  const picture = await leave(page, comic)
  assert.deepEqual([picture.startPage, picture.endPage], [1, 2])
  const epub = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "云海纪行" }))
  await read(page, epub)
  await seek(page, 70)
  const text = await leave(page, epub)
  assert.ok(text.startPage >= 1 && text.endPage > text.startPage)
  for (const [id, report] of [[comic, picture], [epub, text]]) {
    const item = (await api.get(log(id))).payload.data.items[0]
    assert.deepEqual([item.startPage, item.endPage], [report.startPage, report.endPage])
    await page.goto("/books/" + id + "?tab=log")
    assert.deepEqual((await list(page).locator("strong").innerText()).match(/\d+/g).map(Number), [item.startPage, item.endPage])
  }
  const stats = (await api.get("/api/v1/reading/stats?range=week&tz=Asia%2FShanghai")).payload.data
  assert.ok(stats.totalSeconds >= merged[0].durationSeconds)
  await page.goto("/")
  await page.locator(`[data-home-weekly-seconds="${stats.totalSeconds}"]`).waitFor()
  console.log("PASS 漫画、EPUB 日志起止页", picture.startPage, picture.endPage, text.startPage, text.endPage, "首页周阅读秒数", stats.totalSeconds)
}

async function seed(api) {
  const id = await uploadFixture(base, api, "epub", buildReaderEpub({ title: "灯塔与潮汐" }))
  const today = new Date(Date.now() + 8 * 3600000)
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)
  const date = offset => new Date(midnight + offset * 86400000).toISOString().slice(0, 10)
  const instant = minutes => new Date(midnight + minutes * 60000 - 8 * 3600000).toISOString()
  const add = async (start, end, startPage, endPage, runId) => {
    const response = await api.post(upload, {
      bookId: id, profile: "mobile", runId, startPage, endPage, durationSeconds: 60 * (end - start),
      startedAt: instant(start), endedAt: instant(end),
    })
    assert.equal(response.status, 201)
    return response.payload.data.sessionId
  }
  const run = randomUUID()
  await add(-2250, -2240)
  await add(-165, -150, 11, 17, randomUUID())
  // 同一跨日阅读的第二段先抵达，重传和实际心跳顺序均不能改变阅读方向。
  const segment = await add(0, 1, 57, 34, run)
  await add(-1, 0, 82, 57, run)
  assert.equal(await add(0, 1, 57, 34, run), segment)
  await add(510, 520, 34, 52, randomUUID())
  await add(2010, 2030, 52, 68, randomUUID())
  return { id, from: date(-1), to: date(0) }
}

async function bounds(page, dialog) {
  await dialog.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
  })
  const layout = await dialog.evaluate(el => {
    const { bottom, top, left, right } = el.getBoundingClientRect()
    const h = el.querySelector("header").getBoundingClientRect()
    const f = el.querySelector("footer").getBoundingClientRect()
    return {
      contained: left >= -1 && right <= innerWidth + 1 && top >= -1 && Math.abs(bottom - innerHeight) < 2,
      pinned: h.top >= -1 && f.bottom <= innerHeight + 1 && f.top > h.bottom,
      fits: el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    }
  })
  assert.ok(layout.contained && layout.pinned && layout.fits, JSON.stringify({ size: page.viewportSize(), layout }))
}

async function calendar(page, { id, from, to }, name) {
  const records = list(page)
  const dialog = page.getByRole("dialog", { name: "选择日期范围" })
  const open = async () => {
    await page.getByRole("button", { name: /^日期范围/ }).click()
    await dialog.waitFor()
    await bounds(page, dialog)
  }
  const click = label => button(dialog, label).click()
  const close = async label => {
    await click(label)
    await dialog.waitFor({ state: "hidden" })
    assert.ok(await page.locator(".iread-log__filters").evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    ), "应用日期筛选后按钮和排序不得横向溢出")
  }
  const apply = async () => {
    await click("上个月")
    await click("上个月")
    await click(from)
    await click("下个月")
    await click(to)
  }
  await page.goto("/books/" + id + "?tab=log")
  await records.nth(4).waitFor()
  assert.equal(await records.count(), 5)
  assert.equal(await records.locator("h3").count(), 4)
  assert.equal(await records.locator("time").count(), 10)
  assert.deepEqual(await records.locator("strong").allTextContents(), [
    "第 52 → 68 页", "第 34 → 52 页", "第 82 → 34 页", "第 11 → 17 页", "—",
  ])
  assert.deepEqual(await records.nth(2).locator("time").allTextContents(), [from + " 23:59", "00:01"])
  await page.locator(".iread-log").scrollIntoViewIfNeeded()
  await shot(page, name + "-log")
  await open()
  await apply()
  await close("取消")
  assert.equal(await records.count(), 5)
  await open()
  await apply()
  await shot(page, name + "-calendar")
  await close("确认")
  await records.first().getByText("第 34 → 52 页").waitFor()
  assert.equal(await records.count(), 3)
  assert.deepEqual(await records.locator("h3").allTextContents(), [to, from])
  const order = page.getByLabel("排序", { exact: true })
  await order.selectOption("oldest")
  await records.first().getByText("第 11 → 17 页").waitFor()
  await open()
  await click("重置")
  await close("取消")
  assert.equal(await records.count(), 3)
  await open()
  await click("重置")
  await close("确认")
  await records.nth(4).waitFor()
  assert.equal(await records.first().locator("strong").innerText(), "—")
  assert.equal(await order.inputValue(), "oldest")
  await order.selectOption("newest")
  await records.first().getByText("第 52 → 68 页").waitFor()
  await open()
  await click("上个月")
  await click(to)
  await close("确认")
  await records.first().getByText("第 52 → 68 页").waitFor()
  assert.equal(await records.count(), 3)
  await open()
  await click("重置")
  await dialog.getByRole("button", { name: /^结束日期/ }).click()
  await click("上个月")
  await click(to)
  await close("确认")
  await records.first().getByText("第 34 → 52 页").waitFor()
  await records.nth(3).waitFor()
  assert.equal(await records.count(), 4)
  await open()
  await click("重置")
  await click("上个月")
  await click(to)
  await click("上个月")
  await click(from)
  assert.equal(await button(dialog, "确认").isDisabled(), true)
  await click("重置")
  await click("上个月")
  const emptyDate = to.slice(0, 8) + "15"
  await click(emptyDate)
  await click(emptyDate)
  await close("确认")
  await page.getByText("所选日期暂无阅读记录", { exact: true }).waitFor()
  await open()
  await click("重置")
  await close("确认")
  await records.nth(4).waitFor()
  if (name !== "desktop") {
    const client = name === "chromium" ? await page.context().newCDPSession(page) : null
    for (const [width, height] of [[320, 568], [740, 320]]) {
      await page.setViewportSize({ width, height })
      const bottom = height === 320 ? 21 : 34
      const side = height === 320 ? 44 : 0
      await client?.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom, left: side, right: side } })
      await open()
      if (client) {
        const box = await button(dialog, "确认").boundingBox()
        assert.ok(box.y + box.height <= height - bottom + 1 && box.x + box.width <= width - side + 1)
      }
      await apply()
      await bounds(page, dialog)
      await shot(page, name + "-" + width)
      await close("确认")
      await records.first().getByText("第 34 → 52 页").waitFor()
      assert.equal(await records.count(), 3)
      await open()
      await click("重置")
      await close("确认")
      await records.nth(4).waitFor()
    }
  }
  console.log("PASS", name, "日期分组、跨日、重传、跨月日历、取消、确认、重置及排序")
}

const engine = process.env.IREAD_BROWSER ?? "chromium"
assert.ok(["chromium", "webkit"].includes(engine))
const browser = await ({ chromium, webkit })[engine].launch()
try {
  const context = await browser.newContext(options)
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const auth = await context.storageState()
  if (!process.argv.includes("--calendar-only")) {
    const page = await pwa(browser, auth)
    await actualReading(page, api)
    await page.close()
  }
  const book = await seed(api)
  if (engine === "chromium") {
    const desktop = await context.newPage()
    desktop.setDefaultTimeout(8000)
    await calendar(desktop, book, "desktop")
    await desktop.close()
  }
  await calendar(await pwa(browser, auth), book, engine)
} finally {
  await browser.close()
}
