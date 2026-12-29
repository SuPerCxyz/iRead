#!/usr/bin/env node

import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

import { chromium } from "playwright"

import { AuthedApi, createAuthenticatedStorageState } from "./auth-helpers.mjs"
import { buildReaderEpub, zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = process.env.IREAD_PERSONALIZATION_BASE
assert.ok(base && new URL(base).hostname === "127.0.0.1", "请提供专用隔离实例的 IREAD_PERSONALIZATION_BASE")
const publicSample = "The library closes at sunset."
const fontFile = fileURLToPath(new URL("../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

async function eventually(read, expected, timeout = 20_000) {
  const deadline = Date.now() + timeout
  let actual
  while (Date.now() < deadline) {
    actual = await read()
    if (actual === expected) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(actual, expected)
}

function pdfFixture() {
  const stream = `0.8 0.2 0.1 rg 40 500 140 80 re f\nBT /F1 18 Tf 0 0 0 rg 45 690 Td (${publicSample}) Tj ET\n`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 750] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ]
  let pdf = "%PDF-1.4\n"
  const positions = objects.map((object, index) => {
    const position = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return position
  })
  return Buffer.from(`${pdf}xref\n0 6\n0000000000 65535 f \n${positions.map(pos => `${String(pos).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`)
}

async function uploadBook(context, api, title, type, data) {
  const intent = await api.post("/api/v1/uploads", { clientUploadId: randomUUID(), fileName: title, byteSize: data.length })
  assert.equal(intent.status, 201)
  const upload = await context.request.put(`/api/v1/uploads/${intent.payload.data.uploadId}/content`, {
    headers: { Origin: base, "X-CSRF-Token": api.csrfToken, "Content-Type": type },
    data,
  })
  assert.ok(upload.ok(), await upload.text())
  const created = (await upload.json()).data
  const id = created.bookId ?? created.duplicateOfBookId
  await eventually(async () => (await api.get(`/api/v1/books/${id}`)).payload.data.status, "ready")
  return id
}

async function openEpub(page, book) {
  await page.goto(`/read/${book}`)
  await page.waitForFunction(() => Boolean(document.querySelector("foliate-view")?.renderer?.getContents()[0]?.doc.getElementById("translation-sample")))
}

async function selectSample(page, type) {
  await page.evaluate(({ type, publicSample }) => {
    const doc = type === "epub" ? document.querySelector("foliate-view").renderer.getContents()[0].doc : document
    const element = type === "epub" ? doc.querySelector("#translation-sample") :
      [...doc.querySelectorAll(".textLayer span")].find(span => span.textContent === publicSample)
    const range = doc.createRange()
    range.selectNodeContents(element)
    const selection = doc.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    doc.dispatchEvent(new Event("selectionchange"))
  }, { type, publicSample })
}

async function verifyTranslation(page, type) {
  await selectSample(page, type)
  const action = page.getByRole("button", { name: "在线翻译", exact: true })
  await action.waitFor()
  assert.equal(await action.getAttribute("aria-describedby") !== null, true)
  await page.getByText("在线翻译会将所选文字发送给当前翻译服务。", { exact: true }).waitFor()
  const translatePath = "**/api/v1/translate"
  if (type === "epub") {
    await page.route(translatePath, route => route.fulfill({
      status: 503,
      json: { error: { code: "translation_unavailable", message: "在线翻译暂不可用，请重试" } },
    }))
    await action.click()
    await page.getByText("在线翻译暂不可用，请重试", { exact: true }).waitFor()
    await page.unroute(translatePath)
  }
  const sent = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/api/v1/translate"))
  await (type === "epub" ? page.getByRole("button", { name: "重试翻译" }) : action).click()
  assert.deepEqual((await sent).postDataJSON(), { text: publicSample, to: "zh-Hans" })
  await page.locator("[data-reader-translation] [role=status]").filter({ hasText: /图书馆/ }).waitFor({ timeout: 20_000 })
  await page.getByRole("button", { name: "复制译文" }).click()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /图书馆/)
  await page.getByRole("button", { name: "关闭翻译" }).click()
  await page.locator("[data-reader-translation]").waitFor({ state: "detached" })
}

async function waitForEpubFont(page, custom) {
  return page.waitForFunction(custom => {
    const view = document.querySelector("foliate-view")
    const doc = view?.renderer?.getContents()[0]?.doc
    if (!doc?.getElementById("translation-sample")) return false
    const font = doc.defaultView.getComputedStyle(doc.getElementById("translation-sample")).fontFamily
    const loaded = [...doc.fonts].some(face => face.family.includes("iReadCustomFont") && face.status === "loaded")
    return custom ? font.includes("iReadCustomFont") && loaded : !font.includes("iReadCustomFont")
  }, custom)
}

async function verifyLateFontKeepsPage(page) {
  await page.locator("#reader-setting-reflow-fontFamily").click()
  await page.getByRole("option", { name: "系统无衬线", exact: true }).click()
  await waitForEpubFont(page, false)
  await page.evaluate(() => {
    const fonts = document.querySelector("foliate-view").renderer.getContents()[0].doc.fonts
    const load = fonts.load.bind(fonts)
    Object.defineProperty(fonts, "load", {
      configurable: true,
      value: (font, ...args) => {
        const loading = load(font, ...args)
        if (!font.includes("iReadCustomFont")) return loading
        return new Promise((resolve, reject) => {
          window.releaseEpubFontLoad = () => {
            delete fonts.load
            delete window.releaseEpubFontLoad
            return loading.then(resolve, reject)
          }
        })
      },
    })
  })
  await page.locator("#reader-setting-reflow-fontFamily").click()
  await page.getByRole("option", { name: "LiberationSans-Regular", exact: true }).click()
  await page.waitForFunction(() => typeof window.releaseEpubFontLoad === "function")
  await waitForEpubFont(page, true)
  await page.getByRole("button", { name: "关闭面板", exact: true }).click()

  const readPosition = () => page.evaluate(() => {
    const renderer = document.querySelector("foliate-view").renderer
    return {
      page: renderer.page,
      chapter: renderer.getContents()[0].index,
      cfi: document.querySelector("[data-reader-epub]").dataset.epubCfi,
    }
  })
  const before = await readPosition()
  await page.getByRole("button", { name: "下一处", exact: true }).click()
  await page.waitForFunction(before => {
    const renderer = document.querySelector("foliate-view").renderer
    const cfi = document.querySelector("[data-reader-epub]").dataset.epubCfi
    return renderer.page > before.page && renderer.getContents()[0].index === before.chapter && cfi && cfi !== before.cfi
  }, before)
  const after = await readPosition()
  await page.evaluate(() => window.releaseEpubFontLoad())
  // 放行后留足时间触发引擎 160ms 的定位恢复，确认不会回到上一页。
  await page.waitForTimeout(500)
  assert.deepEqual(await readPosition(), after, "字体加载完成后应保留用户最新的同章翻页位置")
}

try {
  const storageState = await createAuthenticatedStorageState(browser, base, "personalization-" + randomUUID())
  const desktop = await browser.newContext({ baseURL: base, storageState, colorScheme: "light", viewport: { width: 1280, height: 880 } })
  await desktop.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base })
  const page = await desktop.newPage()
  const api = new AuthedApi(desktop.request, base)
  await api.fetchStatus()

  await page.goto("/settings")
  const theme = page.getByRole("button", { name: "鼠尾草", exact: true })
  await theme.focus()
  await page.keyboard.press("Space")
  assert.equal(await theme.getAttribute("aria-pressed"), "true")
  await eventually(async () => (await api.get("/api/v1/settings/appearance")).payload.data.value.darkPreset, "sage")
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--background").trim() === "#eff4f0")
  await page.emulateMedia({ colorScheme: "dark" })
  await page.waitForFunction(() => document.documentElement.classList.contains("dark") &&
    getComputedStyle(document.documentElement).getPropertyValue("--background").trim() === "#171f1c")
  await page.reload()
  await page.waitForFunction(() => document.documentElement.dataset.darkPreset === "sage" && document.documentElement.classList.contains("dark"))
  const mobile = await browser.newContext({ baseURL: base, storageState, colorScheme: "light", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const mobilePage = await mobile.newPage()
  await mobilePage.goto("/settings")
  await mobilePage.waitForFunction(() => document.documentElement.dataset.lightPreset === "sage")
  await mobilePage.getByRole("button", { name: "远山蓝", exact: true }).tap()
  await mobilePage.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--background").trim() === "#eff4f9")
  await eventually(async () => (await api.get("/api/v1/settings/appearance")).payload.data.value.lightPreset, "ink")
  await page.reload()
  await page.waitForFunction(() => document.documentElement.dataset.darkPreset === "ink" && document.documentElement.classList.contains("dark"))
  console.log("PASS 桌面键盘、手机触屏、明暗联动、刷新和跨浏览器主题保存")

  const longTitle = "一个可以换行显示的中文长书名以及它在不同尺寸中的封面".repeat(3)
  const epub = await uploadBook(desktop, api, "fixture.epub", "application/epub+zip", buildReaderEpub({ title: longTitle, translationSample: publicSample }))
  const pdf = await uploadBook(desktop, api, "fixture.pdf", "application/pdf", pdfFixture())
  const comicImage = await page.evaluate(() => {
    const picture = document.createElement("canvas")
    picture.width = 64
    picture.height = 96
    const ctx = picture.getContext("2d")
    ctx.fillStyle = "rgb(157, 92, 68)"
    ctx.fillRect(0, 0, 64, 96)
    return picture.toDataURL("image/png").split(",")[1]
  })
  const cbz = await uploadBook(desktop, api, "fixture.cbz", "application/vnd.comicbook+zip",
    zipReaderFixture([["01.png", Buffer.from(comicImage, "base64")]]))

  await page.goto(`/books/${epub}`)
  const fallbackTitle = page.locator(".iread-book-cover__title").first()
  await fallbackTitle.waitFor()
  assert.equal(await fallbackTitle.getAttribute("title"), longTitle)
  const palette = await fallbackTitle.locator("..").getAttribute("data-cover-palette")
  await mobilePage.goto(`/books/${epub}`)
  assert.equal(await mobilePage.locator(".iread-book-cover__fallback").first().getAttribute("data-cover-palette"), palette)
  const rename = await api.requestJson("PATCH", `/api/v1/books/${epub}`, { data: { title: "修改后的中文书名" } })
  assert.equal(rename.status, 200, JSON.stringify(rename.payload))
  await page.reload()
  await page.locator(".iread-book-cover__title").filter({ hasText: "修改后的中文书名" }).waitFor()
  assert.equal(await fallbackTitle.locator("..").getAttribute("data-cover-palette"), palette)
  const coverRoute = `**/api/v1/books/${cbz}/cover?**`
  await page.route(coverRoute, route => route.fulfill({ status: 404 }))
  await page.goto(`/books/${cbz}`)
  await page.locator(".iread-book-cover__fallback").first().waitFor()
  await page.unroute(coverRoute)
  await page.reload()
  await page.waitForFunction(() => document.querySelector(".iread-book-cover__image")?.naturalWidth > 0)
  console.log("PASS 中文长名、改名、跨端默认封面、真实图失败与恢复")

  await openEpub(page, epub)
  await verifyTranslation(page, "epub")
  await page.goto(`/read/${pdf}`)
  await page.getByText(publicSample, { exact: true }).first().waitFor()
  await verifyTranslation(page, "pdf")
  assert.equal(await page.locator(".iread-pdf canvas").first().evaluate(canvas => getComputedStyle(canvas).filter), "none")
  await page.goto(`/read/${cbz}`)
  await page.waitForFunction(() => [...document.querySelectorAll("[data-reader-comic] img")].some(image => image.naturalWidth > 0 && getComputedStyle(image).filter === "none"))
  console.log("PASS 真实 EPUB/PDF 在线译文和固定版式实际页面")

  await page.goto("/settings?group=reading")
  const picker = page.getByLabel("上传自定义字体", { exact: true })
  await picker.setInputFiles({ name: "坏字体.ttf", mimeType: "font/ttf", buffer: Buffer.from("not a font") })
  await page.getByRole("alert").filter({ hasText: "请选择有效" }).waitFor()
  await picker.setInputFiles(fontFile)
  await page.getByRole("button", { name: "预览LiberationSans-Regular", exact: true }).click()
  await page.locator(".iread-reader-font-preview").waitFor()
  await page.waitForFunction(() => [...document.fonts].some(face => face.family.includes("iReadCustomFont") && face.status === "loaded"))
  await page.locator("#reader-default-reflow-fontFamily").click()
  await page.getByRole("option", { name: "LiberationSans-Regular", exact: true }).click()
  await page.getByRole("button", { name: "保存为全局默认", exact: true }).click()
  await eventually(async () => (await api.get("/api/v1/settings/reader")).payload.data.value.reflow?.fontFamily?.startsWith("custom:"), true)
  await openEpub(mobilePage, epub)
  await waitForEpubFont(mobilePage, true)

  await openEpub(page, epub)
  await waitForEpubFont(page, true)
  const epubHost = page.locator("[data-reader-epub]")
  const initialCFI = await epubHost.getAttribute("data-epub-cfi")
  await page.getByRole("button", { name: "下一处", exact: true }).click()
  await page.waitForFunction(initial => {
    const cfi = document.querySelector("[data-reader-epub]")?.getAttribute("data-epub-cfi")
    return cfi && cfi !== initial
  }, initialCFI)
  const initialVisibleChapter = await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0].index)
  await page.getByRole("button", { name: "阅读设置", exact: true }).click()
  await page.getByRole("tab", { name: "主题", exact: true }).click()
  await page.locator("#reader-setting-reflow-theme").click()
  await page.getByRole("option", { name: "米纸", exact: true }).click()
  await page.waitForFunction(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    return doc.defaultView.getComputedStyle(doc.body).backgroundColor === "rgb(32, 29, 25)"
  })
  assert.equal(await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0].index), initialVisibleChapter)
  await page.getByRole("tab", { name: "字体", exact: true }).click()
  await page.locator("#reader-setting-reflow-fontFamily").click()
  await page.getByRole("option", { name: "系统无衬线", exact: true }).click()
  await waitForEpubFont(page, false)
  await eventually(async () => (await api.get(`/api/v1/books/${epub}/reader-overrides`)).payload.data.overrides.reflow?.fontFamily, "system-sans")
  await page.locator("#reader-setting-reflow-fontFamily").click()
  await page.getByRole("option", { name: "LiberationSans-Regular", exact: true }).click()
  await waitForEpubFont(page, true)
  assert.equal(await page.evaluate(() => document.querySelector("foliate-view").renderer.getContents()[0].index), initialVisibleChapter)
  assert.notEqual(await epubHost.getAttribute("data-epub-cfi"), initialCFI)
  console.log("PASS 真字体预览和 EPUB 正文载入、跨设备生效、主题与字体重排保留章节")
  await verifyLateFontKeepsPage(page)
  console.log("PASS 字体加载回调延迟时保留新翻页与 CFI")

  await page.goto("/settings?group=reading")
  await page.getByRole("button", { name: "删除LiberationSans-Regular", exact: true }).click()
  await page.getByRole("button", { name: "删除字体", exact: true }).click()
  await eventually(async () => (await api.get("/api/v1/reader-fonts")).payload.data.length, 0)
  await openEpub(page, epub)
  await waitForEpubFont(page, false)

  await page.goto(`/books/${epub}`)
  await page.getByRole("button", { name: "下载到本机", exact: true }).click()
  await page.getByText("已下载到本机", { exact: false }).first().waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await desktop.setOffline(true)
  await page.goto(`/read/${epub}?offline=1`)
  await waitForEpubFont(page, false)
  console.log("PASS 删除字体后的在线回退与离线冷启动阅读")
} finally {
  await browser.close()
}
