// IREAD_NATIVE_FIXTURES=$(node tests/native-books-fixtures.mjs) IREAD_NATIVE_E2E_URL=http://127.0.0.1:<isolated> node tests/native-books.e2e.mjs
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { chromium, firefox, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"

const base = new URL(process.env.IREAD_NATIVE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_NATIVE_FIXTURES && process.env.IREAD_NATIVE_E2E_URL && base.hostname === "127.0.0.1" &&
  !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance and generated Calibre fixtures")
const browser = await ({ chromium, firefox, webkit })[process.env.IREAD_BROWSER ?? "chromium"].launch()
const context = await browser.newContext({ baseURL: base.origin })
const page = await context.newPage()
const api = new AuthedApi(context.request, base.origin)
const click = name => page.getByRole("button", { name, exact: true }).first().click()
const errors = []
page.on("pageerror", error => errors.push(error.message))
page.setDefaultTimeout(15000)
async function readable() {
  await page.waitForFunction(() => !!document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.body)
}
async function lastChapter() {
  await page.waitForFunction(() => {
    const doc = document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc
    return doc?.body?.textContent.includes("航行编号08-0219") && [...doc.images].some(image => image.naturalWidth > 0)
  })
}
try {
  await ensureAdmin(api, base.origin)
  for (const format of ["mobi", "azw3", "fb2", "fb2.zip"]) {
    const original = join(process.env.IREAD_NATIVE_FIXTURES, "sample." + format)
    await page.goto("/library")
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    await click("上传图书")
    const picker = page.locator('input[type="file"]').first()
    const accept = (await picker.getAttribute("accept")).split(",")
    assert.ok(accept.includes("." + format))
    const uploaded = page.waitForResponse(r => r.url().endsWith("/content") && r.request().method() === "PUT")
    await picker.setInputFiles(original)
    assert.ok((await uploaded).ok())
    const item = page.locator(".iread-upload__item").filter({has:page.getByText("sample." + format,{exact:true})})
    const href = await item.getByRole("link",{name:"查看详情"}).getAttribute("href")
    assert.ok(href?.startsWith("/books/"))
    const id = href.split("/").at(-1)
    const path = "/api/v1/books/" + id
    for (let attempt = 0; attempt < 80; attempt++) {
      const detail = (await api.get(path)).payload.data
      assert.equal(detail.format, format)
      if (detail.status === "ready") break
      assert.notEqual(detail.status, "error")
      assert.ok(attempt < 79, "indexing timeout")
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    await page.goto("/library?format=" + format)
    await page.locator('a[href="/books/' + id + '"]').first().click()
    await page.getByRole("button", {name:/更多操作《/}).first().click()
    const download = page.waitForEvent("download")
    await page.getByText("下载原件",{exact:true}).first().click()
    assert.ok((await readFile(await (await download).path())).equals(await readFile(original)))
    // Calibre 部分格式额外生成独立的末尾目录或封面，定位真正的最后一章。
    const manifest = (await api.get(path + "/manifest")).payload.data
    let last = -1
    for (const [index, item] of manifest.formatData.spine.entries()) {
      const resource = await context.request.get(path + "/versions/" + manifest.fileVersion + "/resources/" + item.resourceId)
      if ((await resource.text()).includes("航行编号08-0219")) { last = index; break }
    }
    assert.notEqual(last,-1)
    const started = Date.now()
    await page.goto("/read/" + id)
    await readable()
    const elapsed = Date.now() - started
    await click("目录与书签")
    await page.getByRole("tab", {name:"目录",exact:true}).click()
    const entries = page.locator("button.iread-reader-toc__item")
    await entries.first().waitFor()
    const existing = (await api.get(path + "/progress")).payload.data
    const sync = existing?.locatorPayload.spineIndex === last ? Promise.resolve() :
      page.waitForResponse(r => r.url().endsWith(path + "/progress") && r.request().method() === "PUT" && r.ok() &&
        r.request().postDataJSON()?.locatorPayload.spineIndex === last)
    await entries.nth(last).click()
    await lastChapter()
    await sync
    await page.reload()
    await lastChapter()
    await page.goto("/books/" + id)
    await click("下载到本机")
    await page.getByText(/^已下载到本机 ·/).waitFor()
    await context.setOffline(true)
    await page.goto("/read/" + id + "?offline=1")
    await lastChapter()
    await context.setOffline(false)
    console.log("PASS",format,"上传、筛选、原件逐字节一致、图文、末章、重开与离线恢复；首次正文 DOM", elapsed, "ms")
  }
  // 只给本次原创样本的内存副本设置保护标记，检查服务端拒绝路径。
  const flagged = await readFile(join(process.env.IREAD_NATIVE_FIXTURES, "sample.mobi"))
  flagged.writeUInt16BE(2, flagged.readUInt32BE(78) + 12)
  await page.goto("/library")
  await click("上传图书")
  const blocked = page.waitForResponse(r => r.url().endsWith("/content") && r.request().method() === "PUT")
  await page.locator('input[type="file"]').first().setInputFiles({
    name:"flagged.mobi", mimeType:"application/octet-stream", buffer:flagged,
  })
  assert.equal((await blocked).status(), 422)
  await page.getByText(/受加密或 DRM 保护，已拒绝上传/).first().waitFor()
  console.log("PASS MOBI 保护标记拒绝及反馈")
  assert.deepEqual(errors, [])
} catch (error) {
  console.error(errors, (await page.locator("body").innerText()).slice(-450))
  throw error
} finally { await browser.close() }
