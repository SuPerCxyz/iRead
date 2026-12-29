import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_TEXT_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_TEXT_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin, serviceWorkers: "block" })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  await uploadFixture(base, api, "txt", Buffer.from(Array.from({ length: 10000 }, (_, i) =>
    i < 53 ? "TermExample" + i : "Long source line " + (i + 1)).join("\n")))
  await uploadFixture(base, api, "epub", buildReaderEpub())
  const pdf = pdfFixture(false, 1500, 8192)
  const pdfId = await uploadFixture(base, api, "pdf", pdf)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const button = name => page.getByRole("button", { name, exact: true })
  await page.goto("/library")
  await page.getByRole("link", { name: "搜索正文" }).click()
  await button("补建正文索引").click()
  await page.getByText(/已索引 [3-9]\d* 本/).waitFor()
  async function search(keyword) {
    await page.getByLabel("搜索正文", { exact: true }).filter({ visible: true }).last().fill(keyword)
    await button("搜索").click()
  }
  await search("TermExample")
  await button("加载更多结果").click()
  await page.getByText("TermExample52", { exact: true }).waitFor()
  assert.equal(await page.locator(".iread-text-search mark").count(), 53)
  await page.locator(".iread-text-search").getByRole("button", { name: "清除搜索" }).click()
  await page.waitForURL(url => !url.searchParams.has("q"))
  await page.locator(".iread-text-search mark").first().waitFor({ state: "detached" })
  await search("Long source line 9600")
  await page.getByRole("link", { name: /第 9600 行/ }).click()
  await page.waitForFunction(() => {
    const pre = Array.from(document.querySelectorAll("pre")).find(node => node.textContent.includes("Long source line 9600"))
    if (!pre?.firstChild) return false
    const start = pre.textContent.indexOf("Long source line 9600")
    if (start < 0) return false
    const range = new Range()
    range.setStart(pre.firstChild, start)
    range.setEnd(pre.firstChild, start + 8)
    const rect = range.getBoundingClientRect()
    return rect.bottom > 0 && rect.top < innerHeight / 2
  })
  console.log("PASS 50+3 结果翻页，万行 TXT 第 9600 行可见")
  await page.goBack()
  await search("第3章")
  await page.getByRole("link", { name: /第 3 章/ }).first().click()
  await page.waitForFunction(() => document.querySelector("foliate-view")?.lastLocation?.range?.startContainer?.ownerDocument?.title === "第3章")
  console.log("PASS EPUB 第 3 章跳转")
  await page.goBack()
  const responses = []
  page.on("response", response => {
    if (response.url().includes(pdfId) && response.request().method() === "GET" &&
      response.headers()["content-type"]?.includes("application/pdf")) responses.push(response)
  })
  await search("Actual PDF page 1478")
  await page.getByRole("link", { name: /第 1478 页/ }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page="1478"] canvas')].some(node => {
    const rect = node.getBoundingClientRect()
    return node.width > 100 && rect.top < innerHeight && rect.bottom > 0
  }))
  assert.ok(responses.length && responses.every(response => response.status() === 206))
  const downloaded = responses.reduce((sum, response) => sum + Number(response.headers()["content-length"]), 0)
  assert.ok(downloaded > 0 && downloaded < pdf.length)
  console.log("PASS 1500 页 PDF 跳转至 1478 页可见，206 请求数、传输字节、文件大小", responses.length, downloaded, pdf.length)
} finally {
  await browser.close()
}
