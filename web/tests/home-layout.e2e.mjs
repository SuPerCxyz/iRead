import assert from "node:assert/strict"
import { chromium } from "playwright"
import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_LAYOUT_URL ?? "http://127.0.0.1")
assert.ok(base.hostname === "127.0.0.1" && base.port && !["8080", "8081"].includes(base.port))
const browser = await chromium.launch()
try {
  const setup = await browser.newContext({ baseURL: base.origin })
  const api = new AuthedApi(setup.request, base.origin)
  await ensureAdmin(api, base.origin)
  assert.equal((await api.get("/api/v1/books?limit=1")).payload.data.length, 0)
  for (let n = 1; n <= 10; n++) {
    await uploadFixture(base, api, "txt", Buffer.from("测试书目 第" + n + "本\n\n静静阅读。"))
  }
  const storageState = await setup.storageState()
  for (const [width, installed] of [[390, true], [430, true], [375, false], [1380, false]]) {
    const touch = width < 768
    const page = await browser.newPage({ baseURL: base.origin, storageState, viewport: { width, height: 844 },
      hasTouch: touch, isMobile: touch, serviceWorkers: "block" })
    page.setDefaultTimeout(6500)
    if (installed) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
    await page.goto("/")
    await page.locator("#home-stats-title").waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.getByText("计划与回顾").count(), 0)
    assert.equal(await page.getByText("今日更新").count(), 0)
    const metrics = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      const last = rect("[data-home-recent] article:last-child .iread-book-card__title")
      const stats = rect("#home-stats-title")
      const recent = rect("[data-home-recent]")
      return { gap: stats.top - last.bottom, rowGap: stats.top - recent.bottom, row: recent.height }
    })
    assert.ok(metrics.gap > 0 && metrics.gap < 42, JSON.stringify(metrics))
    assert.ok(metrics.rowGap > 0 && metrics.rowGap <= 40)
    console.log(width, installed ? "PWA" : "browser", metrics)
    await page.goto("/library")
    const works = page.getByRole("link", { name: "作品版本", exact: true })
    await (touch ? works.tap() : works.click())
    const title = page.getByRole("heading", { name: "作品版本", exact: true })
    await title.waitFor()
    await page.keyboard.press("Tab")
    await title.focus()
    assert.equal(await title.evaluate(el => getComputedStyle(el).outlineStyle), "none")
    await page.keyboard.press("Tab")
    assert.ok(await page.evaluate(() => document.activeElement.matches("a:focus-visible") &&
      getComputedStyle(document.activeElement).outlineStyle !== "none"))
    if (installed && width === 390) {
      await page.evaluate(() => localStorage.setItem("iread.paper.v1", JSON.stringify({
        order: ["stats", "daily", "updates", "recent", "continue"], hidden: ["stats", "updates", "recent", "continue"],
        name: "只看计划", icon: "",
      })))
      await page.goto("/")
      await page.getByRole("link", { name: "调整首页" }).click()
      await page.getByRole("checkbox", { name: "最近添加" }).check()
      await page.getByRole("button", { name: "保存书房外观" }).click()
      await page.getByText("已在本机保存").waitFor()
      await page.goto("/")
      await page.locator("#home-recent-title").waitFor()
      assert.equal(await page.locator("#home-stats-title").isVisible(), false)
    }
    if (installed) {
      await page.evaluate(() => localStorage.setItem("iread.paper.v1", JSON.stringify({
        order: ["stats", "daily", "updates", "recent", "continue"], hidden: ["daily", "updates", "continue"],
        name: "林间", icon: "", tint: false,
      })))
      await page.goto("/")
      await page.locator("#home-recent-title").waitFor()
      assert.ok(await page.evaluate(() => {
        const stats = document.querySelector('[aria-labelledby="home-stats-title"]').getBoundingClientRect()
        const recent = document.querySelector('[aria-labelledby="home-recent-title"]').getBoundingClientRect()
        return recent.top - stats.bottom === 20
      }))
      await page.goto("/settings?group=appearance")
      await page.getByRole("button", { name: "保存书房外观" }).click()
      await page.getByText("已在本机保存").waitFor()
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("iread.paper.v1")))
      assert.deepEqual(saved.order, ["stats", "updates", "recent", "continue"])
      assert.deepEqual(saved.hidden, ["updates", "continue"])
      assert.equal(saved.name, "林间")
      assert.equal(saved.tint, false)
    }
    if (width === 1380 || width === 375) {
      await page.goto("/settings?group=appearance")
      await page.getByRole("button", { name: "青瓷", exact: true }).click()
      await page.locator('[data-settings-status="saved"]').waitFor()
      await page.goto("/")
      await page.locator("#home-stats-title").waitFor()
      for (const mode of ["light", "dark"]) {
        await page.emulateMedia({colorScheme: mode})
        await page.waitForFunction(tone => document.documentElement.dataset.palette === "celadon" &&
          document.documentElement.classList.contains("dark") === (tone === "dark"), mode)
        await page.evaluate(() => Promise.all(document.getAnimations().filter(a =>
          a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))))
        const layers = await page.evaluate(() => {
          const background = selector => {
            const el = document.querySelector(selector)
            return el && getComputedStyle(el).backgroundColor
          }
          return [background(".iread-inset"), background(".iread-topbar"), background('[data-slot="sidebar-inner"]')]
        })
        console.log(mode, layers)
        assert.equal(layers[0], "rgba(0, 0, 0, 0)")
        assert.match(layers[1], /0\.45/)
        if (!touch) assert.match(layers[2], /0\.4/)
        if (process.env.IREAD_PANEL_SHOTS) await page.screenshot({
          path: process.env.IREAD_PANEL_SHOTS + "/home-" + width + "-" + mode + ".png", animations:"disabled",
        })
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
}
