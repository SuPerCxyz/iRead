import assert from "node:assert/strict"
import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_OFFLINE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_OFFLINE_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
let page
try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const title = "Offline " + Date.now()
  const id = await uploadFixture(base, api, "epub", buildReaderEpub({ title, translationSample: "Offline sample text" }))
  const path = "/api/v1/books/" + id
  const annotations = async () => (await api.get(path + "/annotations")).payload.data.items
  const version = (await api.get(path)).payload.data.fileVersion
  const bookmarkCount = async () => (await api.get(path + "/bookmarks?fileVersion=" + version)).payload.data.length
  page = await context.newPage()
  page.on("pageerror", error => console.error(error.message))
  page.setDefaultTimeout(12_000)
  const click = name => page.getByRole("button", { name, exact: true }).click()
  await page.goto("/books/" + id)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  async function open() {
    await context.setOffline(true)
    await page.goto("/read/" + id + "?offline=1")
    await page.waitForFunction(() => !!document.querySelector("foliate-view")?.renderer?.getContents()[0]?.doc.getElementById("translation-sample"))
  }
  async function select() {
    await page.evaluate(() => {
      const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
      const range = doc.createRange()
      range.selectNodeContents(doc.getElementById("translation-sample"))
      doc.getSelection().removeAllRanges()
      doc.getSelection().addRange(range)
      doc.dispatchEvent(new Event("selectionchange"))
    })
  }
  async function note(value, existing = false) {
    await select()
    await click(existing ? "编辑笔记" : "笔记")
    await page.locator("textarea").fill(value)
    await click("保存笔记")
    await page.getByText("已保存在本机，联网后可在已下载中同步。").waitFor()
  }
  async function openQueue() {
    await context.setOffline(false)
    await page.goto("/library?downloaded=1")
    await page.getByRole("button", { name: "同步书签与标注", exact: true }).first().waitFor()
  }
  const sync = async () => {
    await page.getByRole("listitem").filter({ hasText: title }).getByRole("button", { name: "同步书签与标注" }).click()
  }
  await open()
  await note("First offline note")
  await click("目录与书签")
  await page.getByRole("tab", { name: "书签" }).click()
  await click("添加当前位置书签")
  await page.getByText(/^书签已保存到本机/).waitFor()
  await openQueue()
  assert.equal((await annotations()).length, 0)
  assert.equal(await bookmarkCount(), 0)
  await sync()
  await page.getByText("书签与标注已同步。").waitFor()
  assert.equal(await bookmarkCount(), 1)
  const [saved] = await annotations()
  assert.equal(saved.note, "First offline note")
  console.log("PASS 断网新增 EPUB 书签与笔记，恢复网络后同步")
  for (const keep of [true, false]) {
    await open()
    await note("Local " + keep, true)
    await openQueue()
    const result = await api.requestJson("PUT", path + "/annotations/" + saved.id, { data: { note: "Remote " + keep } })
    assert.equal(result.status, 200)
    await sync()
    await page.getByText("服务器 · Remote " + keep).waitFor()
    await page.getByText("本机 · Local " + keep).waitFor()
    await click(keep ? "保留本机标注" : "采用服务器标注")
    await page.getByText("书签与标注已同步。").waitFor()
    assert.equal((await annotations())[0].note, (keep ? "Local " : "Remote ") + keep)
  }
  console.log("PASS 双端编辑冲突、选择保留本机及采用服务器")
  await page.goto("/excerpts")
  await page.getByLabel("搜索书摘内容").fill("Remote false")
  await page.getByText("Remote false", { exact: true }).first().waitFor()
  const download = page.waitForEvent("download")
  const exportItem = async name => {
    await click("导出")
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await exportItem("导出 Markdown")
  assert.equal(await (await download).failure(), null)
  console.log("PASS 书摘检索及 Markdown 导出")
  // 使用浏览器真实隔离文件系统，模拟原生文件选择器授权。
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle("fixture.md", { create: true })
  })
  await exportItem("保存到 Obsidian")
  await page.getByText(/^已写入选定的 Markdown/).waitFor()
  const content = await page.evaluate(async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle("fixture.md")
    return (await file.getFile()).text()
  })
  assert.ok(content.includes("Remote false"))
  if (process.env.IREAD_TEST_NOTES_STUB === "1") {
    const deliveries = []
    const stub = createServer(async (request, response) => {
      const data = []
      for await (const chunk of request) data.push(chunk)
      deliveries.push(JSON.parse(Buffer.concat(data).toString()))
      response.end(JSON.stringify({ code: 0, data: "note-fixture" }))
    })
    await new Promise((resolve, reject) => stub.on("error", reject).listen(29654, "127.0.0.1", resolve))
    try {
      await page.goto("/settings?group=privacy")
      await click("授权发送到思源")
      await page.getByRole("button", { name: "撤销思源授权" }).waitFor()
      await page.goto("/excerpts?book=" + id)
      await exportItem("发送到思源")
      await click("取消")
      assert.equal(deliveries.length, 0)
      await exportItem("发送到思源")
      await click("确认发送")
      await page.getByText("已发送到思源。").waitFor()
      assert.equal(deliveries.length, 1)
      assert.ok(deliveries[0].markdown.includes("Remote false"))
      assert.equal(deliveries[0].notebook, "fixture")
      await page.goto("/settings?group=privacy")
      await click("撤销思源授权")
      await page.getByRole("button", { name: "授权发送到思源" }).waitFor()
      console.log("PASS 思源本地模拟目标授权、取消、发送及撤销")
    } finally { stub.close() }
  }
  await open()
  await note("Retain these edits", true)
  await openQueue()
  await page.route("**/books/" + id + "/annotations", route => route.fulfill({
    status: 409, json: { error: { code: "file_version_conflict", message: "原件已更新" } },
  }))
  await sync()
  await page.getByText(/未决修改仍在本机/).waitFor()
  await page.getByText("无法同步时保留副本或放弃修改").click()
  const exportEdits = page.waitForEvent("download")
  await click("导出未决修改")
  const edits = JSON.parse(await readFile(await (await exportEdits).path(), "utf8"))
  assert.equal(edits.changed[0].local.note, "Retain these edits")
  await click("放弃修改并移除副本")
  await click("永久放弃并移除")
  await page.getByRole("listitem").filter({ hasText: title }).waitFor({ state: "detached" })
  console.log("PASS 失效版本未决笔记导出与明确放弃后移除")
} catch (error) {
  if (page) console.error((await page.locator("body").innerText()).slice(0, 480))
  throw error
} finally {
  await browser.close()
}
