import assert from "node:assert/strict"
import { createServer } from "node:http"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_METADATA_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_METADATA_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
const provider = createServer()
let page, api, providerId
const providers = "/api/v1/metadata/providers"
try {
  const context = await browser.newContext({ baseURL: base.origin })
  api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const before = (await api.get(providers)).payload.data
  assert.deepEqual(before.builtin, [], "Start isolated server with IREAD_METADATA_PROVIDERS=,")
  assert.ok(!before.providers.some(record => record.enabled))
  page = await context.newPage()
  page.setDefaultTimeout(7000)
  const image = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 100
    canvas.height = 140
    canvas.getContext("2d").fillRect(0, 0, 100, 140)
    return canvas.toDataURL().split(",")[1]
  }), "base64")
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve))
  const origin = "http://127.0.0.1:" + provider.address().port
  const calls = []
  const browserRequests = []
  page.on("request", r => { if (r.url().startsWith(origin)) browserRequests.push(r.url()) })
  provider.on("request", (request, response) => {
    calls.push(request.url)
    if (request.url.startsWith("/search?")) {
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end(JSON.stringify({ results: [{ title: "样本", publisher: "本地测试出版社", coverUrl: origin + "/cover.png" }] }))
    } else if (request.url === "/cover.png") {
      response.writeHead(200, { "Content-Type": "image/png" })
      response.end(image)
    } else { response.writeHead(404); response.end() }
  })
  const series = "fixture" + Date.now()
  const created = await api.post(providers, { name: series, baseUrl: origin, priority: 1, allowPrivate: true, enabled: true })
  assert.equal(created.status, 201, created.payload.error?.message)
  providerId = created.payload.data.id
  const ids = []
  const path = id => "/api/v1/books/" + id
  for (const index of [1, 2]) {
    const id = await uploadFixture(base, api, "pdf", Buffer.concat([pdfFixture(), Buffer.from("\n%" + series + index)]))
    ids.push(id)
    const result = await api.requestJson("PATCH", path(id) + "/metadata/manual", { data: { series, seriesIndex: index } })
    assert.equal(result.status, 200)
  }
  assert.equal((await api.put(path(ids[1]) + "/privacy", { private: true })).status, 200)
  const click = name => page.getByRole("button", { name, exact: true }).click()
  await page.goto("/library?series=" + series)
  await page.getByRole("link", { name: "管理系列" }).click()
  await click("选择已加载的 2 本")
  await click("联网补全书目和封面")
  assert.equal(calls.length, 0)
  await page.route("**/metadata/refresh", route => route.abort("failed"), { times: 1 })
  await click("确认处理")
  await page.getByText(/已保留失败或未处理的 1 本/).waitFor()
  await page.getByText(/私密书籍，已跳过/).waitFor()
  await page.getByText(/跳过 1 本，失败 1 本/).waitFor()
  await click("取消选择")
  await click("重选失败项")
  await page.getByText("已选 1 本", { exact: true }).waitFor()
  await click("联网补全书目和封面")
  await click("确认处理")
  await page.getByText(/处理结束/).waitFor()
  assert.equal(calls.filter(call => call.startsWith("/search?")).length, 1)
  const book = (await api.get(path(ids[0]))).payload.data
  assert.equal(book.metadata.publisher, "本地测试出版社")
  await page.goto("/books/" + ids[0])
  const more = page.getByRole("button", { name: /更多操作《/ }).first()
  const prompt = async () => {
    await more.click()
    await page.getByRole("menuitem", { name: "刷新元数据" }).click()
    await page.getByText(/书名 /).filter({ hasText: book.title }).first().waitFor()
  }
  await more.click()
  await page.getByRole("menuitem", { name: "手动编辑" }).click()
  const publisher = page.getByLabel("出版社", { exact: true })
  await publisher.fill("未发布的出版信息")
  await publisher.press("Escape")
  await page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click()
  assert.equal(await publisher.inputValue(), "未发布的出版信息")
  await click("还原表单")
  assert.equal(await publisher.inputValue(), book.metadata.publisher)
  await publisher.fill("不应保存")
  await click("取消")
  await click("放弃修改")
  await publisher.waitFor({ state: "detached" })
  assert.equal((await api.get(path(ids[0]))).payload.data.metadata.publisher, book.metadata.publisher)
  const previous = calls.length
  await prompt()
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("更多操作"))
  assert.equal(calls.length, previous)
  await page.route("**/cover-preview", route => route.abort("failed"), { times: 1 })
  await prompt()
  await click("确认联网查询")
  await page.getByRole("button", { name: "重试预览" }).waitFor()
  assert.ok(await page.getByRole("button", { name: "更换封面", exact: true }).isDisabled())
  const preview = page.waitForResponse(r => r.url().endsWith("/cover-preview"))
  await click("重试预览")
  const response = await preview
  assert.ok(response.ok(), response.ok() ? undefined : await response.text())
  assert.equal(response.headers()["content-type"], "image/jpeg")
  await page.waitForFunction(() => document.querySelector("img[alt='候选封面预览']")?.naturalWidth > 0)
  await click("更换封面")
  await page.getByText(/封面已更换/).waitFor()
  assert.deepEqual(browserRequests, [])
  assert.ok((await api.get("/api/v1/settings/privacy/activity")).payload.data.items.some(row =>
    row.action === "cover" && row.bookId === ids[0] && row.allowed))
  console.log("Batch metadata, privacy, keyboard focus, same-origin candidate preview and confirmed cover replacement passed")
} catch (error) {
  console.error((await page?.locator("body").innerText())?.slice(0, 640))
  throw error
} finally {
  if (providerId) await api.requestJson("DELETE", providers + "/" + providerId)
  provider.close()
  await browser.close()
}
