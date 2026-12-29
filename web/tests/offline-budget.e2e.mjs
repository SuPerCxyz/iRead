import assert from "node:assert/strict"
import { chromium, firefox, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_BUDGET_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_BUDGET_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await ({ chromium, firefox, webkit })[process.env.IREAD_BROWSER ?? "chromium"].launch()
const context = await browser.newContext({ baseURL: base.origin, viewport: {width: 360,height: 800} })
const page = await context.newPage()
page.setDefaultTimeout(12000)
const click = name => page.getByRole("button",{name,exact:true}).click()
const manage = async () => {
  await page.goto("/library?downloaded=1")
  await page.getByText("下载预算、巡检与清理").click()
}
async function budget(amount) {
  await manage()
  await page.getByLabel("下载预算（MiB）").fill(String(amount))
  await click("保存下载预算")
  await page.getByText("已保存本机下载预算。").waitFor()
}
try {
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const pdf = pdfFixture(false,5,260000)
  const id = await uploadFixture(base,api,"pdf",pdf)
  const other = await uploadFixture(base,api,"pdf",pdfFixture(false,3,160000))
  await budget(1)
  await page.goto("/books/" + id)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const requests = []
  page.on("request", r => { if (r.url().endsWith("/content")) requests.push(r.url()) })
  await click("下载到本机")
  await page.getByText(/已超过本机下载预算/).waitFor()
  assert.equal(requests.length,0)
  await budget(2)
  await page.goto("/books/" + id)
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await budget(1)
  await page.getByText(/预算 .*超出/).waitFor()
  await click("检查本机副本")
  await page.getByText("已检查 1 本，0 本失效或不完整。").waitFor()
  // 仅改变这次定向检查所建上下文中第一个分段的长度，资源项数量保持不变。
  const damage = remove => page.evaluate(({id,remove}) => new Promise((resolve, reject) => {
    const open = indexedDB.open("iread-offline-books-v1")
    open.onsuccess = () => {
      const tx = open.result.transaction(["books","resources"],"readwrite")
      const read = tx.objectStore("books").get(id)
      read.onsuccess = () => {
        const key = [read.result.id,"0"]
        const resources = tx.objectStore("resources")
        if (remove) resources.delete(key)
        else resources.put({type:"application/pdf",bytes:new ArrayBuffer(1)}, key)
      }
      tx.oncomplete = () => { open.result.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }),{id,remove})
  await damage(false)
  await click("检查本机副本")
  await page.getByText(/已检查 1 本，1 本失效/).waitFor()
  await page.getByText(/本机副本不完整/).waitFor()
  await click("选择失效副本")
  await click("清理所选副本（1 本）")
  await click("取消")
  await budget(2)
  await click("修复本机副本")
  await page.getByRole("link",{name:"打开",exact:true}).waitFor()
  await click("检查本机副本")
  await page.getByText("已检查 1 本，0 本失效或不完整。").waitFor()
  await page.getByRole("checkbox").check()
  await click("清理所选副本（1 本）")
  await click("确认清理副本")
  await page.getByText("已清理 1 本。").waitFor()
  await page.getByText(/此浏览器还没有下载图书/).waitFor()
  assert.ok((await (await context.request.get("/api/v1/books/" + id + "/download")).body()).equals(pdf))
  console.log("PASS 下载预算预阻断、调低无自动清理、长度异常巡检、取消清理、修复与仅本机删除")
  await page.goto("/books/" + id)
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await damage(true)
  await budget(1)
  await page.goto("/books/" + other)
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  await manage()
  const bytes = await page.locator("[data-offline-pack-bytes]").evaluateAll(nodes => nodes.map(n => Number(n.dataset.offlinePackBytes)))
  assert.equal(bytes.length,2)
  assert.ok(bytes[0] + bytes[1] <= 2 ** 20)
  console.log("PASS 资源缺失时按现存字节计算目录占用、预检与最终发布预算")
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-620))
  throw error
} finally { await browser.close() }
