import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { richEpub } from "./reader-rich-epub-fixture.mjs"

// 仅在独立空库运行。使用本机开放字体，仓库不分发字体。
const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const paths = [
  process.env.IREAD_TEST_FONT_BODY ?? "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
  process.env.IREAD_TEST_FONT_LATIN ?? "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
  process.env.IREAD_TEST_FONT_HEADING ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  process.env.IREAD_TEST_FONT_CODE ?? "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
]
const slots = ["fontFamily", "latinFontFamily", "headingFontFamily", "codeFontFamily"]
const faces = ["iReadCustomFont", "iReadLatin", "iReadHeading", "iReadCode"]
const fonts = paths.map(path => ({ name: basename(path).replace(/\.[^.]+$/, ""), path }))
const origin = "/api/v1/reader-fonts"
const settings = "/api/v1/settings/reader"
const browser = await chromium.launch()
const button = (page, name) => page.getByRole("button", { name, exact: true })
async function render(context, id, offline = false) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto("/read/" + id + (offline ? "?offline=1" : ""))
  await page.locator("[data-reader-engine-ready]").waitFor()
  await page.waitForFunction(() => document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc.querySelector("#sample"))
  return page
}
async function applied(page, omitted = []) {
  const required = faces.filter(name => !omitted.includes(name))
  await page.waitForFunction(names => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0]?.doc
    if (!doc) return false
    const loaded = new Set([...doc.fonts].filter(f => f.status === "loaded").map(f => f.family.replaceAll('"', "")))
    return names.every(name => loaded.has(name))
  }, required)
  const result = await page.evaluate(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0].doc
    return ["#sample", "#sample", "h1", "p code"].map(key => doc.defaultView.getComputedStyle(doc.querySelector(key)).fontFamily)
  })
  for (const [i, name] of faces.entries()) assert.equal(result[i].includes(name), required.includes(name), JSON.stringify(result))
}

async function fontTab(page) {
  if (await page.locator('[data-toolbars="hidden"]').count()) await page.touchscreen.tap(175, 354)
  await button(page, "阅读设置").click()
  await page.getByRole("tab", { name: "字体", exact: true }).click()
}

async function jumpToFonts(page) {
  const actions = ["导入 / 管理字体", "返回字体选择", "导入 / 管理字体"]
  for (const [i, name] of actions.entries()) {
    await button(page, name).click()
    const target = button(page, actions[(i + 1) % 2])
    assert.ok(await target.evaluate(node => {
      const clip = node.closest('[data-slot="scroll-area-viewport"]').getBoundingClientRect()
      const box = node.getBoundingClientRect()
      return node === document.activeElement && box.top >= clip.top && box.bottom <= clip.bottom + 1
    }), "焦点和滚动位置应同时切换 " + name)
  }
}

async function importAndApply(page, api, id) {
  await fontTab(page)
  await jumpToFonts(page)
  const picker = page.getByLabel("上传自定义字体", { exact: true })
  for (const font of fonts) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "导入字体").click()])
    await chooser.setFiles(font.path)
    await button(page, "预览" + font.name).waitFor()
  }
  await picker.setInputFiles({ name: "同一字体.ttf", mimeType: "font/ttf", buffer: readFileSync(paths[1]) })
  await page.getByText(/字体已存在/).waitFor()
  const uploaded = (await api.get(origin)).payload.data
  assert.equal(uploaded.length, 4)
  const search = page.getByLabel("搜索字体", { exact: true })
  await search.fill(fonts[1].name)
  await button(page, "预览" + fonts[0].name).waitFor({ state: "hidden" })
  await button(page, "预览" + fonts[1].name).click()
  await page.locator(".iread-reader-font-preview").waitFor()
  await search.fill("")
  const path = "/api/v1/books/" + id + "/reader-overrides"
  const values = {}
  for (const [index, key] of slots.entries()) {
    const name = fonts[index].name
    const done = page.waitForResponse(r => r.request().method() === "PUT" && new URL(r.url()).pathname === path)
    await page.locator("#reader-setting-reflow-" + key).click()
    await page.getByRole("option", { name, exact: true }).click()
    assert.ok((await done).ok())
    values[key] = "custom:" + uploaded.find(f => f.name === name).id
  }
  const overrides = (await api.get(path + "?profile=web")).payload.data.overrides.reflow
  for (const key of slots) assert.equal(overrides[key], values[key])
  assert.ok(!(await api.get(settings)).payload.data.value.reflow?.codeFontFamily?.startsWith("custom:"))
  await applied(page)
  await button(page, "设为全局默认").click()
  await page.getByText(/已设为全局默认值/).waitFor()
  const defaults = (await api.get(settings)).payload.data.value.reflow
  for (const key of slots) assert.equal(defaults[key], values[key])
  await button(page, "关闭面板").click()
  return values
}

async function probeCache(page, id, action) {
  return page.evaluate(async ([id, action]) => {
    const result = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await result(indexedDB.open("iread-offline-books-v1"))
    try {
      const store = db.transaction("resources", action === "damage" ? "readwrite" : "readonly").objectStore("resources")
      const keys = (await result(store.getAllKeys())).filter(k => typeof k === "string" && k.startsWith("font:"))
      const key = keys.find(k => k.endsWith(":" + id))
      if (!key) return null
      const item = await result(store.get(key))
      if (action === "damage") {
        new Uint8Array(item.bytes)[0] ^= 1
        await result(store.put(item, key))
      }
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", item.bytes))
      return { count: keys.length, valid: Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("") === id }
    } finally { db.close() }
  }, [id, action])
}

async function legacyPack(page, id) {
  // 只在本用例创建的包中重现未含字体的旧格式。
  await page.evaluate(async id => {
    const result = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await result(indexedDB.open("iread-offline-books-v1"))
    try {
      const tx = db.transaction(["books", "resources"], "readwrite")
      const books = tx.objectStore("books")
      const pack = await result(books.get(id))
      for (const [font, bytes] of Object.entries(pack.fonts.sizes)) {
        tx.objectStore("resources").delete("font:" + pack.id + ":" + font)
        pack.bytes -= bytes
      }
      delete pack.fonts
      await result(books.put(pack, id))
    } finally { db.close() }
  }, id)
}

async function waitForFont(page, id, present) {
  const until = Date.now() + 8000
  while (true) {
    const state = await probeCache(page, id)
    if (present ? state?.valid : state === null) return
    assert.ok(Date.now() < until, "联网字体缓存未更新")
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

async function verifyOffline(context, api, id, values) {
  const page = await render(context, id)
  await applied(page)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await fontTab(page)
  if (process.env.IREAD_PANEL_SHOTS) {
    await page.screenshot({ path: process.env.IREAD_PANEL_SHOTS + "/settings.png", animations: "disabled" })
  }
  await jumpToFonts(page)
  if (process.env.IREAD_PANEL_SHOTS) {
    await button(page, "预览" + fonts[0].name).click()
    await page.locator(".iread-reader-font-preview").scrollIntoViewIfNeeded()
    await page.screenshot({ path: process.env.IREAD_PANEL_SHOTS + "/fonts.png", animations: "disabled" })
  }
  await button(page, "关闭面板").click()
  await page.goto("/books/" + id)
  await button(page, "下载到本机").click()
  await page.getByText(/^已下载到本机 ·/).waitFor({ timeout: 30000 })
  const codeId = values.codeFontFamily.slice(7)
  assert.deepEqual(await probeCache(page, codeId), { count: 4, valid: true })
  await legacyPack(page, id)
  assert.equal(await probeCache(page, codeId), null)
  await page.close()
  const upgraded = await render(context, id)
  await waitForFont(upgraded, codeId, true)
  assert.deepEqual(await probeCache(upgraded, codeId), { count: 4, valid: true })
  await upgraded.close()
  await context.setOffline(true)
  const cold = await render(context, id, true)
  await applied(cold)
  assert.deepEqual(await probeCache(cold, codeId, "damage"), { count: 4, valid: false })
  await cold.close()
  const damaged = await render(context, id, true)
  await applied(damaged, ["iReadCode"])
  await damaged.close()
  await context.setOffline(false)
  const online = await render(context, id)
  await applied(online)
  await waitForFont(online, codeId, true)
  await fontTab(online)
  await button(online, "删除" + fonts[3].name).click()
  await button(online, "删除字体").click()
  await online.getByText("已删除字体").waitFor()
  assert.equal((await api.get(origin + "/" + codeId)).status, 404)
  assert.equal(await probeCache(online, codeId), null)
  await online.close()
  await context.setOffline(true)
  const after = await render(context, id, true)
  await applied(after, ["iReadCode"])
  await after.close()
  await context.setOffline(false)
  const heading = values.headingFontFamily.slice(7)
  assert.equal((await api.requestJson("DELETE", origin + "/" + heading)).status, 204)
  const refreshed = await render(context, id)
  await applied(refreshed, ["iReadCode", "iReadHeading"])
  await waitForFont(refreshed, heading, false)
  await refreshed.close()
  await context.setOffline(true)
  const remaining = await render(context, id, true)
  await applied(remaining, ["iReadCode", "iReadHeading"])
  assert.deepEqual(await probeCache(remaining, values.fontFamily.slice(7)), { count: 2, valid: true })
  await remaining.close()
  await context.setOffline(false)
  const home = await context.newPage()
  home.setDefaultTimeout(8000)
  await home.goto("/")
  await home.getByRole("button", { name: /^账号菜单/ }).click()
  const signedOut = home.waitForResponse(r => r.url().endsWith("/auth/logout") && r.ok())
  await home.getByRole("menuitem", { name: "退出登录" }).click()
  await signedOut
  await home.getByRole("button", { name: /^账号菜单/ }).waitFor({ state: "detached" })
  await waitForFont(home, values.fontFamily.slice(7), false)
  await waitForFont(home, values.latinFontFamily.slice(7), false)
  await home.close()
}

try {
  const context = await browser.newContext({ baseURL: base.origin, viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  assert.equal((await api.get(origin)).payload.data.length, 0, "须使用独立的空字体库")
  const id = await uploadFixture(base, api, "epub", richEpub({ title: "潮汐观测手册 · 东岬" }))
  const page = await render(context, id)
  const values = await importAndApply(page, api, id)
  const second = await browser.newContext({ baseURL: base.origin, storageState: await context.storageState(), serviceWorkers: "block" })
  await applied(await render(second, id))
  await second.close()
  console.log("PASS 四字体导入、搜索预览、去重、单书与全局、跨端生效")
  const mobile = await browser.newContext({ baseURL: base.origin, storageState: await context.storageState(),
    viewport: { width: 382, height: 827 }, isMobile: true, hasTouch: true })
  await mobile.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
  await verifyOffline(mobile, api, id, values)
  console.log("PASS PWA 旧包补齐、断网重开、损坏回退、联网恢复、本机与异端删除、退出清理")
} finally {
  await browser.close()
}
