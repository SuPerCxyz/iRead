import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_READING_WORKFLOWS_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_READING_WORKFLOWS_URL && base.hostname === "127.0.0.1" &&
  !["8080", "8081"].includes(base.port), "Use a disposable loopback instance")
const browser = await chromium.launch()
const landscape = { width: 720, height: 320 }
try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: landscape, hasTouch: true })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const anon = await browser.newContext({ baseURL: base.origin, viewport: landscape })
  const login = await anon.newPage()
  login.setDefaultTimeout(6000)
  await login.goto("/")
  const password = login.locator('input[type="password"]').first()
  await password.focus()
  await login.keyboard.press("Tab")
  const submit = login.locator(".iread-auth__form button[type=submit]")
  await submit.scrollIntoViewIfNeeded()
  assert.ok(await submit.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return rect.bottom <= innerHeight && rect.top >= 0 && node.contains(document.elementFromPoint(rect.left + 10, rect.top + 10))
  }))
  await anon.close()
  console.log("PASS 720×320 未登录表单可聚焦，提交按钮可见且无遮挡")
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.setDefaultTimeout(7500)
  const button = name => page.getByRole("button", { name, exact: true })
  const pdf = await uploadFixture(base, api, "pdf", pdfFixture(false, 160))
  const path = "/api/v1/books/" + pdf
  const fileVersion = (await api.get(path)).payload.data.fileVersion
  for (let page = 1; page <= 160; page++) {
    const result = await api.put(path + "/annotations", {
      fileVersion, locatorType: "pdf-page", locatorPayload: { locatorVersion: 1, page, pageOffset: 0 },
      rects: [{ page, left: 40, bottom: 680, right: 140, top: 710 }],
      quote: "Actual PDF page " + page, field: "highlighted", value: true,
    })
    assert.equal(result.status, 200)
  }
  const reads = []
  page.on("request", request => {
    const url = new URL(request.url())
    if (url.pathname === path + "/annotations") reads.push(url.search)
  })
  await page.goto("/read/" + pdf)
  await page.locator("rect[data-iread-highlight]").first().waitFor()
  await page.keyboard.press("s")
  await page.getByText("键盘和触控操作", { exact: true }).click()
  await page.getByText(/轻点正文中央/).waitFor()
  assert.ok(reads.length > 0 && reads.length < 10 && reads.every(query => query.startsWith("?page=")), reads.join(" "))
  const pageCount = reads.length
  await page.getByRole("tab", { name: "标注" }).click()
  await button("加载更多标注").scrollIntoViewIfNeeded()
  const rows = page.locator("[data-reader-annotation]")
  const firstSize = await rows.count()
  assert.ok(firstSize > 0 && firstSize < 160 && reads.filter(query => !query).length === 1)
  await button("加载更多标注").click()
  await rows.nth(firstSize).waitFor()
  assert.ok(reads.filter(query => query.includes("before=")).length === 1)
  await page.keyboard.press("Escape")
  await page.getByRole("tab", { name: "标注" }).waitFor({ state: "hidden" })
  console.log("PASS 160 条真实标注，首屏页查询", pageCount, "次，手动分页", firstSize, "条，横屏 S/帮助/Esc")
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (this.name === "iread-offline-books-v1" && Array.isArray(stores) && stores.length === 2 &&
          stores.includes("books") && stores.includes("resources") && !mode && !window.retryCatalog) {
        throw new Error("synthetic offline catalog failure")
      }
      return transaction.call(this, stores, mode, options)
    }
  })
  await page.goto("/books/" + pdf)
  const offline = page.locator("[data-book-offline]")
  await offline.getByText(/无法读取本机下载状态/).waitFor()
  assert.equal(await offline.getByText("尚未下载到本机。").count(), 0)
  assert.equal(await button("下载到本机").count(), 0)
  await page.evaluate(() => { window.retryCatalog = true })
  await offline.getByRole("button", { name: "重试", exact: true }).click()
  await button("下载到本机").waitFor()
  console.log("PASS 模拟本机目录读取异常，未误报空库且重试恢复")
  const label = "LongSource".repeat(9)
  const result = await api.post("/api/v1/metadata-providers", {
    name: label, enabled: false, allowPrivate: true, priority: 10,
    baseUrl: "http://127.0.0.1:1/" + "segment".repeat(48),
  })
  assert.equal(result.status, 201)
  const device = await api.post("/api/v1/devices", { kind: "opds", name: "阅读器".repeat(31) })
  assert.equal(device.status, 201)
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto("/settings")
  const picker = page.locator(".iread-settings-picker select")
  await picker.waitFor()
  const choices = await picker.locator("option").evaluateAll(options => options.map(option => option.value))
  assert.equal(choices.length, 9)
  for (const value of choices) {
    await picker.selectOption(value)
    await page.locator(".iread-settings__panel").first().waitFor()
    if (value === "metadata") await page.getByText(label, { exact: true }).waitFor()
    if (value === "account") await page.getByText("阅读器".repeat(31), { exact: true }).waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), value)
  }
  await page.setViewportSize({ width: 1366, height: 820 })
  const groupLink = page.getByRole("navigation", { name: "设置分组" }).getByRole("link", { name: "阅读默认" })
  await groupLink.focus()
  await page.keyboard.press("Enter")
  await page.getByRole("slider", { name: "行高" }).waitFor()
  assert.ok(await page.evaluate(() => {
    const control = document.querySelector('[data-setting-path="reflow.fontSize"] .iread-reader-settings__control')
    const label = document.querySelector('[data-setting-path="reflow.fontSize"] .iread-reader-settings__field-head')
    return control.getBoundingClientRect().left >= label.getBoundingClientRect().right
  }))
  console.log("PASS 320px 九组设置、长元数据源与设备名无页面横溢；1366px 键盘切换与说明左控件右")
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
