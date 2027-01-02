#!/usr/bin/env node

import assert from "node:assert/strict"
import { chromium } from "playwright"

import { AuthedApi, createAuthenticatedStorageState } from "./auth-helpers.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"
import { pdfFixture, uploadFixture } from "./reader-file-fixtures.mjs"

const baseURL = process.env.IREAD_THEME_BASE
assert.ok(baseURL && new URL(baseURL).hostname === "127.0.0.1", "必须指定独立的本地空库")
const palettes = [
  ["pearl", "珠光白", "#fcfcfd"], ["mist", "云雾灰", "#f5f6f8"], ["rice", "暖米纸", "#f6f3ec"],
  ["sage", "鼠尾草", "#eff4f0"], ["ink", "远山蓝", "#eff4f9"], ["wisteria", "淡藤紫", "#f4f2f8"],
  ["rose", "烟霞粉", "#f8f1f2"], ["oat", "燕麦棕", "#f5f1ec"], ["celadon", "青瓷", "#edf5f5"],
]
const endpoint = "/api/v1/settings/appearance"
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

async function verifyBeforeModules(context, mirror, palette, dark) {
  const page = await context.newPage()
  await page.route("**/*.js", route => route.abort())
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
  await page.addInitScript(value => localStorage.setItem("iread.appearance.v1", JSON.stringify(value)), mirror)
  await page.goto("/settings")
  const state = await page.evaluate(() => {
    const root = document.documentElement
    return [root.dataset.palette ?? null, root.classList.contains("dark"), !document.getElementById("root").firstChild,
      document.querySelector('meta[name="theme-color"]').content === getComputedStyle(root).backgroundColor]
  })
  assert.deepEqual(state, [palette, dark, true, true])
  await page.close()
}

async function inspect(page, id, tone) {
  await page.emulateMedia({ colorScheme: tone })
  await page.waitForFunction(([palette, mode]) => document.documentElement.dataset.palette === palette &&
    document.documentElement.classList.contains("dark") === (mode === "dark"), [id, tone])
  return page.evaluate(([palette, mode]) => {
    const root = document.documentElement
    const style = getComputedStyle(root)
    const preview = document.querySelector('[data-theme-preview="' + palette + '"][data-tone="' + mode + '"]')
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
    function rgb(value) {
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    }
    const color = name => rgb(style.getPropertyValue("--" + name))
    function luminance(name) {
      const [r, g, b] = color(name).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    function ratio(fg, bg) {
      const a = luminance(fg), b = luminance(bg)
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    return {
      wash: getComputedStyle(document.body, "::before").backgroundImage,
      previewWash: getComputedStyle(preview).backgroundImage,
      background: style.getPropertyValue("--background").trim(),
      ratios: [
        ratio("foreground", "background"), ratio("muted-foreground", "background"),
        ratio("foreground", "card"), ratio("muted-foreground", "card"),
        ratio("primary-foreground", "primary"), ratio("sidebar-foreground", "sidebar"),
        ratio("iread-active-text", "sidebar-accent"), ratio("destructive", "card"),
      ],
      surface: [color("background"), color("card"), color("primary")],
      preview: [preview, preview.querySelector(".iread-theme-preview__page"),
        preview.querySelector(".iread-theme-preview__page > span")].map(el => rgb(getComputedStyle(el).backgroundColor)),
      themeColor: document.querySelector('meta[name="theme-color"]').content === style.backgroundColor,
    }
  }, [id, tone])
}

async function verifyReading(page, api) {
  const base = new URL(baseURL)
  const txt = await uploadFixture(base, api, "txt", Buffer.from("文档预览\n\n纸页"))
  const epub = await uploadFixture(base, api, "epub", buildReaderEpub())
  const pdf = await uploadFixture(base, api, "pdf", pdfFixture())
  await page.goto("/library")
  const link = page.locator(".iread-book-card__cover-link").first()
  const cover = link.locator(".iread-book-cover")
  await link.hover()
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".iread-book-card__cover-link:hover .iread-book-cover"))
    .transform === "matrix(1, 0, 0, 1, 0, -2)")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.waitForFunction(() => matchMedia("(prefers-reduced-motion: reduce)").matches &&
    getComputedStyle(document.querySelector(".iread-book-card__cover-link .iread-book-cover")).transform === "none")
  assert.equal(await cover.evaluate(el => getComputedStyle(el).transform), "none")
  await page.goto("/read/" + epub)
  const waitForColor = expected => page.waitForFunction(expected => {
    const doc = document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc
    return doc?.body && doc.defaultView.getComputedStyle(doc.body).backgroundColor === expected
  }, expected)
  await waitForColor("rgb(248, 247, 244)")
  await page.getByRole("button", { name: "阅读设置", exact: true }).click()
  await page.getByRole("tab", { name: "主题", exact: true }).click()
  await page.locator("#reader-setting-reflow-theme").click()
  assert.equal(await page.getByRole("option", { name: "珠光白" }).count(), 0)
  const saved = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/reader-overrides") && r.request().method() === "PUT" && r.ok())
  await page.getByRole("option", { name: "米纸", exact: true }).click()
  await waitForColor("rgb(245, 241, 232)")
  await saved
  await page.goto("/settings")
  await page.getByRole("button", { name: "青瓷", exact: true }).click()
  await page.locator('[data-settings-status="saved"]').waitFor()
  await page.goto("/read/" + epub)
  await waitForColor("rgb(245, 241, 232)")
  await page.emulateMedia({ colorScheme: "dark" })
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"))
  const background = async selector => {
    await page.locator(selector).waitFor()
    assert.equal(await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage), "none")
    assert.notEqual(await page.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)")
  }
  await background(".iread-reader-shell")
  await page.goto("/books/" + txt + "/preview")
  await background(".iread-document-preview")
  await page.goto("/read/" + pdf)
  await page.locator('[data-pdf-page="1"][data-canvas-ready] canvas').waitFor()
  assert.equal(await page.locator('[data-pdf-page="1"] canvas').first().evaluate(el => getComputedStyle(el).filter), "none")
}

try {
  const storageState = await createAuthenticatedStorageState(browser, baseURL)
  const context = await browser.newContext({ baseURL, storageState, colorScheme: "light", serviceWorkers: "block" })
  context.setDefaultTimeout(10_000)
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const api = new AuthedApi(context.request, baseURL)
  await api.fetchStatus()
  const get = async () => (await api.get(endpoint)).payload.data
  const initial = await get()
  assert.equal(initial.revision, "0")
  assert.equal(initial.value.lightPreset, "pearl")
  const legacy = { ...initial.value, lightPreset: "template", darkPreset: "template" }
  const old = { record: { ...initial, value: legacy }, pending: null, appliedCss: {}, baseRevision: "0" }
  await verifyBeforeModules(context, old, "pearl", false)
  await verifyBeforeModules(context, old, "pearl", true)
  await verifyBeforeModules(context, { ...old, pending: legacy }, null, false)
  await verifyBeforeModules(context, { ...old, record: { ...old.record, revision: "2" } }, null, true)
  await page.goto("/settings")
  await page.locator(".iread-theme-previews").waitFor()
  const minimums = Array(8).fill(Infinity)
  const washes = new Set()
  for (const accent of ["默认", "蓝色", "绿色", "自定义颜色"]) {
    if (accent !== "默认") {
      await page.locator("#accent").click()
      await page.getByRole("option", { name: accent, exact: true }).click()
      if (accent === "自定义颜色") await page.locator("#custom-accent").fill("#2563eb")
    }
    for (const [id, name, expected] of palettes) {
      const button = page.getByRole("button", { name, exact: true })
      await button.press("Space")
      assert.equal(await button.getAttribute("aria-pressed"), "true")
      for (const mode of ["light", "dark"]) {
        const result = await inspect(page, id, mode)
        if (mode === "light") assert.equal(result.background, expected)
        assert.equal(result.themeColor, true)
        assert.equal(result.wash, result.previewWash)
        assert.equal(result.wash.match(/radial-gradient/g)?.length, 5)
        washes.add(result.wash)
        assert.deepEqual(result.preview, result.surface, id + mode + accent)
        for (const [index, value] of result.ratios.entries()) {
          assert.ok(value >= 4.5, [id, mode, accent, index, value].join(" "))
          minimums[index] = Math.min(value, minimums[index])
        }
      }
    }
  }
  assert.equal(washes.size, 18)
  console.log("9 × 2 × 4 对比度最低值", minimums.map(v => v.toFixed(2)).join(", "))
  await page.locator('[data-settings-status="saved"]').waitFor()
  const selected = await get()
  assert.deepEqual(selected.value, { ...initial.value, lightPreset: "celadon", darkPreset: "celadon", accent: "#2563eb" })
  const mirror = await page.evaluate(() => JSON.parse(localStorage.getItem("iread.appearance.v1")))
  await verifyBeforeModules(context, mirror, "celadon", true)
  const mobile = await browser.newContext({ baseURL, storageState, isMobile: true, hasTouch: true,
    viewport: { width: 320, height: 780 }, colorScheme: "light" })
  const phone = await mobile.newPage()
  await phone.goto("/settings")
  await phone.waitForFunction(() => document.documentElement.dataset.palette === "celadon")
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await phone.getByRole("button", { name: "淡藤紫" }).tap()
  await phone.locator('[data-settings-status="saved"]').waitFor()
  await page.reload()
  await page.waitForFunction(() => document.documentElement.dataset.palette === "wisteria")
  await page.getByRole("button", { name: "恢复外观默认" }).click()
  await page.locator('[data-settings-status="saved"]').waitFor()
  assert.deepEqual((await get()).value, initial.value)
  await page.emulateMedia({ colorScheme: "light" })
  await verifyReading(page, api)
  assert.deepEqual(errors, [])
  console.log("通过首屏、旧偏好、键盘、跨端、恢复默认、封面动效与减弱动态、EPUB 独立预设和 PDF 画布")
} finally {
  await browser.close()
}
