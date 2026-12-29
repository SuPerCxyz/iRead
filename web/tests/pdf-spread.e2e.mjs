import assert from "node:assert/strict"
import { chromium, firefox, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_SPREAD_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_SPREAD_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await ({ chromium, firefox, webkit })[process.env.IREAD_BROWSER ?? "chromium"].launch()
let page
try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 1360, height: 850 } })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await uploadFixture(base, api, "pdf", Buffer.concat([pdfFixture(false, 5), Buffer.from("\n%" + Date.now())]))
  page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto("/read/" + id + "?diagnostics=1")
  const ready = async pages => {
    await page.waitForFunction(numbers => {
      const nodes = [...document.querySelectorAll(".iread-pdf__page")]
      return nodes.length === numbers.length && nodes.every((node, i) => {
        const { left, right } = node.getBoundingClientRect()
        return Number(node.dataset.pdfPage) === numbers[i] && node.dataset.canvasReady && left >= 0 && right <= innerWidth
      })
    }, pages)
  }
  const layout = async mode => {
    await page.locator("[data-reader-pdf-layout]").click()
    await page.locator('.iread-pdf[data-layout="' + mode + '"]').waitFor()
  }
  const step = async (key, pages) => {
    await page.locator(".iread-pdf__viewport").focus()
    await page.keyboard.press(key)
    await ready(pages)
  }
  await ready([1])
  await page.getByText(/PDF 分段/).waitFor()
  await page.getByRole("button", { name: "关闭诊断" }).click()
  await layout("continuous")
  await layout("horizontal")
  await layout("double")
  await ready([1, 2])
  await step("ArrowRight", [3, 4])
  await step("ArrowRight", [5])
  await step("ArrowLeft", [3, 4])
  await step("ArrowLeft", [1, 2])
  const saved = page.waitForResponse(r => r.url().includes("/reader-overrides") && r.request().method() === "PUT" &&
    r.request().postData()?.includes('"book"') && r.ok())
  await layout("book")
  await ready([1])
  await step("ArrowRight", [2, 3])
  await step("ArrowRight", [4, 5])
  await step("ArrowLeft", [2, 3])
  await saved
  await page.goto("/read/" + id)
  await page.locator('.iread-pdf[data-layout="book"]').waitFor()
  assert.equal(await page.getByLabel("阅读性能诊断").count(), 0)
  console.log("PASS 5页 PDF 双页、末页单独、封面独立、键盘翻页、持久化布局与按需诊断")
} catch (error) {
  console.error(await page?.evaluate(() => ({ text: document.body.innerText.slice(0, 260), layout: document.querySelector(".iread-pdf")?.dataset.layout,
    pages: [...document.querySelectorAll(".iread-pdf__page")].map(n => [n.dataset.pdfPage, n.dataset.state, n.offsetLeft, n.offsetWidth]) })))
  throw error
} finally { await browser.close() }
