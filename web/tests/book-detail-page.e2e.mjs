import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"

import { AuthedApi, createAuthenticatedStorageState } from "./auth-helpers.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = process.env.IREAD_BOOK_DETAIL_BASE
assert.ok(base && new URL(base).hostname === "127.0.0.1", "请提供独立的图书详情验收实例")
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

async function addBook(api, request, title) {
  const data = buildReaderEpub({ title })
  const intent = await api.post("/api/v1/uploads", {
    clientUploadId: randomUUID(), fileName: title + ".epub", byteSize: data.length,
  })
  assert.equal(intent.status, 201)
  const upload = await request.put("/api/v1/uploads/" + intent.payload.data.uploadId + "/content", {
    headers: { Origin: base, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/epub+zip" }, data,
  })
  assert.ok(upload.ok())
  const id = (await upload.json()).data.bookId
  assert.ok(id)
  for (let attempt = 0; attempt < 100; attempt++) {
    const { payload } = await api.get("/api/v1/books/" + id)
    if (payload.data?.status === "ready") return payload.data
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error("EPUB 样本未完成索引")
}

try {
  const storageState = await createAuthenticatedStorageState(browser, base)
  const setup = await browser.newContext({ baseURL: base, storageState })
  const api = new AuthedApi(setup.request, base)
  const book = await addBook(api, setup.request, "深入理解网络协议与实践 从底层数据包到高性能服务的详细文件名验收")
  const empty = await addBook(api, setup.request, "空状态验收")
  const shelf = await api.post("/api/v1/collections", { name: "详情关联书架" })
  assert.equal(shelf.status, 201)
  const shared = await api.put("/api/v1/collections/" + shelf.payload.data.collectionId + "/books", { add: [book.bookId, empty.bookId] })
  assert.equal(shared.status, 200)
  const detail = "/books/" + book.bookId
  const path = "/api/v1" + detail
  const log = await api.post("/api/v1/reading/sessions", {
    bookId: book.bookId, profile: "web", durationSeconds: 95, pagesDelta: 3,
    startedAt: new Date(Date.now() - 180_000).toISOString(),
    endedAt: new Date(Date.now() - 60_000).toISOString(),
  })
  assert.equal(log.status, 201)
  const previous = await api.post("/api/v1/reading/sessions", {
    bookId: book.bookId, profile: "web", durationSeconds: 240, pagesDelta: 5,
    startedAt: new Date(Date.now() - 2 * 86400000 - 240000).toISOString(),
    endedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
  })
  assert.equal(previous.status, 201)
  const manifest = await api.get(path + "/manifest")
  assert.equal(manifest.status, 200)
  const spine = manifest.payload.data.formatData.spine[1]
  const progress = await api.put(path + "/progress", {
    schemaVersion: 1, fileVersion: manifest.payload.data.fileVersion, baseRevision: "0", clientMutationId: randomUUID(),
    format: "epub", locatorType: "epub-anchor", progressPercent: 40,
    locatorPayload: {
      locatorVersion: 1, spineIndex: 1, resourceId: spine.resourceId, href: spine.href, anchorId: "start",
      chapterProgress: 0.6, textQuote: null,
    },
  })
  assert.equal(progress.status, 200)
  const findChapter = (items, prefix = []) => {
    for (const [index, item] of items.entries()) {
      const target = [...prefix, index]
      if (item.resourceId && item.href) return target
      const child = findChapter(item.children ?? [], target)
      if (child) return child
    }
    return null
  }
  const chapterPath = findChapter(manifest.payload.data.toc)
  assert.ok(chapterPath)
  const chapter = await api.put(path + "/chapter-favorites", {
    source: "epub-toc", path: chapterPath, saved: true, fileVersion: manifest.payload.data.fileVersion,
  })
  assert.equal(chapter.status, 200, JSON.stringify(chapter.payload.error))
  const chapterId = chapter.payload.data.id
  const note = "同页详情验收笔记"
  assert.equal((await api.put(path + "/chapter-favorites/" + chapterId, { note })).status, 200)
  await setup.close()

  for (const width of [1440, 390]) {
    const mobile = width < 768
    const context = await browser.newContext({
      baseURL: base, storageState, viewport: { width, height: 900 },
      isMobile: mobile, hasTouch: mobile, acceptDownloads: true,
    })
    try {
      const page = await context.newPage()
      const logPath = url => url.pathname === path + "/reading-log"
      const failLog = route => route.abort("failed")
      if (!mobile) await page.route(logPath, failLog)
      await page.goto(detail)
      await page.getByRole("heading", { level: 1, name: book.title, exact: true }).waitFor()
      const tab = name => page.getByRole("tab", { name, exact: true })
      const verifyTab = async name => {
        await page.getByRole("tab", { name, selected: true, exact: true }).waitFor()
        await page.getByRole("tabpanel", { name, exact: true }).waitFor()
        assert.equal(await page.getByRole("tabpanel").count(), 1)
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      }
      assert.deepEqual(await page.getByRole("tab").allInnerTexts(), ["详情", "阅读日志", "划线与收藏"])
      await verifyTab("详情")
      for (const title of ["简介", "文件", "离线下载", "相关图书"]) {
        await page.getByRole("heading", { name: title, exact: true }).waitFor()
      }
      const progressLabel = page.locator(".iread-book__progress > span")
      if (!mobile) assert.equal(await progressLabel.innerText(), "40%")
      assert.ok(await progressLabel.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const bar = el.parentElement.querySelector("[data-slot=progress]").getBoundingClientRect()
        const bounds = el.getBoundingClientRect()
        return range.getClientRects().length === 1 && bar.width > 0 && bar.right < bounds.left &&
          bounds.right <= el.parentElement.getBoundingClientRect().right + 1
      }), "进度值应显示为一行，且进度条不与文本重叠")
      const files = page.getByRole("region", { name: "文件", exact: true })
      await files.getByText(book.originalFileName, { exact: true }).waitFor()
      await files.getByText("EPUB", { exact: true }).waitFor()
      await files.getByRole("heading", { level: 3, name: "离线下载" }).waitFor()
      assert.equal(await page.getByText("文件名", { exact: true }).count(), 1)
      assert.equal(await page.getByText("文件大小", { exact: true }).count(), 1)
      const geometry = await files.evaluate(element => {
        const panel = element.getBoundingClientRect()
        const overview = document.querySelector(".iread-book__overview").getBoundingClientRect()
        const name = element.querySelector("dd")
        return {
          fileOnRight: panel.left > overview.right && panel.top < overview.bottom,
          fileBelow: panel.top > overview.bottom && Math.abs(panel.left - overview.left) <= 1,
          nameOverflow: name.scrollWidth - name.clientWidth,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        }
      })
      assert.ok(geometry.overflow <= 1 && geometry.nameOverflow <= 1)
      assert.ok(mobile ? geometry.fileBelow : geometry.fileOnRight, JSON.stringify(geometry))

      await tab("详情").press("End")
      await verifyTab("划线与收藏")
      await page.waitForFunction(() => document.activeElement?.textContent === "划线与收藏")
      const notes = page.getByRole("region", { name: "划线与收藏" })
      await notes.getByText(note, { exact: true }).waitFor()
      const checkNotes = async () => assert.ok(await notes.evaluate(el => {
        const card = el.getBoundingClientRect()
        const heading = document.querySelector(".iread-book__sections[data-state=active] h1").getBoundingClientRect()
        return card.top > heading.bottom && el.scrollWidth <= el.clientWidth + 1 &&
          [...el.querySelectorAll("button, a")].every(action => {
            const rect = action.getBoundingClientRect()
            return !rect.width || (rect.left >= card.left - 1 && rect.right <= card.right + 1)
          })
      }), "划线与收藏应占满标题下方的一列，操作须在卡片内")
      await checkNotes()
      await notes.locator("summary").click()
      await checkNotes()
      await notes.locator("summary").click()
      await tab("划线与收藏").press("ArrowLeft")
      await verifyTab("阅读日志")
      const activity = page.getByRole("region", { name: "阅读日志", exact: true })
      if (!mobile) {
        await activity.getByText("无法读取阅读日志", { exact: true }).waitFor()
        await page.unroute(logPath, failLog)
        await activity.getByRole("button", { name: "重试", exact: true }).click()
      }
      await activity.getByText(/翻阅 3 页/).waitFor()
      const metrics = activity.locator(".iread-log__metrics")
      await metrics.getByText("2 次").waitFor()
      await metrics.getByText("2 天").waitFor()
      const records = activity.locator(".iread-book__reading-log li")
      const days = activity.locator(".iread-book__reading-log h3")
      assert.equal(await days.count(), 2)
      const recentDay = await days.first().innerText()
      const earlier = await days.last().innerText()
      assert.equal(await activity.locator(".iread-log__day").count(), 3)
      assert.equal(await activity.locator(".iread-log__bars button").count(), 2)
      assert.equal(await records.getByRole("progressbar").count(), 2)
      await activity.locator(".iread-log__bars button").first().click()
      await activity.locator(".iread-log__trend p").filter({ hasText: earlier }).waitFor()
      if (process.env.IREAD_LAYOUT_SHOTS) await page.screenshot({ path: process.env.IREAD_LAYOUT_SHOTS + "/log-" + width + ".png" })
      await activity.getByLabel("排序").selectOption("duration")
      await records.first().getByText("翻阅 5 页").waitFor()
      await activity.getByLabel("起始日期").fill(recentDay)
      await metrics.getByText("1 次").waitFor()
      assert.equal(await records.count(), 1)
      await activity.getByRole("button", { name: "重置条件" }).click()
      await metrics.getByText("2 次").waitFor()
      await records.first().getByText("翻阅 3 页").waitFor()

      const more = page.getByRole("button", { name: "更多操作《" + book.title + "》" })
      await more.click()
      await page.getByRole("menuitem", { name: "离线下载", exact: true }).click()
      await page.waitForFunction(() => document.activeElement?.matches("[data-book-offline-heading]"))
      await verifyTab("详情")
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
      await files.getByRole("button", { name: "下载到本机", exact: true }).click()
      await files.getByText(/^已下载到本机 ·/).waitFor({ timeout: 30_000 })
      await files.getByRole("button", { name: "移除本机副本", exact: true }).click()
      await files.getByText("已移除本机副本。", { exact: true }).waitFor()

      await more.click()
      const originalDownload = page.waitForEvent("download")
      await page.getByRole("menuitem", { name: "下载原件", exact: true }).click()
      assert.equal((await originalDownload).suggestedFilename(), book.title + ".epub")

      await tab("划线与收藏").click()
      await verifyTab("划线与收藏")
      const exportNote = page.waitForEvent("download")
      await notes.getByRole("button", { name: "导出 Markdown", exact: true }).click()
      const markdown = await (await exportNote).createReadStream()
      const chunks = []
      for await (const chunk of markdown) chunks.push(chunk)
      assert.ok(Buffer.concat(chunks).toString("utf8").includes(note))

      await tab("划线与收藏").press("Home")
      await verifyTab("详情")
      if (!mobile) {
        await page.getByRole("button", { name: "编辑评价", exact: true }).click()
        const review = page.getByRole("dialog", { name: "编辑个人评价" })
        await review.getByRole("textbox", { name: "书评", exact: true }).fill("实际保存的个人评价")
        await review.getByRole("button", { name: "保存", exact: true }).click()
      }
      await page.getByText("实际保存的个人评价", { exact: true }).waitFor()

      await tab("划线与收藏").click()
      const openChapter = notes.getByRole("link", { name: "前往章节", exact: true })
      await openChapter.click()
      await page.waitForURL(url => url.pathname === "/read/" + book.bookId && url.searchParams.get("chapter") === String(chapterId))
      await page.locator("[data-reader-engine-ready]").waitFor()
      await page.goBack()
      await verifyTab("划线与收藏")
      await notes.getByText(note, { exact: true }).waitFor()
      await tab("详情").click()
      const related = page.locator(".iread-book__related").getByRole("link", { name: /空状态验收/ })
      await related.getByText("同书架").waitFor()
      assert.ok(await related.evaluate(el => el.getBoundingClientRect().top >= document.querySelector(".iread-book__layout").getBoundingClientRect().bottom))
      await related.click()
      await page.waitForURL("/books/" + empty.bookId)
      await page.getByRole("heading", { level: 1, name: empty.title, exact: true }).waitFor()
      await verifyTab("详情")
      await tab("阅读日志").click()
      await verifyTab("阅读日志")
      await page.getByText("暂无阅读会话", { exact: true }).waitFor()
      await tab("划线与收藏").click()
      await verifyTab("划线与收藏")
      await page.getByText("暂无划线与收藏。", { exact: true }).waitFor()
      console.log("PASS 页签键盘与详情、文件、日志、标注和返回 " + width + "px")
    } finally {
      await context.close()
    }
  }
  const history = await browser.newContext({ baseURL: base, storageState, viewport: { width: 1440, height: 960 } })
  const historyApi = new AuthedApi(history.request, base)
  await historyApi.fetchStatus()
  for (let day = 1; day <= 23; day++) {
    const endedAt = Date.now() - day * 2 * 86400000
    const session = await historyApi.post("/api/v1/reading/sessions", {
      bookId: empty.bookId, profile: "web", durationSeconds: day, pagesDelta: day,
      startedAt: new Date(endedAt - day * 1000).toISOString(), endedAt: new Date(endedAt).toISOString(),
    })
    assert.equal(session.status, 201)
  }
  const page = await history.newPage()
  page.setDefaultTimeout(8000)
  await page.goto("/books/" + empty.bookId + "?tab=log")
  const logPanel = page.locator(".iread-log")
  const records = logPanel.locator(".iread-book__reading-log li")
  await logPanel.getByText("仅显示有阅读记录的日期").waitFor()
  assert.equal(await logPanel.locator(".iread-log__bars button").count(), 14)
  if (process.env.IREAD_LAYOUT_SHOTS) await page.screenshot({ path: process.env.IREAD_LAYOUT_SHOTS + "/log-many.png" })
  await logPanel.getByRole("button", { name: "更早" }).click()
  assert.equal(await logPanel.locator(".iread-log__bars button").count(), 9)
  await logPanel.getByRole("button", { name: "更近" }).click()
  await logPanel.getByLabel("排序").selectOption("oldest")
  await records.first().getByText("翻阅 23 页").waitFor()
  await logPanel.getByLabel("排序").selectOption("duration")
  await records.first().getByText("翻阅 23 页").waitFor()
  await logPanel.getByRole("button", { name: "加载更多阅读日志" }).click()
  await records.last().getByText("翻阅 1 页").waitFor()
  const pages = await records.locator("span:last-child").allTextContents()
  assert.deepEqual(pages, Array.from({ length: 23 }, (_, i) => "翻阅 " + (23 - i) + " 页"))
  assert.equal(await logPanel.locator(".iread-log__metrics").getByText("23 次").count(), 1)
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 740 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  }
  console.log("PASS 跨 46 天的 23 条会话、14 日分页、时长和日期排序、窄屏与续页统计")
  await history.close()
} finally {
  await browser.close()
}
