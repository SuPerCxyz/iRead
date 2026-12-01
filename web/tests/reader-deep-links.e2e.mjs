import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"

import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_DEEP_LINK_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_DEEP_LINK_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")

async function upload(api) {
  const book = buildReaderEpub({ title: "深链验收 EPUB" })
  const intent = await api.post("/api/v1/uploads", { clientUploadId: randomUUID(), fileName: "deep-link-sample.epub", byteSize: book.length })
  assert.equal(intent.status, 201)
  const uploadResponse = await api.request.put(`/api/v1/uploads/${intent.payload.data.uploadId}/content`, {
    headers: { Origin: base.origin, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/epub+zip" }, data: book,
  })
  assert.ok(uploadResponse.ok(), `Upload returned ${uploadResponse.status()}`)
  const created = (await uploadResponse.json()).data
  const id = created.bookId ?? created.duplicateOfBookId
  for (let attempt = 0; attempt < 100; attempt++) {
    const detail = (await api.get(`/api/v1/books/${id}`)).payload.data
    if (detail?.status === "ready") return id
    assert.notEqual(detail?.status, "error")
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail("EPUB indexing did not finish")
}

const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const book = await upload(api)
  const apiPath = `/api/v1/books/${book}`
  const manifest = (await api.get(`${apiPath}/manifest`)).payload.data
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  await page.goto(`/read/${book}`)
  await page.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()[0]?.doc.getElementById("p80"))

  const selected = await page.evaluate(() => {
    const view = document.querySelector("foliate-view")
    const content = view.renderer.getContents()[0].doc
    const text = content.getElementById("p80").firstChild
    const range = content.createRange()
    range.setStart(text, 2)
    range.setEnd(text, 24)
    return { cfi: view.getCFI(0, range), quote: range.toString() }
  })
  const first = manifest.formatData.spine[0]
  const annotation = await api.put(`${apiPath}/annotations`, {
    fileVersion: manifest.fileVersion, quote: selected.quote, rects: [], locatorType: "epub-cfi",
    locatorPayload: { locatorVersion: 1, spineIndex: 0, resourceId: first.resourceId, href: first.href,
      cfi: selected.cfi, chapterProgress: .5, textQuote: null },
    field: "saved", value: true,
  })
  assert.equal(annotation.status, 200)
  const chapter = await api.put(`${apiPath}/chapter-favorites`, {
    fileVersion: manifest.fileVersion, source: "epub-toc", path: [2], saved: true,
  })
  assert.equal(chapter.status, 200)

  const chapterId = chapter.payload.data.id
  await page.goto(`/read/${book}?chapter=${chapterId}`)
  await page.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()[0]?.doc.querySelector("h1")?.textContent === "第3章")
  console.log("Saved chapter opens real chapter 3")

  const annotationId = annotation.payload.data.id
  await page.goto(`/read/${book}?annotation=${annotationId}`)
  try {
    await page.waitForFunction(() => {
      const view = document.querySelector("foliate-view")
      const visible = view?.lastLocation
      const content = view?.renderer?.getContents()[0]?.doc
      const target = content?.getElementById("p80")
      return content?.querySelector("h1")?.textContent === "第1章" && !!target && visible?.range.intersectsNode(target)
    })
  } catch (error) {
    const state = await page.evaluate(() => {
      const location = document.querySelector("foliate-view")?.lastLocation
      return { index: location?.index, cfi: location?.cfi, notice: document.querySelector(".iread-reader-shell__notice")?.textContent }
    })
    console.log("Excerpt opening state", state)
    throw error
  }
  console.log("Saved excerpt opens the real text around paragraph 80")

  await page.route(`**${apiPath}/chapter-favorites/${chapterId}`, async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.data.available = false
    await route.fulfill({ response, json: payload })
  }, { times: 1 })
  await page.goto(`/read/${book}?chapter=${chapterId}`)
  await page.getByRole("status").filter({ hasText: "收藏章节已无法定位。" }).waitFor()
  console.log("Unavailable chapter gives the established message")

  await page.goto(`/read/${book}?annotation=${annotationId + 10000}`)
  await page.getByRole("status").filter({ hasText: "该书摘的原文已不可定位。" }).waitFor()
  console.log("Unavailable excerpt gives the established message")
  await context.close()
} finally {
  await browser.close()
}
