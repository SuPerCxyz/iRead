import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright"

import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_RANGE_E2E_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_RANGE_E2E_URL && base.hostname === "127.0.0.1" && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")

const smallImage = readFileSync(new URL("../public/pwa-64x64.png", import.meta.url))
const largeImage = readFileSync(new URL("../public/pwa-192x192.png", import.meta.url))

function pdfFixture(native = false) {
  const objects = [`<< /Type /Catalog /Pages 2 0 R${native ? " /Outlines 10 0 R" : ""} >>`, "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  for (let number = 1; number <= 3; number++) {
    const content = `0 0 1 rg 40 550 200 80 re f\nBT /F1 32 Tf 0 0 0 rg 40 680 Td (Actual PDF page ${number}) Tj ET\n`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 750] /Resources << /Font << /F1 3 0 R >> >> /Contents ${4 + number * 2 - 1} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`)
  }
  if (native) objects.push("<< /Type /Outlines /First 11 0 R /Last 11 0 R /Count 1 >>",
    "<< /Title (Native page two) /Parent 10 0 R /Dest [6 0 R /XYZ 42 690 0] >>")
  let pdf = "%PDF-1.4\n"
  const positions = objects.map((object, index) => {
    const position = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return position
  })
  return Buffer.from(`${pdf}xref\n0 ${positions.length + 1}\n0000000000 65535 f \n${positions.map(pos => `${String(pos).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${positions.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`)
}

function epubFixture(images = false) {
  const title = images ? "Image range sample" : "Single spine range sample"
  const paragraphs = Array.from({ length: 170 }, (_, i) => `<p id="paragraph-${i}">SECTION-${String(i).padStart(3, "0")} ${"Primary text from a single long chapter. 阅读位置随正文稳定。".repeat(3)}</p>`)
  const spacer = '<div style="height:130vh"></div>'
  const body = images ? [
    '<div id="plates"><img src="small.png" alt="First image"/>',
    spacer,
    '<svg id="second-plate" xmlns="http://www.w3.org/2000/svg" width="196" height="200" viewBox="0 0 196 200"><title>Invisible SVG title</title><desc>Invisible SVG description</desc><path display="none" d="M0 0H196V200H0Z"/><rect id="second-shape" fill="blue" x="10" y="10" width="170" height="170"/></svg>',
    spacer,
    '<svg id="third-plate" xmlns="http://www.w3.org/2000/svg" width="154" height="160" style="background-color:rgb(20,80,120)"><!-- Comment without an element --></svg></div>',
    `<!--${" ".repeat(1500)}-->`,
  ].join("") : paragraphs.join("\n")
  return zipReaderFixture([
    ["mimetype", "application/epub+zip"],
    ["META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ["book.opf", `<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="book"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:identifier id="book">${title}</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="body" href="chapter.xhtml" media-type="application/xhtml+xml"/>${images ? '<item id="small" href="small.png" media-type="image/png"/>' : ""}</manifest><spine><itemref idref="body"/></spine></package>`],
    ["chapter.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`],
    ...(images ? [["small.png", smallImage]] : []),
  ])
}

function officeFixtures(directory) {
  const filters = { doc: "MS Word 97", docx: "Office Open XML Text", rtf: "Rich Text Format", odt: "writer8" }
  return Object.entries(filters).map(([kind, filter]) => {
    const source = join(directory, `range-${kind}.txt`)
    writeFileSync(source, Array.from({ length: 130 }, (_, i) => `Office ${kind} preview row ${i + 1} 中文段落`).join("\n"))
    execFileSync("soffice", [`-env:UserInstallation=${pathToFileURL(join(directory, "profile"))}`, "--headless",
      "--infilter=Text (encoded):UTF8,LF,,en-US", "--convert-to", `${kind}:${filter}`, "--outdir", directory, source],
    { timeout: 30_000, stdio: "pipe" })
    return [kind, readFileSync(join(directory, `range-${kind}.${kind}`))]
  })
}

async function upload(api, extension, data) {
  const intent = await api.post("/api/v1/uploads", { clientUploadId: randomUUID(), fileName: `range-${randomUUID()}.${extension}`, byteSize: data.length })
  assert.equal(intent.status, 201)
  const response = await api.request.put(`/api/v1/uploads/${intent.payload.data.uploadId}/content`, {
    headers: { Origin: base.origin, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/octet-stream" }, data,
  })
  assert.ok(response.ok(), `upload ${extension} returned ${response.status()}`)
  const book = (await response.json()).data
  const id = book.bookId ?? book.duplicateOfBookId
  for (let attempt = 0; attempt < 150; attempt++) {
    const detail = (await api.get(`/api/v1/books/${id}`)).payload.data
    if (detail?.status === "ready") return id
    assert.notEqual(detail?.status, "error", `index failed for ${extension}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.fail(`index timed out for ${extension}`)
}

async function openRange(page, path) {
  if (path) await page.goto(path)
  await page.getByRole("button", { name: /^目录(?:与书签)?$/ }).click()
  const panel = page.locator("[data-reader-panel='toc']")
  const range = panel.locator("[data-reading-range]")
  await range.waitFor()
  return { panel, range }
}

async function setRange(range, first, last) {
  await range.getByLabel(/^起始/).fill(String(first))
  await range.getByLabel(/^结束/).fill(String(last))
  await range.getByRole("button", { name: "保存范围" }).click()
}

async function previewNumber(range, number) {
  await range.getByLabel(/^预览/).fill(String(number))
  await range.getByRole("button", { name: "查看" }).click()
  assert.equal(await range.locator("[data-reading-range-number]").count(), 1)
  assert.equal(await range.locator("[data-reading-range-number]").getAttribute("data-reading-range-number"), String(number))
}

async function assertCanvas(range) {
  const canvas = range.getByRole("img")
  await canvas.waitFor()
  assert.ok(await canvas.evaluate(node => node.width > 100 && node.height > 100 &&
    node.getContext("2d").getImageData(0, 0, node.width, node.height).data.some((channel, index) => index % 4 !== 3 && channel < 175)))
}

async function waitPdf(page, number) {
  await page.waitForFunction(target => [...document.querySelectorAll(`[data-pdf-page="${target}"] canvas`)].some(node => {
    const rect = node.getBoundingClientRect()
    return node.width > 100 && rect.top < innerHeight && rect.bottom > 0
  }), number)
}

const artifacts = []
const directory = mkdtempSync(join(tmpdir(), "iread-range-samples-"))
const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const progressWrites = []
  page.on("request", request => {
    if (request.method() === "PUT" && request.url().endsWith("/progress")) {
      progressWrites.push(request.postDataJSON()?.locatorPayload?.page ?? null)
    }
  })

  const pdf = await upload(api, "pdf", pdfFixture())
  await page.route(`**/api/v1/books/${pdf}/manifest`, async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.data.formatData.pageCount = 1
    await route.fulfill({ response, json: payload })
  })
  let { panel, range } = await openRange(page, `/read/${pdf}`)
  await setRange(range, 3, 2)
  await range.getByRole("alert").filter({ hasText: "请输入" }).waitFor()
  await setRange(range, 1, 3)
  await previewNumber(range, 3)
  await assertCanvas(range)
  assert.ok(!progressWrites.includes(3), "previews must not save the previewed page")
  await panel.getByRole("button", { name: "固定目录", exact: true }).click()
  await range.getByRole("button", { name: "在正文打开" }).click()
  await waitPdf(page, 3)
  assert.equal(await panel.getAttribute("data-reader-toc-pinned"), "true")
  await page.reload()
  ;({ range } = await openRange(page))
  assert.equal(await range.getByLabel("结束页").inputValue(), "3")
  await range.getByRole("button", { name: "清除范围" }).click()
  assert.equal(await range.getByLabel("起始页").inputValue(), "")
  artifacts.push("PDF canvas, stale manifest count 1 → actual page 3, pin, save, clear, and progress boundary")

  const nativePdf = await upload(api, "pdf", pdfFixture(true))
  await page.goto(`/read/${nativePdf}`)
  await page.getByRole("button", { name: "目录与书签", exact: true }).click()
  await page.getByRole("button", { name: "Native page two", exact: true }).click()
  await waitPdf(page, 2)
  assert.equal(await page.locator("[data-reading-range]").count(), 0)
  artifacts.push("native PDF outline retains actual page two jump")

  const outlineFailure = await context.newPage()
  outlineFailure.setDefaultTimeout(12_000)
  await outlineFailure.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.action === "GetOutline") throw new DOMException("Controlled outline read failure", "AbortError")
      return postMessage.call(this, message, ...args)
    }
  })
  const failedOutlineRange = await openRange(outlineFailure, `/read/${nativePdf}`)
  await failedOutlineRange.panel.getByRole("alert").filter({ hasText: "无法读取 PDF 内置目录" }).waitFor()
  await setRange(failedOutlineRange.range, 2, 2)
  await assertCanvas(failedOutlineRange.range)
  await failedOutlineRange.range.getByRole("button", { name: "在正文打开" }).click()
  await waitPdf(outlineFailure, 2)
  await outlineFailure.close()
  artifacts.push("injected PDF outline worker failure, real canvas and page two jump")

  for (const [kind, data] of officeFixtures(directory)) {
    const id = await upload(api, kind, data)
    ;({ range } = await openRange(page, `/books/${id}/preview`))
    assert.equal(await range.getByLabel("起始页").inputValue(), "")
    await setRange(range, 2, 2)
    await assertCanvas(range)
    await range.getByRole("button", { name: "在正文打开" }).click()
    await waitPdf(page, 2)
    artifacts.push(`${kind} actual converted PDF preview and page 2`)
  }

  const cbr = readFileSync(new URL("../../server/internal/reader/comic/testdata/comic_rar5.rar", import.meta.url))
  const cbz = zipReaderFixture(Array.from({ length: 24 }, (_, index) => [`${String(index + 1).padStart(2, "0")}.png`, index ? largeImage : smallImage]))
  for (const [kind, data, target] of [["cbz", cbz, 24], ["cbr", cbr, 3]]) {
    const id = await upload(api, kind, data)
    ;({ range } = await openRange(page, `/read/${id}`))
    if (kind === "cbz") {
      const manifest = (await api.get(`/api/v1/books/${id}/manifest`)).payload.data
      const resourcePath = number => `/resources/${manifest.formatData.pages[number - 1].resourceId}?variant=screen`
      const heldPath = resourcePath(23)
      let releaseHeld
      const waitForRelease = new Promise(resolve => { releaseHeld = resolve })
      await page.route(`**${heldPath}`, async route => {
        await waitForRelease
        await route.continue().catch(() => undefined)
      }, { times: 1 })
      await page.route(`**${resourcePath(24)}`, route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }), { times: 1 })
      const requestStarted = page.waitForRequest(request => request.url().endsWith(heldPath))
      await setRange(range, 23, 24)
      await requestStarted
      const aborted = page.waitForEvent("requestfailed", request => request.url().endsWith(heldPath))
      try {
        await previewNumber(range, 24)
        assert.match((await aborted).failure().errorText, /ERR_ABORTED/)
      } finally {
        releaseHeld()
      }
      await range.getByRole("alert").filter({ hasText: "无法预览" }).waitFor()
      await range.getByRole("button", { name: "重试预览" }).click()
      artifacts.push("CBZ previous preview requests aborted and 503 recovery")
    } else await setRange(range, target, target)
    await range.getByRole("img").waitFor()
    await page.waitForFunction(() => document.querySelector("[data-reading-range-number] img")?.naturalWidth > 0)
    await range.getByRole("button", { name: "在正文打开" }).click()
    await page.waitForFunction(number => {
      const comic = document.querySelector("[data-reader-comic] [data-current-page]")
      return comic?.dataset.currentPage === String(number) && [...comic.querySelectorAll(`[data-page="${number}"] img`)].some(image => image.naturalWidth > 0)
    }, target)
    artifacts.push(`${kind} actual image and page ${target}`)
  }

  const epub = await upload(api, "epub", epubFixture())
  ;({ range } = await openRange(page, `/read/${epub}`))
  await setRange(range, 12, 16)
  await previewNumber(range, 15)
  const excerpt = await range.locator("pre").innerText()
  const match = excerpt.match(/SECTION-\d{3}/)?.[0]
  assert.ok(match, "real source appears inside the same spine")
  await range.getByRole("button", { name: "在正文打开" }).click()
  await page.waitForFunction(expected => document.querySelector("foliate-view")?.lastLocation?.range.toString().includes(expected), match)
  await page.setViewportSize({ width: 390, height: 844 })
  ;({ panel, range } = await openRange(page))
  assert.equal(await range.getByLabel("起始逻辑页").inputValue(), "12")
  assert.equal(await panel.getAttribute("role"), "dialog")
  await previewNumber(range, 15)
  assert.equal(await range.locator("pre").innerText(), excerpt)
  await page.keyboard.press("Escape")
  await panel.waitFor({ state: "hidden" })
  artifacts.push(`EPUB same long spine real CFI and mobile drawer (${match})`)

  const pictureEpub = await upload(api, "epub", epubFixture(true))
  ;({ range } = await openRange(page, `/read/${pictureEpub}`))
  await setRange(range, 1, 3)
  await page.waitForFunction(() => document.querySelector("[data-reading-range-number] img")?.naturalWidth === 64)
  await previewNumber(range, 2)
  await page.waitForFunction(() => document.querySelector("[data-reading-range-number='2'] img")?.naturalWidth === 196)
  await range.getByRole("button", { name: "在正文打开" }).click()
  const isPictureInView = selected => {
    const view = document.querySelector("foliate-view")
    const content = view?.renderer?.getContents()[0]?.doc
    const iframe = content?.defaultView?.frameElement
    const frame = iframe?.getBoundingClientRect()
    const viewport = iframe?.parentElement?.parentElement?.getBoundingClientRect()
    const plates = [content?.images[0], content?.getElementById("second-plate"), content?.getElementById("third-plate")]
    if (!plates.every(Boolean) || !frame || !viewport) return false
    const isVisible = node => {
      const rect = node.getBoundingClientRect()
      return Math.max(frame.left + rect.left, viewport.left) < Math.min(frame.left + rect.right, viewport.right) &&
        Math.max(frame.top + rect.top, viewport.top) < Math.min(frame.top + rect.bottom, viewport.bottom)
    }
    return plates.every((plate, number) => isVisible(plate) === (number + 1 === selected))
  }
  await page.waitForFunction(isPictureInView, 2)
  ;({ range } = await openRange(page))
  await previewNumber(range, 3)
  await page.waitForFunction(() => document.querySelector("[data-reading-range-number='3'] img")?.naturalWidth === 154)
  await range.getByRole("button", { name: "在正文打开" }).click()
  await page.waitForFunction(isPictureInView, 3)
  assert.ok(await page.evaluate(() => {
    const third = document.querySelector("foliate-view").renderer.getContents()[0].doc.getElementById("third-plate")
    return third.childElementCount === 0 && third.firstChild?.nodeType === Node.COMMENT_NODE
  }))
  ;({ range } = await openRange(page))
  await page.waitForFunction(() => document.querySelector("[data-reading-range-number='1'] img")?.naturalWidth === 64)
  await range.getByRole("button", { name: "在正文打开" }).click()
  await page.waitForFunction(isPictureInView, 1)
  artifacts.push("EPUB real image anchors reached for raster, SVG with hidden path, and SVG containing just a comment")

  const nativeEpub = await upload(api, "epub", buildReaderEpub())
  await page.goto(`/read/${nativeEpub}`)
  await page.getByRole("button", { name: "目录与书签", exact: true }).click()
  await page.getByRole("button", { name: "第2章", exact: true }).waitFor()
  assert.equal(await page.locator("[data-reading-range]").count(), 0)
  artifacts.push("native EPUB directory takes priority")

  const txt = Array.from({ length: 175 }, (_, n) => `Actual source line ${n + 1}${n === 34 ? " 中文" : ""}`).join("\r\n")
  const text = await upload(api, "txt", Buffer.from(txt))
  ;({ range } = await openRange(page, `/books/${text}/preview`))
  await range.getByRole("button", { name: "将当前位置设为起点" }).click()
  assert.ok(Number(await range.getByLabel("起始原文行").inputValue()) >= 1)
  await setRange(range, 35, 35)
  await range.locator("pre").getByText("Actual source line 35 中文").waitFor()
  await range.getByRole("button", { name: "在正文打开" }).click()
  await page.locator('[data-document-source-line="35"]').waitFor()
  assert.ok(await page.evaluate(() => window.scrollY > 600 && document.activeElement?.getAttribute("aria-label") === "文档正文"))
  ;({ range } = await openRange(page))
  await range.getByRole("button", { name: "将当前位置设为终点" }).click()
  assert.equal(await range.getByLabel("结束原文行").inputValue(), "35")
  artifacts.push("TXT CRLF source line and real mobile jump")

  await page.setViewportSize({ width: 1440, height: 900 })
  const markdown = ["# Actual heading", "", "| column |", "| --- |", "| real table |", "", "```txt", "source code inside the fence", "```", "",
    ...Array.from({ length: 140 }, (_, i) => `Actual Markdown paragraph ${i + 1}\n`)].join("\n")
  for (const extension of ["md", "markdown"]) {
    const id = await upload(api, extension, Buffer.from(markdown + `\n${extension} alias`))
    ;({ panel, range } = await openRange(page, `/books/${id}/preview`))
    await panel.getByRole("button", { name: "固定目录", exact: true }).click()
    await setRange(range, 1, 9)
    await range.locator("pre").getByText("# Actual heading", { exact: true }).waitFor()
    await range.getByRole("button", { name: "在正文打开" }).click()
    await page.locator('[data-document-source-line="1"] h1[data-source-first-line="1"]').waitFor()
    await previewNumber(range, 5)
    await range.locator("pre").getByText("| real table |", { exact: true }).waitFor()
    await range.getByRole("button", { name: "在正文打开" }).click()
    await page.locator('[data-document-source-line="5"] tr[data-source-first-line="5"]').waitFor()
    await previewNumber(range, 8)
    await range.locator("pre").getByText("source code inside the fence", { exact: true }).waitFor()
    await range.getByRole("button", { name: "在正文打开" }).click()
    await page.locator('[data-document-source-line="8"] .iread-document-preview__markdown pre').waitFor()
    artifacts.push(`${extension} actual source, heading, table and code navigation`)
  }

  const longBlock = await upload(api, "md", Buffer.from(["```txt", ...Array.from({ length: 140 }, (_, i) => `row ${i + 1}`), "```", "", "# Next block"].join("\n")))
  await page.goto(`/books/${longBlock}/preview`)
  await page.locator(".iread-document-preview__markdown pre").waitFor()
  await page.evaluate(() => window.scrollTo(0, 1250))
  ;({ range } = await openRange(page))
  await range.getByRole("button", { name: "将当前位置设为起点" }).click()
  assert.equal(await range.getByLabel("起始原文行").inputValue(), "1")
  await range.getByRole("button", { name: "将当前位置设为终点" }).click()
  assert.equal(await range.getByLabel("结束原文行").inputValue(), "1")
  artifacts.push("Markdown source location inside a first block spanning multiple screens")
  await context.close()
} finally {
  console.log(JSON.stringify(artifacts, null, 2))
  await browser.close()
  rmSync(directory, { recursive: true, force: true })
}
