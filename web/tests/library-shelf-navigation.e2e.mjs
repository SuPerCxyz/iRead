import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"

import { AuthedApi, createAuthenticatedStorageState } from "./auth-helpers.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const base = process.env.IREAD_LIBRARY_SHELF_NAV_BASE
assert.ok(base && new URL(base).hostname === "127.0.0.1", "请提供独立的书架验收实例")

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

async function addBook(api, request, index) {
  const title = "书架验收 " + String(index + 1).padStart(3, "0")
  const data = buildReaderEpub({ title })
  const intent = await api.post("/api/v1/uploads", {
    clientUploadId: randomUUID(),
    fileName: title + ".epub",
    byteSize: data.length,
  })
  assert.equal(intent.status, 201)
  const upload = await request.put("/api/v1/uploads/" + intent.payload.data.uploadId + "/content", {
    headers: { Origin: base, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/epub+zip" },
    data,
  })
  assert.ok(upload.ok())
  const bookId = (await upload.json()).data.bookId
  assert.ok(bookId)
  return { bookId, title }
}

async function createShelf(api, name, books) {
  const created = await api.post("/api/v1/collections", { name })
  assert.equal(created.status, 201)
  const id = created.payload.data.collectionId
  const members = await api.put("/api/v1/collections/" + id + "/books", { add: books.map(book => book.bookId) })
  assert.equal(members.status, 200)
  assert.equal(members.payload.data.bookIds.length, books.length)
  return "collection:" + id
}

async function assertShown(page, shown, total) {
  await page.waitForFunction(({ shown, total }) => {
    const compact = document.querySelector(".iread-library-topbar .iread-library__summary")
    const desktop = document.querySelector(".iread-library__loaded")
    const count = compact ? compact.textContent === `${total} 本` :
      desktop?.textContent === `已显示 ${shown} 本 / 共 ${total} 本`
    return count && document.querySelectorAll("[data-book-card]").length === shown
  }, { shown, total })
}

try {
  const storageState = await createAuthenticatedStorageState(browser, base)
  const setup = await browser.newContext({ baseURL: base, storageState })
  const api = new AuthedApi(setup.request, base)
  await api.fetchStatus()
  const books = []
  for (let index = 0; index < 54; index += 6) {
    books.push(...await Promise.all(Array.from({ length: 6 }, (_, offset) => addBook(api, setup.request, index + offset))))
  }
  const smallShelf = await createShelf(api, "二十六本", books.slice(0, 26))
  const largeShelf = await createShelf(api, "自动续载", books)

  for (const width of [1440, 390]) {
    const mobile = width < 768
    const context = await browser.newContext({
      baseURL: base, storageState, viewport: { width, height: 900 },
      isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
    })
    try {
      if (mobile) {
        await context.addInitScript(() => {
          localStorage.setItem("iread.library.shelfGroups.v1", JSON.stringify({
            version: 1, groups: { system: true, collections: true, series: true },
          }))
        })
      }
      const page = await context.newPage()
      const sidebar = mobile ? page.getByRole("dialog", { name: "管理书架", exact: true }) : page.locator('[data-sidebar="sidebar"]')
      const menu = sidebar.getByRole("navigation", { name: "书库分组" })
      const smartGroup = menu.getByRole("button", { name: /^智能书架/ })
      const seriesGroup = menu.getByRole("button", { name: /^系列/ })
      const createButton = menu.getByRole("button", { name: "新建书架", exact: true })
      const showMenu = async () => {
        if (mobile && !await sidebar.isVisible()) {
          if (await page.getByRole("searchbox", { name: "搜索图书" }).isVisible()) await page.keyboard.press("Escape")
          await page.locator(".iread-shelf-shortcuts__trigger").filter({ hasText: "管理书架" }).tap()
        }
        await menu.waitFor()
        if (mobile) await sidebar.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
      }
      const chooseShelf = async value => {
        await showMenu()
        await menu.locator('[data-shelf="' + value + '"]').click()
        await page.waitForURL(url => url.searchParams.get("shelf") === value)
        if (mobile) await sidebar.waitFor({ state: "hidden" })
      }

      await page.goto(mobile ? "/library" : "/")
      await showMenu()
      assert.equal(await smartGroup.getAttribute("aria-expanded"), "false")
      assert.equal(await seriesGroup.getAttribute("aria-expanded"), "false")
      await menu.locator('[data-shelf="system:unread"]').waitFor({ state: "hidden" })
      assert.equal(await createButton.textContent(), "")
      assert.equal(await createButton.getAttribute("title"), "新建书架")
      await createButton.locator('svg[aria-hidden="true"]').waitFor()
      if (mobile) {
        const { width: hitWidth, height: hitHeight } = await createButton.boundingBox()
        assert.ok(hitWidth >= 44 && hitHeight >= 44, JSON.stringify({ hitWidth, hitHeight }))
      }
      await smartGroup.click()
      await seriesGroup.click()
      await page.reload()
      await showMenu()
      assert.equal(await smartGroup.getAttribute("aria-expanded"), "true")
      assert.equal(await seriesGroup.getAttribute("aria-expanded"), "true")
      await seriesGroup.click()
      assert.equal(await seriesGroup.getAttribute("aria-expanded"), "false")
      for (const item of ["system:reading", "system:unread", "system:finished", "favorites"]) {
        await menu.locator('[data-shelf="' + item + '"]').waitFor()
      }
      await chooseShelf("system:unread")
      await page.getByRole("heading", { name: "未读", exact: true }).waitFor()
      await chooseShelf(smallShelf)
      await assertShown(page, 26, 26)
      const input = page.getByRole("searchbox", { name: "搜索图书" })
      if (mobile) await page.getByRole("button", { name: "搜索图书" }).tap()
      await input.fill(books[25].title)
      await page.waitForURL(url => url.searchParams.get("q") === books[25].title)
      await assertShown(page, 1, 1)

      const nextPage = url => url.pathname === "/api/v1/books" &&
        url.searchParams.get("collection") === largeShelf.slice("collection:".length) &&
        url.searchParams.has("cursor")
      const failNextPage = route => route.abort("failed")
      if (!mobile) await page.route(nextPage, failNextPage)
      await chooseShelf(largeShelf)
      await assertShown(page, 48, 54)
      if (mobile) await page.getByRole("button", { name: "搜索图书" }).tap()
      assert.equal(await input.inputValue(), "")
      await page.locator(".iread-library__pagination").scrollIntoViewIfNeeded()
      if (!mobile) {
        const failure = page.getByRole("alert").filter({ hasText: "无法继续加载图书" })
        await failure.waitFor()
        await assertShown(page, 48, 54)
        await page.unroute(nextPage, failNextPage)
        await failure.getByRole("button", { name: "重试", exact: true }).click()
      }
      await assertShown(page, 54, 54)
      if (!mobile) {
        const card = page.locator("[data-book-card]").nth(50)
        const detailLink = card.locator(".iread-book-card__link")
        await detailLink.scrollIntoViewIfNeeded()
        const bookId = await card.getAttribute("data-book-card")
        const top = (await card.boundingBox()).y
        await detailLink.click()
        await page.waitForURL("**/books/" + bookId)
        await page.goBack()
        await assertShown(page, 54, 54)
        await page.waitForFunction(({ bookId, top }) => {
          const target = document.querySelector('[data-book-card="' + bookId + '"]')
          return target !== null && Math.abs(target.getBoundingClientRect().top - top) <= 4
        }, { bookId, top }, { timeout: 5_000 })
      }
      await page.goBack()
      await page.waitForURL(url => url.searchParams.get("shelf") === smallShelf &&
        url.searchParams.get("q") === books[25].title)
      await assertShown(page, 1, 1)
      if (mobile && !await input.isVisible()) await page.getByRole("button", { name: "搜索图书" }).tap()
      assert.equal(await input.inputValue(), books[25].title)

      const testName = "临时书架 " + width
      const newName = "已改名 " + width
      await showMenu()
      if (mobile) await createButton.click()
      else await createButton.press("Enter")
      const create = page.getByRole("dialog", { name: "新建书架", exact: true })
      await create.getByRole("textbox", { name: "书架名称" }).fill(testName)
      await create.getByRole("button", { name: "创建书架", exact: true }).click()
      await page.getByRole("heading", { name: testName, exact: true }).waitFor()
      assert.ok((await api.get("/api/v1/shelves")).payload.data.collections.some(item => item.name === testName))

      await showMenu()
      if (!mobile) await menu.locator(".iread-shelf-nav__row").filter({ hasText: testName }).hover()
      await menu.getByRole("button", { name: "重命名书架「" + testName + "」" }).click()
      const rename = page.getByRole("dialog", { name: "重命名书架", exact: true })
      await rename.getByRole("textbox", { name: "书架名称" }).fill(newName)
      await rename.getByRole("button", { name: "保存修改", exact: true }).click()
      await menu.getByText(newName, { exact: true }).waitFor()
      if (!mobile) await menu.locator(".iread-shelf-nav__row").filter({ hasText: newName }).hover()
      await menu.getByRole("button", { name: "删除书架「" + newName + "」" }).click()
      await page.getByRole("alertdialog").getByRole("button", { name: "删除书架", exact: true }).click()
      await page.waitForURL("**/library")
      assert.ok(!(await api.get("/api/v1/shelves")).payload.data.collections.some(item => item.name === newName))
      console.log("PASS 书架导航、完整书目、管理和返回 " + width + "px")
    } finally {
      await context.close()
    }
  }
  await setup.close()
} finally {
  await browser.close()
}
