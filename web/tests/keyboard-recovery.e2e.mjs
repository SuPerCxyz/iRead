import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_INTERACTION_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_INTERACTION_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a clean loopback instance")
const browser = await chromium.launch()
let page
try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 360, height: 800 } })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await uploadFixture(base, api, "pdf", pdfFixture())
  page = await context.newPage()
  page.setDefaultTimeout(12000)
  const key = value => page.keyboard.press(value)
  const button = name => page.getByRole("button", { name, exact: true })
  const focused = element => element.evaluate(node => node === document.activeElement)
  async function navigateTo(element, command = "Tab") {
    await element.waitFor()
    for (let index = 0; index < 60; index++) {
      if (await focused(element)) return
      await key(command)
    }
    assert.fail("Keyboard did not reach " + element)
  }
  async function fits(label) {
    const width = await page.evaluate(() => document.documentElement.scrollWidth)
    assert.ok(width <= 360, label + " overflows at 360px: " + width)
  }
  const unavailable = route => route.fulfill({
    status: 503, json: { error: { code: "service_unavailable", message: "临时不可用" } },
  })
  await context.route("**/api/v1/reading-entries?*", unavailable, { times: 1 })
  await page.goto("/excerpts")
  await page.getByText("无法加载阅读记录").waitFor()
  await fits("Excerpt error")
  await navigateTo(button("重试"))
  await key("Enter")
  await page.getByText("暂无书摘", { exact: true }).waitFor()
  await navigateTo(page.getByLabel("搜索书摘内容"))
  await page.keyboard.type("absent")
  await page.getByText("未找到匹配的书摘").waitFor()
  await fits("No matching excerpts")
  console.log("PASS 书摘错误、Tab + Enter 重试、空书摘与无匹配状态")
  const tasks = /\/api\/v1\/tasks\??$/
  await context.route(tasks, unavailable)
  await page.goto("/settings?group=tasks")
  await page.getByText("无法读取任务列表").waitFor()
  await navigateTo(button("重试"))
  await context.unroute(tasks, unavailable)
  await key("Space")
  await page.getByText(/已完成 .* 次执行/).first().waitFor()
  await navigateTo(button("失败"))
  await key("Enter")
  await page.getByText("暂无符合条件的任务。").waitFor()
  assert.equal(await button("失败").getAttribute("aria-pressed"), "true")
  await fits("Task filters")
  console.log("PASS 任务错误、Space 重试、筛选空状态")
  await page.goto("/books/" + id)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await button("下载到本机").waitFor()
  const more = page.getByRole("button", { name: /更多操作《/ }).first()
  await navigateTo(more)
  await key("Enter")
  const refresh = page.getByRole("menuitem", { name: "刷新元数据" })
  await navigateTo(refresh, "ArrowDown")
  await key("Enter")
  await page.getByRole("alertdialog").waitFor()
  await page.waitForFunction(() => document.activeElement?.textContent === "取消")
  await navigateTo(button("确认联网查询"))
  await key("Shift+Tab")
  assert.ok(await focused(button("取消")))
  await key("Escape")
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("更多操作"))
  assert.ok(await focused(more))
  await fits("Book detail")
  assert.ok(!(await api.get("/api/v1/settings/privacy/activity")).payload.data.items.some(row => row.bookId === id))
  console.log("PASS 书籍操作菜单方向键、弹窗焦点与 Escape 恢复、无联网查询")
  const pending = Promise.withResolvers()
  const blocked = Promise.withResolvers()
  await context.route("**/content", async route => {
    blocked.resolve()
    await pending.promise
    await route.abort().catch(() => undefined)
  }, { times: 1 })
  try {
    await navigateTo(button("下载到本机"))
    await key("Enter")
    await page.getByRole("progressbar", { name: "离线下载进度" }).waitFor()
    let timer
    try {
      await Promise.race([blocked.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Missing content interceptor")), 12000)
      })])
    } finally { clearTimeout(timer) }
    await navigateTo(button("取消下载"))
    await key("Space")
  } finally { pending.resolve() }
  await page.getByText("已取消本次下载。").waitFor()
  await page.reload()
  await button("下载到本机").waitFor()
  assert.equal(await page.getByText(/已下载到本机 ·/).count(), 0)
  await navigateTo(button("下载到本机"))
  await key("Enter")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await page.goto("/library?downloaded=1")
  await page.getByRole("link", { name: "打开", exact: true }).waitFor()
  await fits("Downloaded books")
  console.log("PASS 离线下载取消后未发布残包、重开下载成功；360px 书摘、任务、详情、已下载无页面横滚")
} catch (error) {
  console.error((await page?.locator("body").innerText())?.slice(0, 500))
  throw error
} finally { await browser.close() }
