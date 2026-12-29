import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"

import { AuthedApi, createAuthenticatedStorageState } from "./auth-helpers.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = process.env.IREAD_LIBRARY_SEARCH_BASE
assert.ok(base && new URL(base).hostname === "127.0.0.1", "请提供独立的书库测试实例")

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const title = "找书入口验收样本 " + randomUUID().slice(0, 8)
const excerptTitle = "另一册书摘验收 " + randomUUID().slice(0, 8)
const shelf = { shelf: "system:finished", format: "pdf", readingState: "finished", sort: "title" }

async function uploadFixture(api, request, bookTitle, fileName) {
  const data = buildReaderEpub({ title: bookTitle })
  const intent = await api.post("/api/v1/uploads", {
    clientUploadId: randomUUID(),
    fileName,
    byteSize: data.length,
  })
  assert.equal(intent.status, 201)
  const upload = await request.put("/api/v1/uploads/" + intent.payload.data.uploadId + "/content", {
    headers: { Origin: base, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/epub+zip" },
    data,
  })
  assert.ok(upload.ok())
  const bookId = (await upload.json()).data.bookId
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await api.get("/api/v1/books/" + bookId)
    if (response.payload.data?.status === "ready") return bookId
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error("书库测试样本未完成索引")
}

async function favoriteFirstChapter(api, bookId) {
  const path = `/api/v1/books/${bookId}`
  const manifest = await api.get(`${path}/manifest`)
  assert.equal(manifest.status, 200)
  assert.ok(manifest.payload.data.toc[0]?.resourceId)
  const response = await api.put(`${path}/chapter-favorites`, {
    source: "epub-toc", path: [0], saved: true, fileVersion: manifest.payload.data.fileVersion,
  })
  assert.equal(response.status, 200)
}

async function verifyToolbar(page, mobile) {
  const input = page.getByRole("searchbox", { name: "搜索图书" })
  const trigger = page.getByRole("button", { name: "筛选与排序" })
  const panel = page.getByRole("dialog", { name: "筛选与排序" })
  await page.locator(".iread-library__summary").waitFor()
  const toolbar = page.locator(mobile ? ".iread-library-topbar" : ".iread-library__toolbar")
  const selectors = mobile ? ["[data-slot=sidebar-trigger]", ".iread-library__summary", ".iread-library__search",
    ".iread-library__toolbar-overflow", ".iread-topbar__upload"] :
    [".iread-library__scope", ".iread-library__search", ".iread-library__toolbar-end"]
  const layout = await toolbar.evaluate((header, parts) => {
    const rects = parts.map((selector) => header.querySelector(selector).getBoundingClientRect())
    const centers = rects.map((part) => part.top + part.height / 2)
    return {
      row: Math.max(...centers) - Math.min(...centers) <= 2,
      fits: document.documentElement.scrollWidth <= innerWidth + 1 && header.scrollWidth <= header.clientWidth + 1,
    }
  }, selectors)
  assert.ok(layout.row && layout.fits)
  if (mobile) {
    await toolbar.getByText("书库", { exact: true }).waitFor()
    await toolbar.getByRole("button", { name: "切换导航" }).tap()
  } else {
    assert.ok(!await toolbar.locator(".iread-library__toolbar-overflow").isVisible())
  }
  const logo = page.getByRole("link", { name: "iRead", exact: true })
  await logo.waitFor()
  const mark = await logo.evaluate(link => ({ width: link.querySelector("img").getBoundingClientRect().width,
    typeSize: Number.parseFloat(getComputedStyle(link.querySelector("span")).fontSize) }))
  assert.equal(mark.width, 32)
  assert.ok(mark.typeSize >= 18)
  if (mobile) await page.getByRole("button", { name: "关闭导航" }).tap()

  const openFilters = () => mobile ? trigger.tap() : trigger.press("Enter")
  await openFilters()
  await panel.waitFor()
  const format = panel.getByRole("combobox", { name: "格式", exact: true })
  if (!mobile) {
    await format.press("Enter")
    await page.getByRole("option", { name: "EPUB", exact: true }).waitFor()
    await page.keyboard.press("Escape")
    await page.getByRole("option", { name: "EPUB", exact: true }).waitFor({ state: "hidden" })
    await panel.waitFor({ state: "visible" })
    await page.waitForFunction(() => document.activeElement?.id === "library-format")
    await page.keyboard.press("Escape")
    await panel.waitFor({ state: "hidden" })
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "筛选与排序")
    await openFilters()
  }
  for (const [label, value] of [["格式", "EPUB"], ["阅读状态", "未读"], ["排序", "标题"]]) {
    const control = panel.getByRole("combobox", { name: label, exact: true })
    const option = page.getByRole("option", { name: value, exact: true })
    if (mobile) { await control.tap(); await option.tap() }
    else {
      if (label === "阅读状态") await control.press("Enter")
      else await control.click()
      await option.click()
      if (label === "格式") {
        await page.waitForURL(url => url.searchParams.get("format") === "epub")
        await page.waitForFunction(() => document.activeElement?.id === "library-format")
        await page.keyboard.press("Tab")
        await page.waitForFunction(() => document.activeElement?.id === "library-reading-state")
      }
    }
  }
  if (mobile) {
    assert.equal(new URL(page.url()).search, "")
    await panel.getByRole("button", { name: "应用筛选" }).tap()
  }
  await page.waitForURL(url => url.searchParams.get("format") === "epub" &&
    url.searchParams.get("readingState") === "unread" && url.searchParams.get("sort") === "title")
  if (mobile) await openFilters()
  await panel.locator(".iread-library__active-filter").nth(2).waitFor()
  assert.equal(await panel.locator(".iread-library__active-filter").count(), 3)
  await panel.getByRole("button", { name: "清除筛选" }).click()
  await page.waitForURL("**/library")
  await panel.waitFor({ state: "hidden" })
  if (mobile) await toolbar.getByRole("button", { name: "搜索图书" }).tap()
  assert.equal(await input.inputValue(), "")
}

async function verifyExcerptPicker(page, mobile, bookId) {
  await page.goto("/excerpts")
  await page.getByText(excerptTitle, { exact: true }).first().waitFor()
  const trigger = page.getByRole("button", { name: "按书籍筛选书摘" })
  const chooser = page.getByRole("dialog", { name: "按书籍筛选书摘" })
  const input = chooser.getByRole("searchbox", { name: "搜索书摘书籍" })
  await (mobile ? trigger.tap() : trigger.press("Enter"))
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索书摘书籍")
  await input.fill("词语没有匹配")
  await chooser.getByText("没有找到匹配的书籍。", { exact: true }).waitFor()
  await chooser.getByRole("button", { name: "清除搜索" }).click()
  assert.equal(await input.inputValue(), "")
  await input.fill(excerptTitle)
  assert.equal(await chooser.locator("[data-search-choice]").count(), 1)
  if (mobile) await chooser.getByRole("button", { name: excerptTitle, exact: true }).tap()
  else {
    await input.press("ArrowDown")
    await page.keyboard.press("Enter")
  }
  await page.waitForURL(url => url.searchParams.get("book") === bookId)
  await chooser.waitFor({ state: "hidden" })
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "按书籍筛选书摘")
  await trigger.getByText(excerptTitle, { exact: true }).waitFor()
  await page.getByText(title, { exact: true }).first().waitFor({ state: "hidden" })
  await trigger.click()
  await chooser.getByRole("button", { name: "全部书籍", exact: true }).click()
  await page.waitForURL(url => !url.searchParams.has("book"))
  await page.getByText(title, { exact: true }).first().waitFor()
}

async function verifyEpubSearch(page, mobile, bookId) {
  await page.goto(`/read/${bookId}`)
  await page.locator("[data-reader-engine-ready]").waitFor()
  const trigger = page.getByRole("button", { name: "搜索 EPUB 内容", exact: true })
  if (mobile) await trigger.tap()
  else await trigger.press("Enter")
  const panel = page.locator("[data-reader-epub-search]")
  const input = panel.getByRole("searchbox", { name: "搜索 EPUB 正文" })
  const result = panel.getByRole("button", { name: /第2章/ }).first()
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索 EPUB 正文")
  await input.fill("第2章")
  await input.press("Enter")
  await result.waitFor()
  await panel.getByRole("button", { name: "清空搜索" }).click()
  assert.equal(await input.inputValue(), "")
  assert.equal(await input.evaluate(element => element === document.activeElement), true)
  await result.waitFor({ state: "hidden" })
  await input.fill("第2章")
  await input.press("Enter")
  await result.click()
  await panel.waitFor({ state: "hidden" })
  await page.getByRole("button", { name: "返回原处", exact: true }).waitFor()
}

try {
  const storageState = await createAuthenticatedStorageState(browser, base)
  const setup = await browser.newContext({ baseURL: base, storageState })
  const api = new AuthedApi(setup.request, base)
  const bookId = await uploadFixture(api, setup.request, title, "library-search.epub")
  const excerptBookId = await uploadFixture(api, setup.request, excerptTitle, "excerpt-search.epub")
  await favoriteFirstChapter(api, bookId)
  await favoriteFirstChapter(api, excerptBookId)
  await setup.close()

  for (const width of [1440, 390]) {
    const context = await browser.newContext({
      baseURL: base, storageState, viewport: { width, height: 844 },
      isMobile: width < 768, hasTouch: width < 768, serviceWorkers: "block",
    })
    try {
      const page = await context.newPage()
      page.setDefaultTimeout(9000)
      const input = page.getByRole("searchbox", { name: "搜索图书" })
      const match = page.locator('a[href="/books/' + bookId + '"]').first()
      const broaden = page.getByRole("button", { name: "搜全部图书", exact: true })
      await page.goto("/")
      const homeSearch = page.getByRole("link", { name: "搜索", exact: true })
      await homeSearch.waitFor()
      assert.ok(await page.locator(".iread-topbar").evaluate(el => el.scrollWidth <= el.clientWidth))
      if (width < 768) await homeSearch.tap()
      else await homeSearch.press("Enter")
      await page.waitForURL("**/library")
      await page.waitForFunction(() => document.activeElement?.id === "library-search")

      await input.fill(title)
      await page.waitForURL(url => url.searchParams.get("q") === title)
      await match.waitFor()
      await page.getByRole("button", { name: "清除搜索" }).click()
      await page.waitForURL(url => !url.searchParams.has("q"))
      assert.equal(await input.inputValue(), "")
      await verifyToolbar(page, width < 768)
      await page.goBack()
      await homeSearch.waitFor()

      await page.goto("/library?" + new URLSearchParams(shelf))
      await page.getByText("在「已读完」内搜索", { exact: true }).waitFor()
      if (width < 768) await page.getByRole("button", { name: "搜索图书" }).tap()
      assert.equal(await input.getAttribute("aria-describedby"), "library-search-scope")
      assert.equal(await broaden.count(), 0)
      await input.fill(title)
      await page.waitForURL(url => url.searchParams.get("q") === title)
      await broaden.waitFor()
      assert.equal(await match.count(), 0)

      await broaden.click()
      await page.waitForURL(url => !url.searchParams.has("shelf"))
      const expanded = new URL(page.url()).searchParams
      assert.equal(expanded.get("q"), title)
      assert.equal(expanded.get("sort"), shelf.sort)
      assert.ok(!expanded.has("format") && !expanded.has("readingState"))
      await match.waitFor()
      assert.equal(await input.getAttribute("aria-describedby"), null)

      await input.fill("没有匹配的回归测试关键词")
      await page.getByText("没有匹配的图书", { exact: true }).waitFor()
      assert.equal(await broaden.count(), 0)
      await page.goBack()
      await page.waitForURL(url => url.searchParams.get("shelf") === shelf.shelf)
      await page.waitForFunction(value => document.getElementById("library-search")?.value === value, title)
      const restored = new URL(page.url()).searchParams
      for (const [key, value] of Object.entries(shelf)) assert.equal(restored.get(key), value)
      assert.equal(restored.get("q"), title)
      await broaden.waitFor()
      await page.getByRole("button", { name: "清除搜索" }).click()
      await page.waitForURL(url => !url.searchParams.has("q"))
      assert.equal(new URL(page.url()).searchParams.get("shelf"), shelf.shelf)
      await broaden.waitFor({ state: "detached" })
      const returnToLibrary = () => width < 768 ? page.getByRole("menuitem", { name: "返回全部图书" }) :
        page.getByRole("button", { name: "返回全部图书" })
      if (width < 768) {
        const more = page.getByRole("button", { name: "更多书库操作" })
        await more.tap()
        for (const name of ["已下载", "视图设置"]) await page.getByRole("menuitem", { name }).waitFor()
        await page.getByRole("menuitemradio", { name: "列表视图" }).tap()
        await page.locator('.iread-library[data-view-mode="list"]').waitFor()
        await more.tap()
        await page.getByRole("menuitemradio", { name: "网格视图" }).tap()
        await page.locator('.iread-library[data-view-mode="grid"]').waitFor()
        await more.tap()
      }
      await returnToLibrary().click()
      await page.waitForURL(url => !url.searchParams.has("shelf"))
      await verifyExcerptPicker(page, width < 768, excerptBookId)
      await verifyEpubSearch(page, width < 768, bookId)
      console.log("PASS 侧栏品牌、共享筛选、书架返回、书摘书籍选择与 EPUB 搜索 " + width + "px")
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
