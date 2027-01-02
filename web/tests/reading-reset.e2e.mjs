import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_OFFLINE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_OFFLINE_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
let page
try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await uploadFixture(base, api, "pdf", Buffer.concat([pdfFixture(), Buffer.from("\n%" + randomUUID())]))
  const path = "/api/v1/books/" + id
  const data = async (suffix = "") => (await api.get(path + suffix)).payload.data
  const fileVersion = (await data()).fileVersion
  const progress = () => data("/progress")
  const save = async number => {
    const result = await api.put(path + "/progress", {
      schemaVersion: 1, fileVersion, baseRevision: (await progress())?.revision ?? "0", clientMutationId: randomUUID(),
      format: "pdf", locatorType: "pdf-page", progressPercent: (number - 1) * 50,
      locatorPayload: { locatorVersion: 1, page: number, pageOffset: 0, relativeViewport: null, view: null },
    })
    assert.equal(result.status, 200)
  }
  await save(2)
  assert.equal((await api.put(path + "/reading-coverage", { fileVersion, total: 3, ranges: [[1, 2]] })).status, 200)
  const now = Date.now()
  const session = await api.post("/api/v1/reading/sessions", {
    bookId: id, profile: "web", startedAt: new Date(now - 120_000).toISOString(), endedAt: new Date(now).toISOString(),
    durationSeconds: 120, pagesDelta: 2, runId: randomUUID(), startPage: 1, endPage: 3,
  })
  assert.ok(session.status < 300, session.payload.error?.message)
  page = await context.newPage()
  page.setDefaultTimeout(8500)
  const click = name => page.getByRole("button", { name, exact: true }).click()
  await page.goto("/books/" + id)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await page.getByText("按当前阅读速度，预计还需 1 分钟").waitFor()
  assert.equal((await api.put(path + "/completion", { manualFinished: true })).status, 200)
  await page.reload()
  await click("下载到本机")
  await page.getByText(/^已下载到本机 ·/).waitFor()
  // 删除隔离上下文中当前 PDF 的首个资源，检查失败修复不会替换目录记录。
  const pack = remove => page.evaluate(({ id, remove }) => new Promise((resolve, reject) => {
    const open = indexedDB.open("iread-offline-books-v1")
    open.onsuccess = () => {
      const tx = open.result.transaction(["books", "resources"], remove ? "readwrite" : "readonly")
      const read = tx.objectStore("books").get(id)
      read.onsuccess = () => {
        if (remove) tx.objectStore("resources").delete([read.result.id, "0"])
      }
      tx.oncomplete = () => { open.result.close(); resolve(read.result.id) }
      tx.onabort = () => reject(tx.error)
    }
  }), { id, remove })
  const prior = await pack(true)
  await page.goto("/library?downloaded=1")
  await page.getByText(/本机副本不完整/).waitFor()
  await context.route("**/content", route => route.fulfill({status: 503}), { times: 1 })
  await click("修复本机副本")
  await page.getByRole("button", { name: "重试", exact: true }).waitFor()
  assert.equal(await pack(false), prior)
  await click("重试")
  await page.getByRole("link", { name: "打开", exact: true }).waitFor()
  assert.notEqual(await pack(false), prior)
  await page.goto("/books/" + id)
  for (const name of ["清空阅读位置", "撤销位置变更", "标为未读", "撤销位置变更"]) {
    await click(name)
    await click("确认变更")
    const undo = name === "撤销位置变更"
    await page.getByText(undo ? "已恢复原来的阅读状态。" : "已更新阅读状态，历史记录保留。").waitFor()
    assert.equal((await progress())?.locatorPayload.page, undo ? 2 : undefined)
    assert.equal((await data()).manualFinished, name !== "标为未读")
  }
  await context.setOffline(true)
  await page.goto("/read/" + id + "?offline=1")
  const visible = number => page.waitForFunction(n => {
    const rect = document.querySelector('[data-pdf-page="' + n + '"] canvas')?.getBoundingClientRect()
    return rect && rect.top < innerHeight / 2 && rect.bottom > innerHeight / 2
  }, number)
  await visible(2)
  await page.evaluate(() => window.addEventListener("iread:offline-progress-queued", () => { window.progressQueued = true }))
  await page.keyboard.press("ArrowRight")
  await visible(3)
  await page.waitForFunction(() => window.progressQueued)
  await page.goto("/library?downloaded=1")
  await page.getByText(/本机 第 3 页/).waitFor()
  await save(1)
  let delays = 0
  await context.route("**/progress", async route => {
    if (route.request().method() === "PUT") {
      delays++
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    return route.continue()
  })
  await context.setOffline(false)
  await page.getByText(/本机 第 3 页 · 服务器 第 1 页/).waitFor()
  await click("保留本机位置")
  await page.getByText("没有待同步的离线进度。").waitFor()
  assert.equal((await progress()).locatorPayload.page, 3)
  for (const [start, target, choice] of [[3, 2, "保留本机位置"], [2, 1, "采用服务器清空状态"]]) {
    await context.setOffline(true)
    await page.goto("/read/" + id + "?offline=1")
    await visible(start)
    await page.evaluate(() => window.addEventListener("iread:offline-progress-queued", () => { window.progressQueued = true }))
    await page.keyboard.press("ArrowLeft")
    await visible(target)
    await page.waitForFunction(() => window.progressQueued)
    await page.goto("/library?downloaded=1")
    await page.getByText("本机 第 " + target + " 页", { exact: true }).waitFor()
    const { baseRevision } = await data("/reading-reset")
    const result = await api.post(path + "/reading-reset", { fileVersion, action: "reset", baseRevision })
    assert.equal(result.status, 200, result.payload.error?.message)
    await context.setOffline(false)
    await page.getByText(/服务器 无位置/).waitFor()
    await click(choice)
    await page.getByText("没有待同步的离线进度。").waitFor()
    assert.equal((await progress())?.locatorPayload.page, target === 1 ? undefined : target)
  }
  await context.setOffline(true)
  await page.goto("/read/" + id + "?offline=1")
  await visible(1)
  assert.ok(delays >= 5)
  console.log("PDF ETA, failed repair rollback, retry, reset, unread, undo, offline conflicts, delayed replay and remote clearing passed")
} catch (error) {
  console.error((await page?.locator("body").innerText())?.slice(0, 480))
  throw error
} finally { await browser.close() }
