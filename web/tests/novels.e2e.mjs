import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"

// 真实隔离服务与手动来源。仅追更场景模拟在线标志、计时与站点返回，禁止访问外站。
const base = new URL(process.env.IREAD_NOVEL_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port),
  "Use a disposable empty loopback instance")
const browser = await chromium.launch()
const button = (p, name) => p.getByRole("button", { name, exact: true })
const root = "/api/v1/novels"
const body = ".iread-novel-reader__body"
const sample = { schemaVersion: 1, url: "https://ixdzs8.com/read/121/", title: "自主小说", partial: true,
  chapters: [{ title: "晨曦", url: "https://ixdzs8.com/read/121/p1.html" }] }
const text = Array.from({ length: 100 }, (_, i) => "第" + i + "棵树下，有一个人正听着海风，等待远方的来信。").join("\n")
const story = (url, chapter, title = "潮汐来信") => ({ schemaVersion: 1, url, title, author: "无名",
  chapters: Array.from({ length: 66 }, (_, i) => ({ url: chapter(i + 1), title: title + " 第" + (i + 1) + "章",
    text: i < 3 ? text : "归航。" })) })

async function importFile(page, book, add = false) {
  if (add) await button(page, "添加书源").click()
  await button(page, "导入文件").click()
  await page.getByLabel("小说 JSON 文件").setInputFiles({
    name: "book.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(book)),
  })
  await button(page, "预览").click()
  await button(page, add ? "确认添加" : "加入书架").click()
  if (add) await page.locator(".iread-novel-source a[href=\"" + book.url + "\"]").waitFor()
  else await page.waitForURL(/\/novels\/[^/]+$/)
}

async function toolbar(page, name) {
  if (await page.locator('[data-toolbars="hidden"]').count()) await page.locator(body).tap()
  await page.getByRole(name === "返回小说详情" ? "link" : "button", { name, exact: true }).click()
}

async function removeBook(page) {
  page.once("dialog", dialog => dialog.accept())
  await button(page, "删除小说").click()
  await page.waitForURL("**/novels")
}

async function newDevice(storageState, mobile = false) {
  const page = await browser.newPage({ baseURL: base.origin, storageState, serviceWorkers: "block",
    viewport: mobile ? { width: 382, height: 827 } : { width: 1340, height: 880 }, isMobile: mobile, hasTouch: mobile })
  page.setDefaultTimeout(6500)
  if (mobile) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  await page.route(url => url.origin !== base.origin, route => route.abort())
  return page
}

async function readAndMark(page) {
  await toolbar(page, "阅读设置")
  const size = page.locator("#novel-fontSize").getByRole("slider")
  await size.press("ArrowRight")
  const target = await size.getAttribute("aria-valuenow")
  await page.getByLabel("文本替换").fill("海风=>海浪")
  await page.getByLabel("简繁转换").selectOption("t")
  await button(page, "保存设置").click()
  await page.locator(body + " [data-line]").first().getByText(/樹下.*海浪/).waitFor()
  assert.equal(await page.locator(body).getAttribute("data-size"), target)
  await toolbar(page, "书签与标注")
  await button(page, "添加书签").click()
  await page.getByText(/书签 · 章内/).waitFor()
  await page.getByLabel("笔记内容").fill("码头的灯")
  await button(page, "保存笔记").click()
  await page.getByText("码头的灯", { exact: true }).waitFor()
  await button(page, "关闭面板").click()
  await page.locator(body + " [data-line]").first().evaluate(el => {
    window.getSelection().selectAllChildren(el)
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
  })
  await button(page, "划线与笔记").click()
  await button(page, "划线").click()
  await page.getByText(/划线 · 章内/).waitFor()
  await button(page, "关闭面板").click()
}

async function scroll(page, ratio) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.locator(body).evaluate((el, value) => { el.scrollTop = (el.scrollHeight - el.clientHeight) * value }, ratio)
}

async function offline(page, api, url, current, ratio, chooseLocal) {
  const old = (await current()).progress
  await page.context().setOffline(true)
  await scroll(page, ratio)
  await button(page, "重试同步").waitFor()
  const localKey = "iread.novel-progress.v1." + url.split("/").at(-1)
  const pending = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), localKey)
  assert.equal(pending.anchor, "")
  assert.ok(Math.abs(pending.offset - ratio) < 0.02)
  const update = await api.put(url + "/progress", {
    chapterId: old.chapterId, sourceId: old.sourceId, offset: .21, anchor: "", baseRevision: old.revision,
  })
  assert.equal(update.status, 200)
  await page.context().setOffline(false)
  await button(page, chooseLocal ? "保留本机位置" : "使用服务器位置").click()
  await page.waitForFunction(key => !localStorage.getItem(key), localKey)
  assert.ok(Math.abs((await current()).progress.offset - (chooseLocal ? ratio : .21)) < .02)
}

async function verifyTimer(page, url, novel) {
  // 不把测试书源真正变为联网源。只向此页提供合成在线标志。
  const online = { ...novel, sources: novel.sources.map(s => ({ ...s, manual: false })) }
  let checks = 0
  await page.route("**" + url, route => route.fulfill({ json: { data: online } }))
  await page.route("**" + url + "/refresh", route => {
    assert.equal(route.request().postDataJSON().sourceId, novel.sourceId)
    checks++
    return route.fulfill({ json: { data: online } })
  })
  await page.clock.install()
  await page.reload()
  const auto = page.getByRole("switch", { name: "自动追更" })
  await button(page, "刷新目录").first().waitFor()
  assert.equal(await auto.isChecked(), false)
  await page.clock.fastForward(1801000)
  assert.equal(checks, 0)
  await auto.click()
  await page.locator('[role="switch"][aria-checked="true"]').waitFor()
  await page.clock.fastForward(1801000)
  await page.getByText(/目录已自动检查/).waitFor()
  assert.equal(checks, 1)
  await auto.click()
  await page.locator('[role="switch"][aria-checked="false"]').waitFor()
  await page.clock.fastForward(1801000)
  assert.equal(checks, 1)
}

try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const state = await context.storageState()
  const page = await newDevice(state)
  const read = async url => {
    const { status, payload } = await api.get(url)
    assert.equal(status, 200)
    return payload.data
  }
  await page.goto("/novels")
  const json = process.env.IREAD_NOVEL_SAMPLE ? JSON.parse(readFileSync(process.env.IREAD_NOVEL_SAMPLE, "utf8")) : sample
  await importFile(page, json)
  await button(page, "补录 晨曦").click()
  await page.getByLabel("章节正文").fill(text)
  await button(page, "保存正文").click()
  await page.getByText("已保存章节正文。").waitFor()
  await button(page, "晨曦").click()
  await page.locator(body + " [data-line]").first().waitFor()
  await toolbar(page, "返回小说详情")
  await removeBook(page)
  console.log("PASS 扩展格式预览、补录、读取和删除")
  const first = story("https://ixdzs8.com/read/555117/", n => "https://ixdzs8.com/read/555117/p" + n + ".html")
  const second = story("https://www.qimao.com/shuku/1879266/", n => "https://www.qimao.com/shuku/1879266-" + n + "/")
  const third = story("https://www.qidian.com/book/1010868264/", n => "https://www.qidian.com/chapter/1010868264/" + n + "/", "远方")
  await importFile(page, first)
  const path = new URL(page.url()).pathname
  const url = "/api/v1" + path
  const current = () => read(url)
  await importFile(page, second, true)
  await importFile(page, third, true)
  const book = await current()
  const active = book.sources.find(s => s.id === book.sourceId)
  const alternate = book.sources.find(s => s.site === "qimao")
  const list = async source => (await read(url + "/sources/" + source.id + "/chapters")).items
  const chapters = await list(active)
  assert.equal(chapters.length, 66)
  await page.locator(".iread-novel-source").filter({ hasText: "当前书源" }).getByText("查看目录").click()
  await page.getByLabel("目录页").selectOption({ value: "1" })
  await button(page, "潮汐来信 第66章").waitFor()
  await button(page, "倒序").click()
  await page.getByLabel("搜索章节").fill("第1章")
  await button(page, "潮汐来信 第1章").click()
  await page.locator(body + " [data-line]").first().waitFor()
  assert.equal((await current()).progress.chapterId, chapters[0].id)
  console.log("PASS 多来源、66 章目录检索、分页与倒序")
  await readAndMark(page)
  assert.equal((await read(url + "/annotations")).items.length, 3)
  const saved = (await read(url + "/preferences")).value
  assert.equal(saved.conversion, "t")
  assert.equal(saved.replacements, "海风=>海浪")
  await toolbar(page, "下一章")
  await page.locator(body + " h1").getByText("潮汐来信 第2章").waitFor()
  const save = page.waitForResponse(r => r.url().endsWith(url + "/progress") && r.status() === 200)
  await scroll(page, .43)
  await save
  const before = (await current()).progress
  assert.ok(before.anchor && Math.abs(before.offset - .43) < .02)
  console.log("PASS 排版替换、繁体字典、书签、笔记、划线及锚点")
  await page.close()

  const phone = await newDevice(state, true)
  await phone.goto(path)
  await phone.getByRole("link", { name: "继续阅读" }).click()
  await phone.locator(body + " h1").getByText("潮汐来信 第2章").waitFor()
  await phone.waitForFunction(selector => {
    const el = document.querySelector(selector)
    return Math.abs(el.scrollTop / (el.scrollHeight - el.clientHeight) - .43) < .02
  }, body)
  await toolbar(phone, "返回小说详情")
  const switchTo = name => button(phone.locator(".iread-novel-source").filter({ hasText: name }), "切换书源").click()
  const other = (await list(alternate))[1]
  const unavailable = "**" + url + "/chapters/" + other.id
  await phone.route(unavailable, route => route.fulfill({ status: 503,
    json: { error: { code: "novel_unavailable", message: "测试故障" } } }))
  await switchTo("七猫")
  await button(phone, "重试").waitFor()
  assert.deepEqual((await current()).progress, before)
  await phone.unroute(unavailable)
  await button(phone, "重试").click()
  await phone.locator(body + " h1").getByText("潮汐来信 第2章").waitFor()
  assert.equal((await current()).sourceId, alternate.id)
  await phone.waitForFunction(selector => document.querySelector(selector).scrollTop > 0, body)
  console.log("PASS 跨设备、503 保留原位、重试自动切源与正文定位")
  await offline(phone, api, url, current, .61, true)
  await offline(phone, api, url, current, .79, false)
  console.log("PASS 离线冲突保留本机、采用服务器")
  await toolbar(phone, "返回小说详情")
  await switchTo("起点")
  await phone.getByText(/无法准确匹配/).waitFor()
  assert.equal((await current()).sourceId, alternate.id)
  await button(phone, "远方 第3章").click()
  await phone.locator(body + " h1").getByText("远方 第3章").waitFor()
  await toolbar(phone, "返回小说详情")
  phone.once("dialog", dialog => dialog.accept())
  await button(phone, "清除缓存").click()
  await phone.getByText(/已清除可重新获取/).waitFor()
  const final = await current()
  assert.equal(final.sourceId, book.sources.find(s => s.site === "qidian").id)
  assert.equal((await read(url + "/chapters/" + final.progress.chapterId)).text, text)
  assert.equal((await read(url + "/annotations")).items.length, 3)
  console.log("PASS 不确定手选、清缓存保留手工内容与标注")
  await verifyTimer(phone, url, final)
  console.log("PASS 追更定时器启停（模拟在线源及时间）")
  await phone.close()
  const cleanup = await newDevice(state)
  await cleanup.goto(path)
  await removeBook(cleanup)
} finally {
  await browser.close()
}
