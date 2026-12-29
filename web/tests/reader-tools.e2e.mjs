import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { chromium, firefox, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_TOOLS_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_TOOLS_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await ({ chromium, firefox, webkit })[process.env.IREAD_BROWSER ?? "chromium"].launch()
const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 390, height: 844 }, hasTouch: true })
const page = await context.newPage()
const setup = await browser.newContext({ baseURL: base.origin })
const api = new AuthedApi(setup.request, base.origin)
const click = name => page.getByRole("button", { name, exact: true }).click()
page.setDefaultTimeout(10000)
const errors = []
page.on("pageerror", error => errors.push(error.message))

async function comic() {
  const image = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 240
    canvas.height = 320
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, 240, 320)
    ctx.fillStyle = "#224694"
    ctx.fillRect(30, 36, 180, 248)
    return canvas.toDataURL().split(",")[1]
  }), "base64")
  const strip = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 240
    canvas.height = 1800
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, 240, 1800)
    ctx.fillStyle = "#234695"
    ctx.fillRect(30, 144, 180, 1420)
    ctx.fillStyle = "#d94943"
    ctx.fillRect(30, 720, 180, 60)
    return canvas.toDataURL().split(",")[1]
  }), "base64")
  const data = zipReaderFixture(Array.from({length: 5}, (_, i) => [i + "-" + randomUUID() + ".png", i === 1 ? strip : image]))
  const id = await uploadFixture(base, api, "cbz", data)
  await page.goto("/read/" + id)
  const selector = '.iread-comic-reader[data-mode="webtoon"] .iread-comic-reader__image'
  const loaded = trimmed => page.waitForFunction(({selector, trimmed}) => {
    const items = Array.from(document.querySelectorAll(selector))
    return items.length >= 2 && items.slice(0, 2).every(n => n.naturalWidth && !!n.style.clipPath === trimmed)
  }, {selector, trimmed})
  await page.locator(".iread-comic-reader__image").first().waitFor()
  await click("阅读设置")
  await page.locator("#reader-setting-comic-mode").click()
  await page.getByRole("option", {name:"条漫 · 无缝"}).click()
  const saved = page.waitForResponse(r => r.url().includes("/reader-overrides") && r.request().method() === "PUT" &&
    r.request().postData()?.includes('"trimMargins":true') && r.ok())
  await page.locator("#reader-setting-comic-trimMargins").click()
  await saved
  await loaded(true)
  await page.reload()
  await loaded(true)
  const gap = await page.locator(selector).evaluateAll(nodes => {
    const [one,two] = nodes.slice(0,2).map(n => n.parentElement.getBoundingClientRect())
    return Math.abs(one.bottom - two.top)
  })
  assert.ok(gap <= 1, "Unexpected gap " + gap)
  const savedAnchor = page.waitForResponse(r => {
    if (!r.url().endsWith("/progress") || r.request().method() !== "PUT" || !r.ok()) return false
    const locator = r.request().postDataJSON()?.locatorPayload
    return locator?.page === 2 && locator?.mode === "webtoon" && Math.abs(locator.pageOffset - 0.4) < 0.002
  })
  const stripSelector = '.iread-comic-reader[data-mode="webtoon"] img[alt="第 2 页"]'
  await page.locator(stripSelector).evaluate(image => {
    const root = image.closest(".iread-comic-reader")
    const rect = image.getBoundingClientRect()
    root.scrollTop += rect.top + rect.height * 0.4 - root.getBoundingClientRect().top
  })
  await savedAnchor
  const verifyAnchor = trimmed => page.waitForFunction(({stripSelector, trimmed}) => {
    const image = document.querySelector(stripSelector)
    if (!image || !image.naturalHeight || !!image.style.clipPath !== trimmed) return false
    const root = image.closest(".iread-comic-reader")
    const rect = image.getBoundingClientRect()
    return root.dataset.currentPage === "2" && Math.abs(rect.top + rect.height * 0.4 - root.getBoundingClientRect().top) < 3
  },{stripSelector,trimmed})
  await page.reload()
  await verifyAnchor(true)
  await click("阅读设置")
  await page.locator("#reader-setting-comic-trimMargins").click()
  await verifyAnchor(false)
  assert.ok((await (await context.request.get("/api/v1/books/" + id + "/download")).body()).equals(data))
  await page.goto("/books/" + id)
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await context.setOffline(true)
  await page.goto("/read/" + id + "?offline=1")
  await verifyAnchor(false)
  await context.setOffline(false)
  console.log("PASS 窄屏连续条漫、零页距、白边裁剪、原图 40% 位置重开、还原、原件不变及离线重开")
}

async function bookmarks() {
  const id = await uploadFixture(base, api, "pdf", Buffer.concat([pdfFixture(), Buffer.from("\n%" + randomUUID())]))
  const path = "/api/v1/books/" + id
  const fileVersion = (await api.get(path)).payload.data.fileVersion
  const list = async () => (await api.get(path + "/bookmarks?fileVersion=" + fileVersion)).payload.data
  for (const number of [1, 3]) {
    const result = await api.post(path + "/bookmarks", {
      schemaVersion: 1, fileVersion, clientMutationId: randomUUID(), label: "页码 " + number,
      format:"pdf", locatorType:"pdf-page",
      locatorPayload:{locatorVersion:1, page:number, pageOffset:0, relativeViewport:null, view:null},
    })
    assert.ok(result.status < 300, result.payload.error?.message)
  }
  await page.goto("/read/" + id)
  const text = page.locator('.iread-pdf__page[data-pdf-page="1"] .textLayer span').first()
  await text.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node)
    document.getSelection().removeAllRanges()
    document.getSelection().addRange(range)
    document.dispatchEvent(new Event("selectionchange"))
  })
  await click("高亮")
  const highlight = page.locator("rect[data-iread-highlight]").first()
  await highlight.waitFor()
  assert.equal((await api.get(path + "/annotations")).payload.data.items[0].highlighted,true)
  await page.reload()
  await highlight.waitFor()
  console.log("PASS PDF 选段高亮保存和重新打开复现")
  await click("目录与书签")
  await page.getByRole("tab", { name:"书签" }).click()
  await click("管理与导出书签")
  await page.waitForFunction(() => document.activeElement?.textContent === "返回书签列表")
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => document.activeElement?.textContent.includes("管理与导出书签"))
  await page.keyboard.press("Enter")
  await page.getByLabel("选择书签 页码 1").check()
  await page.getByLabel("书签新名称").fill("页首")
  await click("重命名书签")
  await page.getByLabel("选择书签 页首").waitFor()
  await click("选择本页")
  await page.getByLabel("书签分类名称").fill("章节")
  await click("设置分类")
  await page.getByText("已处理 2 条书签。").waitFor()
  await page.getByLabel("筛选书签分类").selectOption("c:章节")
  await page.getByLabel("搜索书签").fill("页首")
  await page.getByText(/匹配 1 条/).waitFor()
  const download = page.waitForEvent("download")
  await click("导出匹配书签 JSON")
  const {items} = JSON.parse(await readFile(await (await download).path(), "utf8"))
  assert.equal(items.length, 1)
  assert.equal(items[0].category,"章节")
  assert.equal(items[0].locatorPayload.page,1)
  await page.getByLabel("搜索书签").fill("")
  await click("选择本页")
  await click("删除所选书签")
  await click("取消")
  const [mark] = await list()
  assert.equal((await list()).length, 2)
  const result = await api.post(path + "/bookmarks/batch", {action:"edit", category:"新分类", items:[{bookmarkId:mark.bookmarkId,revision:mark.revision}]})
  assert.equal(result.status, 200)
  await click("删除所选书签")
  await click("确认删除书签")
  await page.getByText(/书签已更新/).waitFor()
  assert.equal((await list()).length, 2)
  await click("选择本页")
  await click("删除所选书签")
  await click("确认删除书签")
  await page.getByText("没有匹配的书签。").waitFor()
  assert.equal((await list()).length, 0)
  console.log("PASS 书签重命名、批量分类、筛选、检索、导出、取消删除、冲突回滚和批量删除")
}

async function chapters() {
  const id = await uploadFixture(base, api, "epub", buildReaderEpub({title: "章节记录 " + Date.now()}))
  const path = "/api/v1/books/" + id + "/chapter-favorites"
  await page.goto("/read/" + id)
  await page.waitForFunction(() => !!document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.getElementById("p0"))
  await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    const range = doc.createRange()
    range.selectNodeContents(doc.getElementById("p0"))
    doc.getSelection().removeAllRanges()
    doc.getSelection().addRange(range)
    doc.dispatchEvent(new Event("selectionchange"))
  })
  const marked = page.waitForResponse(r => r.url().endsWith("/annotations") && r.request().method() === "PUT" && r.ok())
  await click("高亮")
  await marked
  assert.equal((await api.get("/api/v1/books/" + id + "/annotations")).payload.data.items[0].highlighted,true)
  console.log("PASS EPUB 选段高亮保存")
  const list = async () => (await api.get(path + "?view=all")).payload.data.items
  await page.goto("/books/" + id)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  for (const choice of ["初始", "本机", "服务器"]) {
    await context.setOffline(true)
    await page.goto("/read/" + id + "?offline=1")
    await page.waitForFunction(() => !!document.querySelector("foliate-view")?.renderer?.getContents()[0]?.doc.body)
    await click("目录与书签")
    await page.getByRole("tab", {name:"目录",exact:true}).click()
    await click((choice === "初始" ? "添加" : "编辑") + "章节笔记 第1章")
    await page.locator("textarea").fill("离线 " + choice)
    await click("保存笔记")
    await page.locator("textarea").waitFor({state:"hidden"})
    if (choice === "初始") {
      await click("收藏章节 第2章")
      await page.getByRole("button", {name:"取消收藏章节 第2章"}).waitFor()
    }
    await context.setOffline(false)
    await page.goto("/library?downloaded=1")
    await page.getByText("下载预算、巡检与清理").click()
    assert.ok(await page.getByRole("checkbox", {name:/有待同步修改/}).isDisabled())
    if (choice !== "初始") {
      const record = (await list()).find(item => item.note)
      assert.equal((await api.requestJson("PUT", path + "/" + record.id, {data:{note:"远端 " + choice}})).status,200)
    } else assert.equal((await list()).length,0)
    await click("同步书签与标注")
    if (choice !== "初始") {
      await page.getByText(/章节记录冲突/).waitFor()
      await click(choice === "本机" ? "保留本机章节记录" : "采用服务器章节记录")
    }
    await page.getByText("书签与标注已同步。").waitFor()
    const records = await list()
    assert.equal(records.length,2)
    assert.equal(records.filter(item => item.saved).length,1)
    assert.equal(records.find(item => item.note).note,(choice === "服务器" ? "远端 " : "离线 ") + choice)
  }
  console.log("PASS 离线章节纯笔记与收藏、未决清理保护、联网写入、冲突保留两端选择")
}

try {
  await ensureAdmin(api, base.origin)
  await ensureAdmin(new AuthedApi(context.request, base.origin), base.origin)
  await comic()
  await bookmarks()
  await chapters()
  assert.deepEqual(errors, [])
} catch (error) {
  console.error(errors, (await page.locator("body").innerText()).slice(-620))
  throw error
} finally { await browser.close() }
