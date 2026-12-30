import assert from "node:assert/strict"

import { accountMenuButton } from "./auth-helpers.mjs"
import { pdfFixture } from "./reader-file-fixtures.mjs"

async function upload(page, width) {
  await page.locator(".iread-topbar__upload").click()
  const dialog = page.getByRole("dialog", { name: "上传图书" })
  const picker = dialog.locator('input[type="file"]').first()
  await picker.setInputFiles(width === 1024 ? {
    name: "航行日志.pdf", mimeType: "application/pdf", buffer: pdfFixture(),
  } : {
    name: "航行日志.txt", mimeType: "text/plain", buffer: Buffer.from("小岛的早晨，海风吹过码头。"),
  })
  const details = await dialog.getByRole("link", { name: "查看详情" }).first().getAttribute("href")
  assert.ok(details?.startsWith("/books/"))
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "hidden" })
  return details.split("/").at(-1)
}

async function verifyTopbar(page, username, width) {
  const trigger = accountMenuButton(page)
  await trigger.waitFor()
  assert.equal(await trigger.getAttribute("aria-label"), "账号菜单，" + username)
  await page.waitForFunction(() => document.querySelector(".iread-account-trigger img")?.naturalWidth > 0)
  const image = trigger.locator("img")
  assert.equal(await image.getAttribute("src"), "/api/v1/auth/avatar")
  assert.equal((await image.boundingBox()).width, 32)
  assert.equal(await page.locator(".iread-topbar").count(), 1)
  assert.equal(await page.locator(".iread-topbar__upload + .iread-account-trigger:last-child").count(), 1)
  assert.ok(await page.locator(".iread-topbar").evaluate(bar =>
    bar.scrollWidth <= bar.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1), "顶栏宽度 " + width)
  const crumb = page.locator(".iread-topbar [data-slot=breadcrumb-page]")
  assert.ok(await crumb.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "页面名称被截断 " + width)
  await trigger.press("Enter")
  const menu = page.getByRole("menu")
  await menu.getByText(username, { exact: true }).waitFor()
  await menu.getByText("OIDC 登录").waitFor()
  assert.equal(await menu.locator("img, .iread-account-avatar").count(), 0)
  assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
  assert.ok(await menu.locator("bdi").evaluate(el => el.scrollWidth <= el.clientWidth))
  const box = await menu.boundingBox()
  assert.equal(box.width, 176)
  assert.ok(box.x >= 0 && box.x + box.width <= width + 1)
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.activeElement?.classList.contains("iread-account-trigger"))
}

async function verifySelectedLink(nav, name) {
  const current = nav.locator('[data-sidebar="menu-button"][aria-current="page"]').filter({ hasText: name })
  await current.waitFor()
  assert.equal(await current.innerText(), name)
  const state = await current.evaluate(async link => {
    // 路由更新先于选中颜色的过渡结束，等该链接稳定再比对主题令牌。
    await Promise.allSettled(link.getAnimations().map(animation => animation.finished))
    const style = getComputedStyle(link)
    const reference = document.createElement("span")
    reference.style.backgroundColor = "var(--sidebar-accent)"
    reference.style.color = "var(--iread-active-text)"
    link.append(reference)
    const expected = getComputedStyle(reference)
    const matches = style.backgroundColor === expected.backgroundColor && style.color === expected.color
    reference.remove()
    return [link.dataset.active, matches, style.fontWeight, style.boxShadow.includes("inset")]
  })
  assert.deepEqual(state, ["true", true, "600", false])
  await current.press("ArrowRight")
  assert.ok(await current.evaluate(link =>
    link.matches(":focus-visible") && getComputedStyle(link).boxShadow.includes("0px 0px 0px 2px")))
}

export async function verifyNavigation(page, username) {
  const resize = width => page.setViewportSize({ width, height: 844 })
  const sidebar = page.locator('[data-slot="sidebar-container"]')
  const trigger = page.getByRole("button", { name: "切换导航" })
  const drawer = page.getByRole("dialog", { name: "主要导航" })
  for (const width of [1440, 1280, 1279, 1024]) {
    await resize(width)
    await sidebar.waitFor()
    assert.equal(await trigger.count(), 0)
    assert.equal(await sidebar.getByRole("button", { name: /上传图书|退出登录|收起导航|展开导航/ }).count(), 0)
    assert.equal(await page.locator('[data-slot="sidebar-rail"]').count(), 0)
    await page.keyboard.press("Control+b")
    assert.equal((await sidebar.boundingBox()).width, width >= 1280 ? 240 : 216)
    await verifyTopbar(page, username, width)
  }
  await sidebar.getByRole("link", { name: "首页", exact: true }).click()
  await page.waitForURL("/")
  await verifySelectedLink(sidebar, "首页")
  await sidebar.getByRole("link", { name: "书库", exact: true }).press("Enter")
  await page.waitForURL("/library")
  await verifySelectedLink(sidebar, "书库")
  const pdfId = await upload(page, 1024)
  await resize(1023)
  await trigger.click()
  await drawer.waitFor()
  await resize(1024)
  await sidebar.waitFor()
  await drawer.waitFor({ state: "hidden" })
  await resize(1023)
  await trigger.waitFor()
  assert.equal(await drawer.count(), 0)
  await trigger.click()
  await drawer.waitFor()
  await drawer.getByRole("button", { name: "关闭导航" }).click()
  await drawer.waitFor({ state: "hidden" })
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "切换导航")
  await page.emulateMedia({ reducedMotion: "reduce" })
  for (const width of [1023, 768, 390, 320]) {
    await resize(width)
    if (width < 768) await page.locator(".iread-library-topbar").waitFor()
    await verifyTopbar(page, username, width)
    await trigger.click()
    await drawer.waitFor()
    assert.equal(await drawer.evaluate(el => getComputedStyle(el).animationName), "none")
    for (const name of [/^书架/, /^智能书架/, /^系列/]) {
      const button = drawer.getByRole("button", { name }).first()
      const expanded = await button.getAttribute("aria-expanded")
      await button.click()
      assert.notEqual(await button.getAttribute("aria-expanded"), expanded)
      await button.click()
      assert.equal(await button.getAttribute("aria-expanded"), expanded)
    }
    await page.keyboard.press("Escape")
    await drawer.waitFor({ state: "hidden" })
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "切换导航")
    if (width === 390) await upload(page, width)
  }
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto("/")
  await verifyTopbar(page, username, 320)
  await resize(1280)
  await page.route("**/api/v1/auth/avatar", route => route.fulfill({ contentType: "image/png", body: "invalid" }))
  await page.reload()
  await accountMenuButton(page).getByText("松", { exact: true }).waitFor()
  await page.unroute("**/api/v1/auth/avatar")
  console.log("账号导航通过：双顶栏、32px 同源头像与损坏回退、键盘、双端上传、320–1440px、抽屉与分组")
  return pdfId
}

export async function verifyInstalledNavigation(browser, source, baseURL, username, pdfId) {
  for (const platform of ["iPhone", "Android"]) {
    const context = await browser.newContext({
      baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      userAgent: "Mozilla/5.0 (" + platform + ") AppleWebKit/537.36 Mobile Safari/537.36",
    })
    try {
      await context.addCookies(await source.cookies(baseURL))
      await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }))
      const page = await context.newPage()
      page.setDefaultTimeout(6000)
      await page.goto("/library")
      await page.locator(".iread-library-topbar").waitFor()
      const navigation = page.getByRole("button", { name: "切换导航" })
      if (platform === "iPhone") {
        await page.locator("[data-iphone-bottom-navigation] .iread-mobile-nav").waitFor()
        assert.equal(await navigation.count(), 0)
      } else {
        const drawer = page.getByRole("dialog", { name: "主要导航" })
        await navigation.tap()
        await drawer.getByRole("link", { name: "首页", exact: true }).tap()
        await page.waitForURL("/")
        await drawer.waitFor({ state: "hidden" })
        await navigation.tap()
        await verifySelectedLink(drawer, "首页")
        await page.getByRole("button", { name: "关闭导航" }).tap()
        await page.getByRole("dialog").waitFor({ state: "hidden" })
      }
      await accountMenuButton(page).tap()
      await page.getByRole("menu").getByText(username).waitFor()
      await page.getByRole("menuitem", { name: "账号设置" }).tap()
      await page.getByRole("heading", { name: "账号与登录" }).waitFor()
      await page.goto("/read/" + pdfId)
      await page.locator('[data-pdf-page="1"][data-canvas-ready] canvas').waitFor()
      assert.equal(await page.locator(".iread-topbar, .iread-mobile-nav, [data-slot=sidebar]").count(), 0)
    } finally {
      await context.close()
    }
  }
}
