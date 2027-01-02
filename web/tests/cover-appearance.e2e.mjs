import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const browser = await chromium.launch()

async function checkCover(page, selector, state) {
  const cover = page.locator(selector + '[data-cover-state="' + state + '"]').first()
  await cover.scrollIntoViewIfNeeded()
  if (state === "image") await cover.locator("img").evaluate(img => img.decode())
  assert.deepEqual(await cover.evaluate(el => {
    const css = getComputedStyle(el)
    return [css.borderWidth, css.boxShadow, getComputedStyle(el, "::after").content,
      document.documentElement.hasAttribute("data-paper-spine")]
  }), ["0px", "none", "none", false], selector + " " + state)
}

try {
  const page = await browser.newPage({ baseURL: base.origin, serviceWorkers: "block" })
  page.setDefaultTimeout(7000)
  const api = new AuthedApi(page.request, base.origin)
  await ensureAdmin(api, base.origin)
  assert.equal((await api.get("/api/v1/books?limit=1")).payload.data.length, 0)
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 320
    canvas.height = 480
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#154353"
    ctx.fillRect(0, 0, 320, 480)
    return canvas.toDataURL().split(",")[1]
  })
  const image = await uploadFixture(base, api, "cbz", zipReaderFixture([["01.png", Buffer.from(png, "base64")]]))
  const fallback = await uploadFixture(base, api, "txt", Buffer.from("无图封面测试\n\n经典模板"))
  const books = { image, fallback }
  for (const legacy of [false, true]) {
    if (legacy) {
      await page.evaluate(() => localStorage.setItem("iread.paper.v1", JSON.stringify({
        spine: true, tint: false, name: "旧书房", icon: "", hidden: [],
        order: ["continue", "updates", "recent", "daily", "stats"],
      })))
    }
    await page.goto("/")
    for (const state of Object.keys(books)) await checkCover(page, "[data-home-recent] .iread-book-cover", state)
    for (const [state, id] of Object.entries(books)) {
      await page.goto("/books/" + id)
      await checkCover(page, ".iread-book-cover--detail", state)
    }
    for (const mode of ["grid", "list"]) {
      const endpoint = "/api/v1/settings/library"
      const { revision, value } = (await api.get(endpoint)).payload.data
      const saved = await api.put(endpoint, {
        schemaVersion: 1, baseRevision: revision, value: { ...value, viewMode: mode },
      })
      assert.equal(saved.status, 200)
      await page.goto("/library")
      for (const state of Object.keys(books)) await checkCover(page, ".iread-book-cover--" + mode, state)
      const link = page.locator(mode === "grid" ? ".iread-book-card__cover-link" : ".iread-book-list__cover-link").first()
      await page.keyboard.press("Tab")
      await link.focus()
      assert.equal(await link.evaluate(el => getComputedStyle(el).outlineWidth), "2px")
    }
    console.log(legacy ? "legacy spine=true" : "defaults", "home, detail, grid, list, keyboard focus OK")
  }
  await page.goto("/settings?group=appearance")
  assert.equal(await page.getByLabel("站点名称").inputValue(), "旧书房")
  assert.equal(await page.getByText("书脊质感").count(), 0)
  assert.equal(await page.getByLabel("封面取色").isChecked(), false)
  await page.getByRole("button", { name: "保存书房外观" }).click()
  await page.getByText("已在本机保存").waitFor()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("iread.paper.v1")))
  assert.equal(Object.hasOwn(saved, "spine"), false)
  assert.equal(saved.name, "旧书房")
  assert.equal(saved.tint, false)
  console.log("legacy settings preserved, obsolete option removed")
} finally {
  await browser.close()
}
