import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"

const connectionPath = process.env.IREAD_READER_FIX_CONNECTION
assert.ok(connectionPath?.startsWith("/tmp/"), "请提供隔离的 EPUB 阅读测试连接")
const fixture = JSON.parse(readFileSync(connectionPath, "utf8"))
assert.equal(new URL(fixture.webBase).hostname, "127.0.0.1")
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

function geometry(page) {
  return page.evaluate(() => {
    const renderer = document.querySelector("foliate-view").renderer
    const { doc, index } = renderer.getContents()[0]
    const frame = doc.defaultView.frameElement
    const frameRect = frame.getBoundingClientRect()
    const container = frame.parentElement.parentElement
    const viewport = container.getBoundingClientRect()
    const host = renderer.getBoundingClientRect()
    const paragraph = Array.from(doc.querySelectorAll("p[id]")).find(node => {
      const rect = node.getBoundingClientRect()
      return frameRect.top + rect.bottom > viewport.top + 1 && frameRect.top + rect.top < viewport.bottom
    })
    return {
      chapter: index,
      flow: renderer.getAttribute("flow"),
      margin: Number.parseFloat(renderer.getAttribute("margin")),
      top: viewport.top - host.top,
      bottom: host.bottom - viewport.bottom,
      height: viewport.height,
      hostHeight: host.height,
      columnWidth: Number.parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).columnWidth),
      offset: container.scrollTop,
      paragraph: paragraph?.id ?? null,
    }
  })
}

function assertInsets({ top, bottom, height, hostHeight, margin }, percent) {
  assert.equal(margin, Math.round(hostHeight * percent / 100))
  assert.ok(Math.abs(top - margin) <= 1 && Math.abs(bottom - margin) <= 1,
    "顶部与底部留白应对称")
  assert.ok(Math.abs(height + top + bottom - hostHeight) <= 1)
}

try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({
      baseURL: fixture.webBase,
      storageState: fixture.statePath,
      viewport: { width, height: 900 },
      isMobile: width < 768,
      hasTouch: width < 768,
      serviceWorkers: "block",
    })
    try {
      const page = await context.newPage()
      await page.goto("/read/" + fixture.bookId)
      const ready = page.locator("[data-reader-engine-ready]")
      const panel = page.getByRole("button", { name: "阅读设置", exact: true })
      const waitSaved = () => page.locator('[data-reader-autosave="saved"]').waitFor()
      const tab = name => page.getByRole("tab", { name, exact: true }).click()
      const choose = async (field, name) => {
        await page.locator("#reader-setting-reflow-" + field).click()
        await page.getByRole("option", { name, exact: true }).click()
        await waitSaved()
      }
      const horizontal = page.getByRole("slider", { name: "最小左右留白", exact: true })
      const vertical = page.getByRole("slider", { name: "上下页边距", exact: true })
      const hint = page.getByText(/当前正文宽度受上限限制/)
      await ready.waitFor()
      await panel.click()
      await tab("排版")
      await choose("maxWidth", "50ch")
      await horizontal.press("Home")
      await waitSaved()
      const narrowCap = await geometry(page)
      if (width === 1440) await hint.waitFor()
      else assert.equal(await hint.count(), 0)
      await horizontal.press("End")
      await waitSaved()
      const increasedHorizontal = await geometry(page)
      if (width === 1440) assert.equal(increasedHorizontal.columnWidth, narrowCap.columnWidth)
      else assert.ok(increasedHorizontal.columnWidth < narrowCap.columnWidth)
      await choose("maxWidth", "自动")
      await hint.waitFor({ state: "hidden" })
      const automaticWidth = (await geometry(page)).columnWidth
      await horizontal.press("Home")
      await waitSaved()
      assert.ok((await geometry(page)).columnWidth > automaticWidth)

      await vertical.press("Home")
      await waitSaved()
      const paginated = await geometry(page)
      assert.equal(paginated.flow, "paginated")
      assertInsets(paginated, 0)
      await vertical.press("End")
      await waitSaved()
      assertInsets(await geometry(page), 12)

      await tab("翻页")
      await choose("pagination", "滚动")
      await tab("排版")
      await vertical.press("Home")
      await waitSaved()
      assertInsets(await geometry(page), 0)
      await page.evaluate(() => {
        const { doc } = document.querySelector("foliate-view").renderer.getContents()[0]
        const target = doc.getElementById("p16").getBoundingClientRect()
        doc.defaultView.frameElement.parentElement.parentElement.scrollTop = target.top + target.height / 2
      })
      const before = await geometry(page)
      assert.equal(before.flow, "scrolled")
      assert.equal(before.paragraph, "p16")
      await vertical.press("End")
      await vertical.press("ArrowLeft")
      await vertical.press("End")
      await waitSaved()
      const adjusted = await geometry(page)
      assertInsets(adjusted, 12)
      assert.equal(adjusted.chapter, before.chapter)
      assert.equal(adjusted.paragraph, before.paragraph)
      assert.ok(adjusted.offset > 0)
      assert.ok(Math.abs(adjusted.offset - before.offset) <= 1, "横排章节应保留原来的滚动偏移")
      const profile = width < 768 ? "mobile" : "web"
      const response = await context.request.get("/api/v1/books/" + fixture.bookId + "/reader-overrides?profile=" + profile)
      assert.ok(response.ok())
      const saved = (await response.json()).data.overrides.reflow
      assert.equal(saved.pagination, "scroll")
      assert.equal(saved.verticalMargin, 12)

      await page.reload()
      await ready.waitFor()
      const reopened = await geometry(page)
      assert.equal(reopened.flow, "scrolled")
      assertInsets(reopened, 12)
      console.log("PASS " + width + "px 宽度提示、分页留白、滚动保留 " + adjusted.paragraph + " 和重开")
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
