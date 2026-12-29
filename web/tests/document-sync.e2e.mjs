import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_DOCUMENT_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_DOCUMENT_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  async function device() {
    const context = await browser.newContext({ baseURL: base.origin })
    const api = new AuthedApi(context.request, base.origin)
    await ensureAdmin(api, base.origin)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    return { page, api }
  }
  const { page: first, api } = await device()
  const { page: second } = await device()
  const source = Buffer.from(Date.now() + "\n" + Array.from({ length: 500 }, (_, n) => "Line " + (n + 1)).join("\n"))
  const id = await uploadFixture(base, api, "txt", source)
  const path = "/books/" + id + "/preview"
  async function scroll(page, offset) {
    const result = page.waitForResponse(response => response.url().endsWith("/document-position") && response.request().method() === "PUT")
    await page.evaluate(y => window.scrollTo({ top: y, behavior: "instant" }), offset)
    return result
  }
  async function open(page) {
    await page.goto(path)
    await page.locator("[data-document-window]").first().waitFor()
  }
  await open(first)
  const initial = await scroll(first, 1220)
  assert.equal(initial.status(), 200)
  const { revision, position } = (await initial.json()).data
  assert.ok(position.line > 10)
  assert.equal((await api.get("/api/v1/books/" + id + "/document-preview")).payload.data.revision, revision)
  await open(second)
  await second.waitForFunction(() => window.scrollY > 900)
  const latest = await scroll(second, 2590)
  assert.equal(latest.status(), 200)
  assert.equal((await scroll(first, 510)).status(), 409)
  await first.getByRole("button", { name: "载入服务器位置" }).click()
  await first.waitForFunction(() => window.scrollY > 2200)
  await first.locator(".iread-document-sync").waitFor({ state: "hidden" })
  assert.equal((await scroll(first, 1460)).status(), 200)
  assert.equal((await scroll(second, 469)).status(), 409)
  const kept = second.waitForResponse(response => response.url().endsWith("/document-position") && response.ok())
  await second.getByRole("button", { name: "保留本机当前位置" }).click()
  assert.ok((await (await kept).json()).data.position.line < position.line)
  await first.goto("/books/" + id)
  await first.getByRole("button", { name: "清空阅读位置" }).click()
  await first.getByRole("button", { name: "确认变更" }).click()
  await first.getByText("已更新阅读状态，历史记录保留。").waitFor()
  assert.equal((await api.get("/api/v1/books/" + id + "/document-preview")).payload.data.position, null)
  assert.equal((await scroll(second, 1530)).status(), 409)
  await second.getByRole("button", { name: "载入服务器位置" }).click()
  await second.locator(".iread-document-sync").waitFor({ state: "hidden" })
  await second.waitForFunction(key => !JSON.parse(localStorage.getItem(key) || "null")?.pending, "iread:document-position:v1:" + id)
  console.log("PASS 文档远端清空位置后冲突选择载入服务器，不重放旧记录")
  console.log("PASS 两台设备续读、冲突保留本机与载入服务器、恢复后再次保存")
} finally {
  await browser.close()
}
