import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"

import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_OFFLINE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_OFFLINE_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const page = await context.newPage()
  page.setDefaultTimeout(18_000)
  page.on("pageerror", error => console.error(error.message))
  const pdfAssets = []
  context.on("request", request => {
    if (/\/(?:pdfjs\/|assets\/pdf[.-])/.test(request.url())) pdfAssets.push(request.url())
  })
  await page.goto("/")
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  assert.equal(pdfAssets.length, 0, "首装不下载 PDF 组件")
  const image = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))
  const books = new Map()
  for (const [kind, bytes] of [
    ["epub", buildReaderEpub()],
    ["cbz", zipReaderFixture([["1.png", image], ["2.png", image]])],
    ["cbr", readFileSync(new URL("../../server/internal/reader/comic/testdata/comic_rar5.rar", import.meta.url))],
    ["pdf", pdfFixture()],
  ]) {
    const id = await uploadFixture(base, api, kind, bytes)
    books.set(kind, id)
    await page.goto("/books/" + id)
    await page.getByRole("button", { name: "下载到本机", exact: true }).click()
    await page.getByText(/^已下载到本机 ·/).waitFor()
    if (kind !== "pdf") assert.equal(pdfAssets.length, 0)
  }
  const count = await page.evaluate(async () => (await (await caches.open("iread-reader-pdf")).keys()).length)
  assert.ok(count > 180, "PDF Worker、字体及字符映射资源落盘")
  console.log("PASS 首装无 PDF 组件，按书包准备离线资源，PDF 专属缓存条数", count)
  await page.close()
  await context.setOffline(true)
  for (const [kind, id] of books) {
    const offline = await context.newPage()
    offline.setDefaultTimeout(18_000)
    offline.on("pageerror", error => console.error(error.message))
    await offline.goto("/read/" + id + "?offline=1")
    try {
      if (kind === "pdf") await offline.waitForFunction(() => [...document.querySelectorAll("[data-pdf-page] canvas")].some(node => node.width && node.height))
      else if (kind === "epub") await offline.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.body.textContent.includes("这是可重复测试"))
      else await offline.waitForFunction(() => document.querySelector(".iread-comic-reader__image")?.naturalWidth > 0)
      console.log("PASS 离线冷启", kind)
    } catch (error) {
      console.error(kind, (await offline.locator("body").innerText()).slice(0, 250))
      throw error
    } finally {
      await offline.close()
    }
  }
} finally {
  await browser.close()
}
