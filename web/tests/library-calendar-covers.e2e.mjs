import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium, webkit } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const engine = process.env.IREAD_BROWSER ?? "chromium"
const browser = await ({ chromium, webkit })[engine].launch()
const options = { baseURL: base.origin, locale: "zh-CN", timezoneId: "Asia/Shanghai" }
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
const day = offset => new Date(Date.parse(today) - offset * 86400000).toISOString().slice(0, 10)
const count = 104
const button = (page, name) => page.getByRole("button", { name, exact: true })
const shot = async (page, name) => {
  if (process.env.IREAD_PANEL_SHOTS) await page.screenshot({
    path: process.env.IREAD_PANEL_SHOTS + "/" + engine + "-" + name + ".jpg", quality: 95, animations: "disabled",
  })
}

// 在内存中绘制原创封面，使用真实上传、索引和缩略图链路。
async function cover(page, number, title) {
  const png = await page.evaluate(({ number, title }) => {
    const colors = [
      ["#214958", "#f3b791", "#468684"], ["#4d294a", "#edc891", "#a85065"],
      ["#234438", "#f6e29d", "#789365"], ["#27345b", "#e49e83", "#5577a9"],
      ["#5c342b", "#ecd29f", "#aa6247"], ["#49304e", "#c6d5fa", "#79698d"],
    ]
    const [sky, sun, water] = colors[number % colors.length]
    const node = document.createElement("canvas")
    const w = node.width = 360
    const h = node.height = [500, 270, 360, 620, 420, 540, 300][number % 7]
    const c = node.getContext("2d")
    c.fillStyle = sky
    c.fillRect(0, 0, w, h)
    c.fillStyle = sun
    c.beginPath()
    c.arc(w * (0.32 + number % 3 * 0.18), h * 0.61, Math.min(h / 4, 82), 0, Math.PI * 2)
    c.fill()
    for (let j = 0; j < 4; j++) {
      c.fillStyle = j % 2 ? sky : water
      c.beginPath()
      c.moveTo(0, h)
      for (let i = 0; i <= w; i++) c.lineTo(i, h * (0.65 + j * 0.09) + Math.sin((i + number * 5 + j * 70) / 68) * 28)
      c.lineTo(w, h)
      c.fill()
    }
    c.fillStyle = "#faf6ee"
    c.font = "bold 40px sans-serif"
    c.fillText(title.slice(0, 4), 27, 64)
    c.font = "16px sans-serif"
    c.fillText("海岸手记   /   " + String(number).padStart(3, "0"), 29, 98)
    return node.toDataURL().split(",")[1]
  }, { number, title })
  return zipReaderFixture([["01.png", Buffer.from(png, "base64")]])
}

async function seed(context, api) {
  const page = await context.newPage()
  const titles = ["远山来信", "沿海慢车", "星河倒影", "风的图谱", "水鸟来时", "潮声回廊", "花岛灯塔", "渡口清晨"]
  const ids = []
  for (let n = 1; n <= count; n++) {
    const title = titles[n % titles.length] + (n === count ? " · 乘着夜航船去寻找群岛间的灯火" : " · " + n)
    const fallback = n % 17 === 0
    const data = fallback ? Buffer.from("海岸手记\n\n" + title) : await cover(page, n, title)
    const intent = await api.post("/api/v1/uploads", {
      clientUploadId: randomUUID(), fileName: title + (fallback ? ".txt" : ".cbz"), byteSize: data.length,
    })
    assert.equal(intent.status, 201)
    const upload = await context.request.put("/api/v1/uploads/" + intent.payload.data.uploadId + "/content", {
      headers: { Origin: base.origin, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/octet-stream" }, data,
    })
    assert.ok(upload.ok())
    ids.push((await upload.json()).data.bookId)
  }
  await page.close()
  const start = Date.now()
  while (true) {
    const books = (await api.get("/api/v1/books?limit=100")).payload.data
    if (books.length === 100 && books.every(book => book.status === "ready")) break
    assert.ok(Date.now() - start < 40000, "等待封面索引")
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  for (const offset of [365, 364, 210, 190, 92, 91, 90, 89, 24, 19, 14, 11, 10, 7, 6, 4, 2, 1, 0]) {
    const startedAt = day(offset) + "T00:00:00+08:00"
    assert.equal((await api.post("/api/v1/reading/sessions", {
      bookId: ids[0], profile: "web", runId: randomUUID(), durationSeconds: offset === 4 ? 0 : 60,
      startedAt, endedAt: new Date(Date.parse(startedAt) + 60000).toISOString(),
    })).status, 201)
  }
  for (const [i, id] of ids.slice(-12).entries()) {
    const data = { authors: [["林岸", "顾棠", "沈初", "陈河"][i % 4]], subtitle: "沿海手记" }
    assert.equal((await api.requestJson("PATCH", "/api/v1/books/" + id + "/metadata/manual", { data })).status, 200)
  }
  assert.equal((await api.post("/api/v1/books/batch", { action: "finish", bookIds: [ids.at(-2)] })).status, 200)
  console.log("PASS 104 本上传及跨年阅读记录")
}

async function calendar(page, api, name) {
  const year = (await api.get("/api/v1/reading/stats?range=year&tz=Asia%2FShanghai")).payload.data
  const dates = year.recentReadingDates
  assert.deepEqual(dates, [364, 210, 190, 92, 91, 90, 89, 24, 19, 14, 11, 10, 7, 6, 2, 1, 0].map(day))
  assert.equal(year.currentStreak, 3)
  assert.equal(year.longestStreak, 4)
  assert.ok(!Object.hasOwn((await api.get("/api/v1/reading/stats?range=week")).payload.data, "recentReadingDates"))
  await page.goto("/")
  const cells = page.locator("[data-home-streak-day]")
  await cells.nth(364).waitFor()
  assert.equal(await cells.count(), 365)
  assert.equal(await page.locator("[data-home-streak]").innerText(), "3")
  await page.getByText("最长 4 天", { exact: true }).waitFor()
  const layout = await cells.evaluateAll(nodes => nodes.map(n => {
    const r = n.getBoundingClientRect()
    return [n.dataset.homeStreakDay, n.dataset.active, r.left, r.top, r.right]
  }))
  assert.deepEqual(layout.map(row => row[0]), Array.from({ length: 365 }, (_, n) => day(364 - n)))
  assert.deepEqual(layout.filter(row => row[1] === "true").map(row => row[0]), dates)
  assert.equal(new Set(layout.map(row => Math.round(row[3]))).size, 7)
  assert.equal(new Set(layout.map(row => Math.round(row[2]))).size, 53)
  assert.ok(layout.at(-1)[4] <= page.viewportSize().width && layout.at(-1)[2] > 0, "今日应在可视区域")
  await shot(page, name + "-calendar")
  const status = page.locator(".iread-home-streak__status")
  await cells.last().click()
  await status.filter({ hasText: today }).waitFor()
  const active = await status.innerText()
  await cells.nth(360).click()
  await status.filter({ hasText: day(4) }).waitFor()
  assert.notEqual((await status.innerText()).replace(day(4), ""), active.replace(today, ""))
  await cells.nth(360).press("Home")
  await page.waitForFunction(date => document.activeElement?.dataset.homeStreakDay === date, day(364))
  await cells.first().press("End")
  await page.waitForFunction(date => document.activeElement?.dataset.homeStreakDay === date, today)
  console.log("PASS", name, "365 天含今日，空日、跨年、首尾、当前与最长连续")
}

async function view(page, api, mode, columns, ratio) {
  const endpoint = "/api/v1/settings/library"
  const { revision, value } = (await api.get(endpoint)).payload.data
  const result = await api.put(endpoint, {
    schemaVersion: 1, baseRevision: revision, value: { ...value, viewMode: mode, columns, coverRatio: ratio,
      showAuthors: true, showFormat: true, showSubtitle: true, showProgress: true },
  })
  assert.equal(result.status, 200)
  await page.goto("/library")
  await page.locator(mode === "grid" ? ".iread-book-card" : ".iread-book-list__item").first().waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.iread-book-cover[data-cover-state="image"] img').length >= 4)
  await page.evaluate(() => document.fonts.ready)
}

async function run() {
  const context = await browser.newContext(options)
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const initial = (await api.get("/api/v1/books?limit=1")).payload.data
  if (!initial.length) await seed(context, api)
  else assert.ok(initial[0].title.includes(" · ") && process.env.IREAD_REUSE_FIXTURE === "1", "仅限隔离空库")
  for (const mobile of [true, false]) {
    const name = mobile ? "phone" : "desktop"
    const page = await browser.newPage({ ...options, storageState: await context.storageState(), isMobile: mobile,
      hasTouch: mobile, viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 920 } })
    page.setDefaultTimeout(6500)
    if (mobile) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    if (process.argv.includes("--baseline")) {
      await page.goto("/")
      await page.locator("[data-home-streak]").waitFor()
      await shot(page, name + "-old-calendar")
      for (const mode of ["grid", "list"]) {
        await view(page, api, mode, 4, "3:4")
        await shot(page, name + "-old-" + mode)
      }
    } else {
      await calendar(page, api, name)
      await library(page, api, name)
    }
    await page.close()
  }
}

try {
  await run()
} finally {
  await browser.close()
}

async function covers(page, list, ratio) {
  const geometry = await page.locator(".iread-library__results [data-book-card]").evaluateAll(async rows => {
    await Promise.all(rows.slice(0, 4).map(el => el.querySelector("img")?.decode()))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return rows.slice(0, 12).map(row => {
      const el = row.querySelector(".iread-book-cover")
      const img = el.querySelector("img")
      const title = row.querySelector(".iread-book-card__title, .iread-book-list__link")
      const rect = row.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      const css = getComputedStyle(el)
      const t = getComputedStyle(title)
      return {
        top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: box.width, height: box.height,
        image: !!img, ratio: img?.naturalWidth ? img.naturalHeight / img.naturalWidth : null,
        imageWidth: img?.getBoundingClientRect().width, imageHeight: img?.getBoundingClientRect().height,
        bare: css.boxShadow === "none" && css.borderLeftWidth === "0px" &&
          css.backgroundImage === "none" && css.backgroundColor === "rgba(0, 0, 0, 0)",
        single: t.whiteSpace === "nowrap" && t.textOverflow === "ellipsis",
      }
    })
  })
  assert.ok(geometry.length >= 4)
  for (const [index, item] of geometry.entries()) {
    assert.ok(item.single, JSON.stringify(item))
    if (item.ratio) {
      assert.ok(item.bare && Math.abs(item.imageWidth - item.width) < 1 &&
        Math.abs(item.imageHeight - item.width * item.ratio) < 1 && Math.abs(item.height - item.imageHeight) < 1, JSON.stringify(item))
    } else if (!item.image) assert.ok(Math.abs(item.height / item.width - ratio) < 0.03, JSON.stringify(item))
    if (list) assert.ok([40, 48].includes(Math.round(item.width)), JSON.stringify(item))
    for (const prev of geometry.slice(0, index)) {
      if (prev.right > item.left + 1 && prev.left < item.right - 1) assert.ok(prev.bottom <= item.top + 1)
    }
  }
  assert.ok(new Set(geometry.map(item => item.ratio).filter(Boolean)).size >= 2, JSON.stringify(geometry.slice(0, 4)))
  assert.ok(geometry.some(item => !item.image))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  return geometry[0].width
}

async function reachEnd(page, mobile) {
  const root = page.locator(".iread-library__results")
  const cards = root.locator("[data-book-card]")
  const first = await cards.first().getAttribute("data-book-card")
  await page.waitForFunction(() => {
    window.scrollTo(0, document.documentElement.scrollHeight)
    const results = document.querySelector('.iread-library__results[data-windowed="true"]')
    return results && results.lastElementChild?.tagName !== "svg" && !results.querySelector(":scope > svg:last-child") &&
      results.querySelector('[data-book-card]')?.getBoundingClientRect().top <= innerHeight &&
      document.documentElement.scrollHeight - scrollY <= innerHeight + 1
  }, undefined, { polling: 100 })
  assert.ok(await cards.count() < count)
  const last = cards.last()
  assert.notEqual(await last.getAttribute("data-book-card"), first)
  if (mobile) {
    const end = await last.boundingBox()
    const nav = await page.locator(".iread-mobile-nav").boundingBox()
    assert.ok(end.y + end.height <= nav.y + 1, JSON.stringify({ end, nav }))
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await root.locator('[data-book-card="' + first + '"]').waitFor()
}

async function nav(page, mobile) {
  const target = page.locator(".iread-mobile-nav")
  if (!mobile) return target.waitFor({ state: "hidden" })
  const style = () => target.evaluate(el => {
    const css = getComputedStyle(el)
    return [css.position, css.borderTopWidth, css.backdropFilter || css.webkitBackdropFilter, css.backgroundColor, el.getBoundingClientRect().bottom]
  })
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme })
    const [position, line, blur, bg, bottom] = await style()
    assert.ok(position === "fixed" && line === "1px" && blur.includes("blur") && bottom === page.viewportSize().height, JSON.stringify([position, line, blur, bg, bottom]))
  }
  if (engine === "chromium") {
    await page.emulateMedia({ forcedColors: "active" })
    assert.equal((await style())[2], "none")
    await page.emulateMedia({ forcedColors: "none" })
    const cdp = await page.context().newCDPSession(page)
    for (const value of ["reduce", "no-preference"]) {
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value }] })
      assert.equal((await style())[2] === "none", value === "reduce")
    }
    await cdp.detach()
  }
}

async function library(page, api, name) {
  const mobile = name === "phone"
  await view(page, api, "grid", 4, "3:4")
  await nav(page, mobile)
  const width = await covers(page, false, 4 / 3)
  await shot(page, name + "-grid")
  const first = page.locator(".iread-book-card").first()
  assert.equal(await first.locator(".iread-book-card__progress").count(), 0)
  assert.ok(await first.locator(".iread-book-card__badges span").evaluateAll(nodes => nodes.length >= 2 &&
    nodes.every(el => getComputedStyle(el).borderTopWidth === "0px" && getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)")))
  await reachEnd(page, mobile)
  await view(page, api, "grid", 4, "2:3")
  assert.ok(Math.abs(width - await covers(page, false, 1.5)) < 1)
  await view(page, api, "grid", 6, "2:3")
  const narrow = await covers(page, false, 1.5)
  if (!mobile) assert.ok(narrow < width)
  await reachEnd(page, mobile)
  await view(page, api, "list", 4, "2:3")
  await covers(page, true, 1.5)
  await shot(page, name + "-list")
  const rows = page.locator(".iread-book-list__item")
  const row = rows.first()
  const menu = row.locator(".iread-book-list__actions button")
  assert.ok(await row.evaluate(el => {
    const s = getComputedStyle(el)
    const title = getComputedStyle(el.querySelector(".iread-book-list__title"))
    const authors = getComputedStyle(el.querySelector(".iread-book-list__authors"))
    const button = getComputedStyle(el.querySelector("button"))
    return s.boxShadow !== "none" && parseFloat(s.borderRadius) > 0 && Number(title.fontWeight) >= 600 &&
      parseFloat(authors.fontSize) < parseFloat(title.fontSize) && button.borderWidth === "0px" && button.boxShadow === "none" &&
      button.backgroundColor === "rgba(0, 0, 0, 0)" && !/已整理|CBZ|沿海手记/.test(el.innerText)
  }), await row.innerText())
  await rows.nth(1).getByText("已读完").waitFor()
  if (mobile) await menu.tap()
  else await menu.press("Enter")
  await page.getByRole("menu").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("menu").waitFor({ state: "hidden" })
  await menu.waitFor()
  if (!mobile) await page.waitForFunction(() => document.activeElement.closest(".iread-book-list__actions"))
  if (mobile) {
    await button(page, "更多书库操作").tap()
    await page.getByRole("menuitem", { name: "多选" }).tap()
  } else await button(page, "多选").click()
  await row.locator(".iread-book-select").click()
  await page.getByText("已选 1 本", { exact: true }).waitFor()
  await button(page, "退出多选").click()
  await reachEnd(page, mobile)
  console.log("PASS", name, "封面、列表、触控与键盘菜单、多选、切列、104 本长库与底栏")
}
