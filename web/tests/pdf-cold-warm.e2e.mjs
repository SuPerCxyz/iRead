import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_PDF_BENCH_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_PDF_BENCH_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin, serviceWorkers: "block" })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  // 与早期记录同字节数的独立样本，页字典集中、正文独立分散。不可用于推算原样本的节省比例。
  const pdf = pdfFixture(false, 1500, 78380, 118095845)
  assert.equal(pdf.length, 118095845)
  const id = await uploadFixture(base, api, "pdf", pdf)
  const path = "/api/v1/books/" + id
  const fileVersion = (await api.get(path + "/manifest")).payload.data.fileVersion
  const baseRevision = (await api.get(path + "/progress")).payload.data?.revision ?? "0"
  const result = await api.put(path + "/progress", {
    schemaVersion: 1, fileVersion, baseRevision, clientMutationId: randomUUID(), format: "pdf", locatorType: "pdf-page",
    locatorPayload: { locatorVersion: 1, page: 329, pageOffset: 0.1, relativeViewport: null, view: null },
    progressPercent: 100 * 328 / 1499,
  })
  assert.equal(result.status, 200)
  let cold
  for (const mode of ["cold", "warm"]) {
    const page = await context.newPage()
    page.setDefaultTimeout(45_000)
    const responses = []
    page.on("response", r => {
      if (r.url().includes(id) && r.request().method() === "GET" && r.headers()["content-type"]?.includes("application/pdf")) responses.push(r)
    })
    const start = Date.now()
    await page.goto("/read/" + id)
    const first = await page.waitForFunction(() => {
      const canvas = [...document.querySelectorAll("[data-pdf-page] canvas")].find(node => {
        const rect = node.getBoundingClientRect()
        return node.width > 100 && rect.top < innerHeight && rect.bottom > 0 &&
          node.getContext("2d").getImageData(0, 0, node.width, node.height).data.some((channel, i) => i % 4 === 3 && channel > 0)
      })
      return canvas?.closest("[data-pdf-page]")?.dataset.pdfPage
    })
    assert.equal(await first.jsonValue(), "329")
    const ms = Date.now() - start
    await page.waitForLoadState("networkidle")
    assert.ok(responses.every(r => r.status() === 206))
    const bytes = responses.reduce((sum, r) => sum + Number(r.headers()["content-length"]), 0)
    console.log(mode, { ms, requests: responses.length, bytes })
    assert.ok(bytes < pdf.length)
    if (mode === "cold") { assert.ok(bytes > 0); cold = bytes }
    else assert.ok(bytes < cold)
    await page.close()
  }
} finally {
  await browser.close()
}
