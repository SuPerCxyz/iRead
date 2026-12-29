import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_OFFLINE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_OFFLINE_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
let page
try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  // 先提交较长的索引任务，再取消尚未完成的同一任务。不要直接修改任务存储。
  const data = Buffer.concat([pdfFixture(false, 5000, 1024), Buffer.from("\n%" + randomUUID())])
  const intent = await api.post("/api/v1/uploads", { clientUploadId: randomUUID(), fileName: "retry-" + randomUUID() + ".pdf", byteSize: data.length })
  assert.equal(intent.status, 201)
  const upload = await api.request.put("/api/v1/uploads/" + intent.payload.data.uploadId + "/content", {
    headers: { Origin: base.origin, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/octet-stream" }, data,
  })
  assert.ok(upload.ok())
  const id = (await upload.json()).data.bookId
  const task = (await api.get("/api/v1/tasks")).payload.data.items.find(item => item.bookId === id)
  assert.ok(task)
  const path = "/api/v1/tasks/" + task.taskId
  const cancel = await api.post(path + "/cancel", { baseRevision: task.revision })
  assert.ok(cancel.status < 300, cancel.payload.error?.message)
  page = await context.newPage()
  page.setDefaultTimeout(20000)
  await page.goto("/settings?group=tasks")
  const entry = page.getByRole("listitem").filter({ has: page.locator('a[href="/books/' + id + '"]') })
  await entry.getByText(/已取消 ·/).waitFor()
  const sent = page.waitForResponse(r => r.url().endsWith(path + "/retry"))
  await entry.getByRole("button", { name: "重试任务" }).click()
  assert.ok((await sent).ok())
  await entry.getByText(/成功 ·/).waitFor()
  const final = (await api.get(path)).payload.data
  assert.equal(final.state, "succeeded")
  assert.equal((await api.get("/api/v1/books/" + id)).payload.data.status, "ready")
  await entry.getByRole("link", { name: "查看图书" }).click()
  await page.getByText("已整理", { exact: true }).first().waitFor()
  console.log("Cancelled indexing, UI retry, completion and book detail passed", final.attempt)
} catch (error) {
  console.error((await page?.locator("body").innerText())?.slice(0, 500))
  throw error
} finally { await browser.close() }
