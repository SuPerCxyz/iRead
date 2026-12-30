import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { swipe } from "./reader-touch-fixture.mjs"

// 一次性测试库。仅模拟四类上游错误和原站网页，目录与补录走实际服务。
const base = new URL(process.env.IREAD_NOVEL_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const origin = "https://ixdzs8.com/read/121/"
const fixture = (path, value) => path ? JSON.parse(readFileSync(path, "utf8")) : value
const catalog = fixture(process.env.IREAD_NOVEL_CATALOG, {
  schemaVersion: 1, url: origin, title: "潮汐来信", partial: true,
  chapters: ["第一章 潮水", "第二章 归途"].map((title, i) => ({ title, url: origin + "p" + (i + 1) + ".html" })),
})
const [one, two] = catalog.chapters
const chapter = fixture(process.env.IREAD_NOVEL_CLIP, { ...catalog, url: one.url,
  chapters: [{ ...one, text: "远方的灯还亮着。\n\n海风吹过。\n***\n小船靠岸了。" }] })
const text = Array.from({ length: 128 }, (_, i) => "第" + i + "盏灯，照亮了回家的小路。").join("\n")
const browser = await chromium.launch()
try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  const options = { baseURL: base.origin, viewport: { width: 382, height: 827 },
    storageState: await setup.storageState(), isMobile: true, hasTouch: true, serviceWorkers: "block" }
  const page = await browser.newPage(options)
  page.setDefaultTimeout(6000)
  const button = name => page.getByRole("button", { name, exact: true })
  const input = page.getByLabel("小说 JSON 内容")
  const preview = async value => {
    await input.fill(JSON.stringify(value))
    await button("预览").click()
  }
  await page.context().route(url => url.origin !== base.origin, route =>
    route.fulfill({ contentType: "text/plain; charset=utf-8", body: "隔离原站" }))
  let fault
  let writes = 0
  let manualPreviews = 0
  let fetches = 0
  await page.route("**/api/v1/novels**", route => {
    const request = route.request()
    if (request.method() !== "POST") return route.continue()
    const body = request.postDataJSON()
    if (request.url().endsWith("/preview")) {
      if (body.manual) { manualPreviews++; return route.continue() }
      return route.fulfill({ status: fault[0], json: { error: { code: fault[1], message: "测试故障" } } })
    }
    if (request.url().includes("/chapters/") && !body.text) fetches++
    writes++
    return route.continue()
  })
  await page.goto("/novels")
  for (fault of [[403, "novel_restricted", "原站拒绝访问"], [429, "novel_busy", "请求过于频繁"],
    [502, "novel_unavailable", "书源暂不可用"], [403, "novel_verification", "原站需要人工验证"]]) {
    await page.getByLabel("小说链接").fill(origin)
    await button("预览").click()
    const alert = page.getByRole("alert").filter({ hasText: fault[2] })
    await alert.waitFor()
    const original = alert.getByRole("link", { name: "打开原站" })
    assert.equal(await original.getAttribute("href"), origin)
    if (fault[1] !== "novel_verification") continue
    const [popup] = await Promise.all([page.waitForEvent("popup"), original.click()])
    await popup.getByText("隔离原站").waitFor()
    assert.equal(popup.url(), origin)
    await popup.close()
    await page.bringToFront()
  }
  await button("辅助导入").click()
  await input.fill("{")
  await button("预览").click()
  await page.getByRole("alert").filter({ hasText: "无法读取 JSON" }).waitFor()
  await preview({ ...catalog, cookie: "synthetic" })
  await page.getByRole("alert").filter({ hasText: "含未识别字段" }).waitFor()
  assert.equal(manualPreviews, 0)
  await preview(catalog)
  await button("加入书架").waitFor()
  assert.equal(writes, 0)
  await button("加入书架").click()
  await page.waitForURL(/\/novels\/[^/]+$/)
  const path = "/api/v1" + new URL(page.url()).pathname
  const read = async (suffix = "") => (await api.get(path + suffix)).payload.data
  await button("添加书源").click()
  await button("粘贴 JSON").click()
  await preview(chapter)
  await button("确认添加").click()
  await page.locator(".iread-novel-directory li").filter({ hasText: one.title }).getByText("已保存").waitFor()
  const book = await read()
  assert.equal(book.sources.length, 1)
  const list = (await read("/sources/" + book.sourceId + "/chapters")).items
  assert.equal(list.length, 2)
  assert.equal((await read("/chapters/" + list[0].id)).text, chapter.chapters[0].text)
  await button("补录 " + two.title).click()
  await button("粘贴 JSON").click()
  await preview(chapter)
  await page.getByText(/与本章链接不一致/).waitFor()
  assert.equal(writes, 2)
  await preview({ ...catalog, url: two.url, chapters: [{ ...two, text }] })
  await button("保存正文").click()
  await page.getByText("已保存章节正文。").waitFor()
  assert.equal((await read("/chapters/" + list[1].id)).text, text)
  await button(two.title).click()
  await page.locator('[data-root-scroll="true"] p[data-line]').first().waitFor()
  const progress = page.waitForResponse(res => res.url().endsWith("/progress") && res.ok() &&
    res.request().postDataJSON().offset > 0)
  await swipe(page)
  await page.waitForFunction(() => window.scrollY > 150)
  await page.locator('[data-toolbars="hidden"]').waitFor()
  await page.touchscreen.tap(191, 414)
  await page.locator('[data-toolbars="visible"]').waitFor()
  await progress
  assert.ok((await read()).progress.offset > 0)
  await page.setViewportSize({ width: 382, height: 752 })
  await page.reload()
  await page.waitForFunction(() => window.scrollY > 100)
  const pwa = await browser.newPage(options)
  pwa.setDefaultTimeout(6000)
  await pwa.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  await pwa.goto(page.url())
  await pwa.waitForFunction(() => !window.scrollY && !document.querySelector("[data-root-scroll]") &&
    document.querySelector(".iread-novel-reader__body")?.scrollTop > 100)
  assert.equal(fetches, 0, "已保存章不应发起抓取")
  console.log("小说四类错误、原站、JSON 预览与同源合并、精确补录、缓存、移动触摸续读和独立窗口通过")
} finally { await browser.close() }
