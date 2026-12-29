import assert from "node:assert/strict"
import { chromium } from "playwright"

import { createAuthenticatedStorageState } from "./auth-helpers.mjs"
import { buildReaderEpub } from "./reader-improvements-fixtures.mjs"

const baseURL = process.env.IREAD_UPLOAD_DETAIL_BASE
assert.ok(baseURL && new URL(baseURL).hostname === "127.0.0.1", "必须指定独立的本地空库")
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const issues = []
const shots = process.env.IREAD_LAYOUT_SHOTS
const content = "**/api/v1/uploads/*/content"
const dimensions = [[2560, 1232], [1440, 900], [1280, 800], [1024, 768], [768, 900], [390, 844], [320, 640]]

async function fits(panel, selector, label) {
  const overflow = await panel.evaluate((element, match) => {
    const box = element.getBoundingClientRect()
    const errors = []
    for (const item of [element, ...element.querySelectorAll(match)]) {
      const rect = item.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      if (rect.left < Math.max(0, box.left) - 1 || rect.right > Math.min(innerWidth, box.right) + 1 ||
          (item.clientWidth && item.scrollWidth > item.clientWidth + 1)) {
        errors.push([item.dataset.slot || item.className || item.tagName, Math.round(rect.right), Math.round(box.right), item.scrollWidth, item.clientWidth])
      }
    }
    return errors.slice(0, 4)
  }, selector)
  if (overflow.length) issues.push([label, overflow])
}

async function activate(action) {
  await action.scrollIntoViewIfNeeded()
  const visible = await action.evaluate(el => {
    const box = el.getBoundingClientRect()
    const y = box.y + box.height / 2
    return [box.left + 4, box.right - 4].every(x => el.contains(document.elementFromPoint(x, y)))
  })
  if (!visible) issues.push(["按钮边缘被遮挡", await action.innerText()])
  await action.click()
}

async function upload(page, width) {
  await page.goto("/library")
  await page.locator(".iread-topbar__upload").click()
  const input = page.getByLabel("选择要上传的图书文件")
  const viewport = page.locator(".iread-upload__scroll [data-slot=scroll-area-viewport]")
  const filename = id => width + "-" + id + "-" + "Filename".repeat(19) + ".epub"
  const file = id => ({
    name: filename(id),
    mimeType: "application/epub+zip",
    buffer: buildReaderEpub({ title: "布局测试 " + width + "-" + id }),
  })
  const row = id => page.locator(".iread-upload__item").filter({ hasText: filename(id) })
  const link = id => row(id).getByRole("link", { name: "查看详情" })
  const queue = ".iread-upload__item, .iread-upload__item-info *, .iread-upload__item-actions, button, a"
  await input.setInputFiles(file(0))
  await link(0).waitFor()
  await page.waitForFunction(() => document.getAnimations().every(a => a.effect.getTiming().iterations === Infinity || a.playState !== "running"))
  assert.equal(await row(0).locator(".iread-upload__item-title").getAttribute("title"), filename(0))
  await fits(viewport, queue, width + " 单项")
  if (shots) await page.screenshot({ path: shots + "/upload-" + width + ".png" })
  if (width === 320) {
    await page.setViewportSize({ width: 390, height: 844 })
    await fits(viewport, queue, "390 单项")
    if (shots) await page.screenshot({ path: shots + "/upload-390.png" })
    await page.setViewportSize({ width: 320, height: 640 })
  }
  const disclosure = row(0).locator("summary")
  const name = disclosure.locator("span")
  assert.ok(await name.evaluate(el => el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1))
  if (width < 768) await disclosure.tap()
  else await disclosure.press("Enter")
  await row(0).locator("details[open]").waitFor()
  assert.ok(await name.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1))
  await fits(viewport, queue, width + " 展开文件名")
  await disclosure.press("Space")
  assert.equal(await row(0).locator("details[open]").count(), 0)
  await page.route(content, route => route.abort("failed"), { times: 1 })
  await input.setInputFiles(file(1))
  const retry = row(1).getByRole("button", { name: "重试" })
  await retry.waitFor()
  await fits(viewport, queue, width + " 重试")
  await activate(retry)
  await link(1).waitFor()
  const gate = Promise.withResolvers()
  await page.route(content, async route => {
    await gate.promise
    await route.continue().catch(() => {})
  }, { times: 1 })
  const pending = page.waitForRequest(content)
  await input.setInputFiles(file(2))
  await pending
  try {
    await activate(row(2).getByRole("button", { name: "取消上传" }))
    await row(2).getByText(/已取消/).waitFor()
  } finally {
    gate.resolve()
  }
  await page.route(content, route => route.abort("failed"), { times: 2 })
  await input.setInputFiles([3, 4].map(file))
  const summary = page.locator(".iread-upload-summary")
  await summary.getByText("失败 2", { exact: true }).waitFor()
  await activate(summary.getByRole("button", { name: /重试上传失败项/ }))
  await link(3).waitFor()
  await link(4).waitFor()
  await summary.getByText("失败 2", { exact: true }).waitFor({ state: "detached" })
  await input.setInputFiles([5, 6, 7, 8].map(file))
  await link(8).waitFor()
  if (!await viewport.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight > 0)) issues.push(["队列不滚动", width])
  await fits(viewport, queue, width + " 滚动队列")
  await link(8).scrollIntoViewIfNeeded()
  await fits(viewport, queue, width + " 滚动后")
  if (shots) await page.screenshot({ path: shots + "/queue-" + width + ".png" })
  const href = await link(8).getAttribute("href")
  await activate(link(8))
  await page.waitForURL(href)
  await page.locator(".iread-book__sidebar").waitFor()
}

async function detail(page, width, height) {
  await page.setViewportSize({ width, height })
  const panel = page.locator(".iread-book__sidebar")
  const action = name => panel.getByRole("button", { name, exact: true })
  await action("生成一次性取书码").waitFor()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  if (shots) await page.screenshot({ path: shots + "/detail-" + width + ".png", fullPage: true })
  if (width === 1440) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await page.waitForFunction(() => window.scrollY > 0 && window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1)
    const layer = await page.evaluate(() => {
      const style = getComputedStyle(document.body, "::before")
      return [style.position, style.height, style.backgroundImage.match(/radial-gradient/g)?.length]
    })
    assert.deepEqual(layer, ["fixed", height + "px", 5])
    if (shots) await page.screenshot({ path: shots + "/detail-bottom.png" })
    await page.evaluate(() => window.scrollTo(0, 0))
  }
  await fits(panel, "section, dl, dt, dd, button, p, code, a, [data-book-offline]", width + " 资料")
  await fits(page.locator("html"), ".iread-book__layout, .iread-book__sidebar, .iread-book__overview", width + " 页面")
  if (![2560, 320].includes(width)) return
  await activate(action("设为私密"))
  await activate(action("取消私密"))
  await action("设为私密").waitFor()
  await activate(action("生成一次性取书码"))
  await panel.getByLabel("Kobo 取书码").waitFor()
  await fits(panel, "code, button", width + " 取书")
  await activate(action("隐藏取书码"))
  await activate(action("下载到本机"))
  await action("移除本机副本").waitFor({ timeout: 30000 })
  await fits(panel, "[data-book-offline], button, a", width + " 已下载")
  await activate(action("移除本机副本"))
  await action("下载到本机").waitFor()
}

try {
  const storageState = await createAuthenticatedStorageState(browser, baseURL)
  for (const mobile of [false, true]) {
    const sizes = dimensions.filter(([width]) => (width < 768) === mobile)
    const [width, height] = sizes[0]
    const context = await browser.newContext({ baseURL, storageState, viewport: mobile ? { width: 320, height: 640 } : { width, height }, isMobile: mobile, hasTouch: mobile })
    context.setDefaultTimeout(10000)
    const page = await context.newPage()
    await upload(page, mobile ? 320 : width)
    for (const size of sizes) await detail(page, ...size)
    await context.close()
  }
  assert.deepEqual(issues, [])
  console.log("上传弹窗和抽屉、重试、取消、滚动、详情七档宽度、隐私、Kobo、离线下载和移除通过")
} finally {
  if (issues.length) console.error(JSON.stringify(issues))
  await browser.close()
}
