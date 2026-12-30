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
    const data = { authors: i === 8 ? [] : [["林岸", "顾棠", "沈初", "陈河"][i % 4]], ...(i % 2 ? { subtitle: "沿海手记" } : {}) }
    assert.equal((await api.requestJson("PATCH", "/api/v1/books/" + id + "/metadata/manual", { data })).status, 200)
  }
  assert.equal((await api.post("/api/v1/books/batch", { action: "finish", bookIds: [ids.at(-2)] })).status, 200)
  for (const n of [4, 3, 1]) {
    const closedAt = new Date(Date.now() - 60000 * n).toISOString()
    assert.equal((await api.put("/api/v1/books/" + ids.at(-n) + "/last-closed", { closedAt })).status, 204)
  }
  console.log("PASS 104 本上传及跨年阅读记录")
}

async function calendar(page, api, name, days) {
  const year = (await api.get("/api/v1/reading/stats?range=year&tz=Asia%2FShanghai")).payload.data
  const dates = year.recentReadingDates
  assert.deepEqual(dates, [364, 210, 190, 92, 91, 90, 89, 24, 19, 14, 11, 10, 7, 6, 2, 1, 0].map(day))
  assert.equal(year.currentStreak, 3)
  assert.equal(year.longestStreak, 4)
  assert.ok(!Object.hasOwn((await api.get("/api/v1/reading/stats?range=week")).payload.data, "recentReadingDates"))
  await page.goto("/")
  const cells = page.locator("[data-home-streak-day]")
  await cells.nth(days - 1).waitFor()
  await page.locator('[data-home-streak="3"]').waitFor()
  assert.equal(await cells.count(), days)
  assert.equal(await page.locator("[data-home-streak]").innerText(), "3")
  await page.getByText("最长 4 天", { exact: true }).waitFor()
  const layout = await cells.evaluateAll(nodes => nodes.map(n => {
    const r = n.getBoundingClientRect()
    return [n.dataset.homeStreakDay, n.dataset.active, r.left, r.top, r.right]
  }))
  assert.deepEqual(layout.map(row => row[0]), Array.from({ length: days }, (_, n) => day(days - 1 - n)))
  assert.deepEqual(layout.filter(row => row[1] === "true").map(row => row[0]), dates.filter(date => date >= day(days - 1)))
  assert.equal(new Set(layout.map(row => Math.round(row[3]))).size, 7)
  const weeks = new Set(layout.map(row => Math.round(row[2]))).size
  if (days === 30) {
    assert.ok([5, 6].includes(weeks))
    assert.ok(await page.locator(".iread-home-streak__scroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(layout[0][2] >= 0)
  } else assert.equal(weeks, 53)
  assert.ok(layout.at(-1)[4] <= page.viewportSize().width && layout.at(-1)[2] > 0, "今日应在可视区域")
  await cells.last().scrollIntoViewIfNeeded()
  await shot(page, name + "-calendar")
  await edge(page.locator(".iread-home-widget").first())
  await edge(page.locator(".iread-home__continue").first())
  const status = page.locator(".iread-home-streak__status")
  await cells.last().click()
  await status.filter({ hasText: today }).waitFor()
  const active = await status.innerText()
  await cells.nth(days - 5).click()
  await status.filter({ hasText: day(4) }).waitFor()
  assert.notEqual((await status.innerText()).replace(day(4), ""), active.replace(today, ""))
  await cells.nth(days - 5).press("Home")
  await page.waitForFunction(date => document.activeElement?.dataset.homeStreakDay === date, day(days - 1))
  await cells.first().press("End")
  await page.waitForFunction(date => document.activeElement?.dataset.homeStreakDay === date, today)
  console.log("PASS", name, days, "天含今日，空日、跨年、首尾、当前与最长连续")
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
  if (!process.argv.includes("--baseline")) {
    const latest = (await api.get("/api/v1/books?limit=1")).payload.data[0]
    const path = "/api/v1/books/" + latest.bookId
    const mark = await api.put(path + "/annotations", {
      fileVersion: (await api.get(path)).payload.data.fileVersion, rects: [], locatorType: "comic-page",
      locatorPayload: { locatorVersion: 1, page: 1, pageOffset: 0, direction: "rtl", mode: "double", fit: "width" },
      field: "saved", value: true,
    })
    assert.equal(mark.status, 200)
  }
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
      await calendar(page, api, name, mobile ? 30 : 365)
      await homeCovers(page, name)
      await library(page, api, name)
    }
    await page.close()
  }
  if (process.argv.includes("--baseline")) return
  for (const [name, width, height, touch, app] of [
    ["mobile", 320, 740, true, false], ["tablet", 1080, 820, true, false],
    ["installed", 1440, 900, false, true], ["narrow", 520, 820, false, false],
  ]) {
    const page = await browser.newPage({ ...options, storageState: await context.storageState(), isMobile: touch, hasTouch: touch, viewport: { width, height } })
    page.setDefaultTimeout(6500)
    if (app) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    await calendar(page, api, name, name === "narrow" ? 365 : 30)
    if (app) {
      const days = page.locator(".iread-home-streak__day")
      const cell = await days.first().boundingBox()
      assert.ok(cell.height > 0 && cell.width <= 72, JSON.stringify(cell))
      const tops = await page.locator(".iread-home-widget").evaluateAll(cards => cards.map(c => c.getBoundingClientRect().top))
      assert.ok(tops.length === 4 && Math.max(...tops) - Math.min(...tops) <= 1, JSON.stringify(tops))
    }
    if (touch) {
      await page.setViewportSize({ width: height, height: width })
      await page.locator('[data-home-streak-day]').last().scrollIntoViewIfNeeded()
      assert.ok(await page.locator(".iread-home-streak__scroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    }
    if (name === "mobile" || name === "narrow") await yearBoundary(page, name === "mobile" ? 30 : 365)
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
      const anchor = row.querySelector(".iread-book-card__anchor")?.getBoundingClientRect()
      const dots = row.querySelector(".iread-book-card__actions button")?.getBoundingClientRect()
      const t = getComputedStyle(title)
      return {
        top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: box.width, height: box.height,
        centered: anchor && dots && Math.abs((anchor.left + anchor.right - box.left - box.right) / 2) < 1 &&
          Math.abs((anchor.top + anchor.bottom - box.top - box.bottom) / 2) < 1 &&
          Math.abs(dots.x + dots.width / 2 - (anchor.left + anchor.width / 2)) <= anchor.width / 2 &&
          Math.abs(dots.y + dots.height / 2 - (anchor.top + anchor.height / 2)) <= anchor.height / 2,
        drawing: anchor && [anchor.width, anchor.height],
        image: !!img, ratio: img?.naturalWidth ? img.naturalHeight / img.naturalWidth : null,
        imageWidth: img?.getBoundingClientRect().width, imageHeight: img?.getBoundingClientRect().height,
        bare: css.boxShadow === "none" && css.borderLeftWidth === "0px" &&
          css.backgroundImage === "none" && css.backgroundColor === "rgba(0, 0, 0, 0)",
        fit: img && getComputedStyle(img).objectFit, position: img && getComputedStyle(img).objectPosition,
        lines: [".iread-book-card__title", ".iread-book-card__authors", ".iread-book-card__badges", ".iread-book-card__progress"]
          .map(sel => row.querySelector(sel)?.getBoundingClientRect().top ?? null),
        single: t.whiteSpace === "nowrap" && t.textOverflow === "ellipsis",
      }
    })
  })
  assert.ok(geometry.length >= 4)
  for (const [index, item] of geometry.entries()) {
    assert.ok(item.single, JSON.stringify(item))
    assert.ok(Math.abs(item.width - geometry[0].width) < 1 && Math.abs(item.height - geometry[0].height) < 1, JSON.stringify(item))
    assert.ok(Math.abs(item.height / item.width - ratio) < 0.03, JSON.stringify(item))
    if (!list) {
      assert.ok(item.centered, JSON.stringify(item))
      if (item.ratio) {
        const width = Math.min(item.width, item.height / item.ratio)
        assert.ok(Math.abs(item.drawing[0] - width) < 1.5 && Math.abs(item.drawing[1] - width * item.ratio) < 1.5, JSON.stringify(item))
      }
    }
    if (item.ratio) {
      assert.ok(item.bare && Math.abs(item.imageWidth - item.width) < 1 &&
        item.fit === "contain" && item.position === "50% 50%" && Math.abs(item.height - item.imageHeight) < 1, JSON.stringify(item))
    }
    if (list) assert.ok([40, 48].includes(Math.round(item.width)), JSON.stringify(item))
    for (const prev of geometry.slice(0, index)) {
      if (!list && Math.abs(prev.top - item.top) < 1) {
        for (const [line, y] of item.lines.entries()) {
          const other = prev.lines[line]
          if (y !== null && other !== null) assert.ok(Math.abs(y - other) < 1, JSON.stringify({ item, prev }))
        }
      }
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

async function edge(locator, nested = false) {
  const surface = await locator.evaluate(el => {
    const style = getComputedStyle(el)
    const borders = ["Top", "Right", "Bottom", "Left"].filter(side =>
      parseFloat(style["border" + side + "Width"]) > 0 && style["border" + side + "Color"] !== "rgba(0, 0, 0, 0)")
    return { borders, shadow: style.boxShadow, color: style.backgroundColor }
  })
  assert.ok(!surface.borders.length && !surface.shadow.includes("inset") && (nested
    ? surface.shadow === "none"
    : surface.shadow !== "none" && surface.color !== "rgba(0, 0, 0, 0)"), JSON.stringify([locator.toString(), surface]))
}

async function nav(page, mobile) {
  const target = page.locator(".iread-mobile-nav")
  if (!mobile) return target.waitFor({ state: "hidden" })
  const style = () => target.evaluate(el => {
    const css = getComputedStyle(el)
    const alpha = color => {
      const ctx = document.createElement("canvas").getContext("2d")
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[3] / 255
    }
    return [css.position, css.borderTopWidth, css.backdropFilter || css.webkitBackdropFilter,
      alpha(css.backgroundColor), el.getBoundingClientRect().bottom, alpha(css.borderTopColor)]
  })
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, colorScheme === "dark")
    const [position, line, blur, bg, bottom, edge] = await style()
    assert.ok(Math.abs(bg - (colorScheme === "dark" ? .68 : .64)) < .012 && Math.abs(edge - .08) < .012, JSON.stringify([colorScheme, bg, edge]))
    assert.ok(position === "fixed" && line === "1px" && blur.includes("blur(20px)") && bottom === page.viewportSize().height, JSON.stringify([position, line, blur, bg, bottom]))
  }
  if (engine === "chromium") {
    await page.emulateMedia({ forcedColors: "active" })
    assert.deepEqual((await style()).slice(2, 4), ["none", 1])
    await page.emulateMedia({ forcedColors: "none" })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 28 } })
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector(".iread-mobile-nav")).paddingBottom) >= 28)
    for (const value of ["reduce", "no-preference"]) {
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value }] })
      assert.equal((await style())[2] === "none", value === "reduce")
      if (value === "reduce") assert.equal((await style())[3], 1)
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
  const actions = first.locator(".iread-book-card__actions button")
  if (mobile) await actions.tap()
  else await actions.click()
  await page.getByRole("menuitem", { name: "下载原件" }).waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("menu").waitFor({ state: "hidden" })
  await first.locator(".iread-book-card__cover-link").click()
  await page.waitForURL(url => url.pathname.startsWith("/books/"))
  await page.goBack()
  await first.waitFor()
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
  await view(page, api, "list", 4, "3:4")
  await covers(page, true, 4 / 3)
  await view(page, api, "list", 4, "original")
  await covers(page, true, 1.5)
  await shot(page, name + "-list")
  await edge(page.locator(".iread-book-list__item").first())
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
  await page.emulateMedia({ colorScheme: "dark" })
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"))
  await edge(row)
  await shot(page, name + "-dark-list")
  await page.goto("/settings?group=backups")
  await page.getByText("迁移标签与收藏", { exact: true }).waitFor()
  await edge(page.locator(".iread-settings__panel > .iread-settings-section").first())
  await shot(page, name + "-dark-backups")
  await page.goto("/library?downloaded=1")
  await edge(page.locator(".iread-download-status").first())
  await edge(page.locator(".iread-download-management"))
  await page.locator(".iread-download-management summary").click()
  await edge(page.locator(".iread-download-management .iread-settings-section"), true)
  await page.goto("/excerpts")
  await edge(page.locator(".iread-excerpts__toolbar"))
  await edge(page.locator(".iread-annotation-list > li").first())
  await shot(page, name + "-excerpts")
  console.log("PASS", name, "封面、列表、触控与键盘菜单、多选、切列、104 本长库与底栏")
}

// 仅固定浏览器时钟和年统计返回，跨年、闰日不依赖测试机当前日期。
async function yearBoundary(page, days) {
  const range = "**/api/v1/reading/stats?**"
  for (const [end, earlier] of [["2025-01-02", "2024-12-31"], ["2024-03-01", "2024-02-29"]]) {
    await page.clock.setFixedTime(new Date(end + "T08:00:00+08:00"))
    await page.route(range, async route => {
      if (new URL(route.request().url()).searchParams.get("range") !== "year") return route.continue()
      const response = await route.fetch()
      const json = await response.json()
      json.data.recentReadingDates = [earlier, end]
      await route.fulfill({ response, json })
    })
    await page.goto("/")
    const daysShown = page.locator("[data-home-streak-day]")
    await daysShown.nth(days - 1).waitFor()
    assert.equal(await daysShown.count(), days)
    const marked = page.locator('[data-home-streak-day][data-active="true"]')
    await marked.nth(1).waitFor()
    assert.deepEqual(await marked.evaluateAll(days => days.map(el => el.dataset.homeStreakDay)), [earlier, end])
    await marked.first().click()
    await page.getByRole("status").filter({ hasText: earlier + " · 有阅读" }).waitFor()
    await page.unroute(range)
  }
}

async function homeCovers(page, name) {
  for (const selector of [".iread-home__continue", "[data-home-recent]"]) {
    const covers = page.locator(selector + " .iread-book-cover")
    await covers.first().scrollIntoViewIfNeeded()
    await covers.first().waitFor()
    const slots = await covers.evaluateAll(nodes => nodes.map(el => {
      const r = el.getBoundingClientRect()
      const img = el.querySelector("img")
      const css = img ? getComputedStyle(img) : null
      return [r.width, r.height, css?.objectFit, css?.objectPosition]
    }))
    for (const [w, h, fit, position] of slots) {
      assert.ok(Math.abs(h - 1.5 * w) < 1, JSON.stringify(slots))
      if (fit) assert.ok(fit === "contain" && position === "50% 50%")
    }
    if (selector === "[data-home-recent]") {
      assert.ok(slots.every(([w]) => Math.abs(slots[0][0] - w) < 1))
      await shot(page, name + "-recent")
    }
  }
  await page.goto("/library?manage=batch")
  const rows = page.locator(".iread-organize .iread-offline-library__list li")
  await rows.nth(4).waitFor()
  const slots = await rows.evaluateAll(nodes => nodes.slice(0, 5).map(row => {
    const label = row.querySelector("label")
    const cover = label.querySelector("img")
    const r = cover?.getBoundingClientRect()
    return { x: label.querySelector("strong").getBoundingClientRect().x, img: !!r,
      width: r?.width, height: r?.height, fit: cover && getComputedStyle(cover).objectFit }
  }))
  assert.ok(slots.every(s => Math.abs(s.x - slots[0].x) < 1 && (!s.img ||
    (s.fit === "contain" && Math.abs(s.width * 1.5 - s.height) < 1))), JSON.stringify(slots))
  await shot(page, name + "-batch")
  for (const index of [0, 1, 2]) {
    await rows.nth(index).getByRole("link", { name: "详情" }).click()
    const detail = page.locator(".iread-book-cover--detail").first()
    await detail.waitFor()
    await edge(page.locator(".iread-book__summary").first())
    if (!index) await shot(page, name + "-detail")
    assert.ok(await detail.evaluate(el => {
      const r = el.getBoundingClientRect()
      const img = el.querySelector("img")
      return Math.abs(r.height - 1.5 * r.width) < 1 && (!img || getComputedStyle(img).objectFit === "contain")
    }))
    await page.goBack()
    await rows.first().waitFor()
  }
}
