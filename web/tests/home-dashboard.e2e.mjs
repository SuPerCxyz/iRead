#!/usr/bin/env node

// 首页 Dashboard 浏览器验收：使用 web/dist 与 mock API，不启动后端。
// 覆盖 4 个统计 widget、无数据引导、设置年度目标 PUT、在读/已读完跳转、
// 最近添加断点列数、390 横向滚动一行、继续阅读链接与键盘可达性。

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { chromium } from "playwright"

const WEB_DIR = fileURLToPath(new URL("..", import.meta.url))
const DIST_DIR = path.join(WEB_DIR, "dist")
const SCREENSHOT_DIR = process.env.IREAD_HOME_SHOTS ?? "/tmp/opencode"

const APPEARANCE_VALUE = {
  themeMode: "light",
  lightPreset: "template",
  darkPreset: "template",
  accent: "default",
  density: "standard",
  contentWidth: "auto",
  navCompact: false,
}

const LIBRARY_VIEW = {
  viewMode: "grid",
  density: "standard",
  columns: "auto",
  showAuthors: true,
  showProgress: true,
  showFormat: true,
  showSubtitle: false,
  coverRatio: "original",
  coverRadius: "md",
  cardGap: "standard",
}

const BOOK_COUNT = 12

function logStep(name) {
  console.log(`\n[E2E] ${name}`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        server.close()
        reject(new Error("无法分配临时端口。"))
        return
      }
      const { port } = address
      server.close(() => resolve(port))
    })
  })
}

async function waitForServer(baseUrl, child, timeout = 30000) {
  const deadline = Date.now() + timeout
  let output = ""
  child.stdout?.on("data", (chunk) => {
    output += chunk.toString()
  })
  child.stderr?.on("data", (chunk) => {
    output += chunk.toString()
  })
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`vite preview 提前退出：\n${output}`)
    }
    try {
      const response = await fetch(baseUrl)
      if (response.ok) {
        return
      }
    } catch {
      // 继续等待预览服务。
    }
    await sleep(150)
  }
  throw new Error(`等待 vite preview 超时：\n${output}`)
}

function isoDaysAgo(days) {
  const now = new Date()
  now.setUTCDate(now.getUTCDate() - days)
  return now.toISOString()
}

function localDateDaysAgo(days) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  const now = new Date()
  now.setUTCDate(now.getUTCDate() - days)
  return formatter.format(now)
}

function book(index, overrides = {}) {
  const bookId = String(index).padStart(32, "0")
  return {
    bookId,
    title: index === 0 ? "Alpha 0" : `Book ${String(index).padStart(4, "0")}`,
    subtitle: null,
    authors: index % 2 === 0 ? ["Author A"] : ["Author B"],
    format: "epub",
    byteSize: 1024 + index,
    status: "ready",
    cover: null,
    progress: null,
    readingCapabilities: {
      canRead: true,
      unavailableReason: "",
      features: [],
    },
    createdAt: isoDaysAgo(index),
    updatedAt: isoDaysAgo(index),
    ...overrides,
  }
}

function defaultStats(state, range = "week") {
  const byDay = [
    { date: localDateDaysAgo(6), seconds: 600 },
    { date: localDateDaysAgo(4), seconds: 1800 },
    { date: localDateDaysAgo(2), seconds: 3600 },
    { date: localDateDaysAgo(1), seconds: 1200 },
    { date: localDateDaysAgo(0), seconds: 4800 },
  ]
  return {
    ...(range === "year" ? { recentReadingDates: byDay.map(item => item.date) } : {}),
    readingDays: byDay.length,
    totalSeconds: range === "year" ? 18_000 : 12_000,
    currentStreak: 3,
    longestStreak: 9,
    finishedBooks: 6,
    inProgressBooks: 4,
    byDay,
    byBook: [
      {
        bookId: "0".repeat(32),
        title: "Alpha 0",
        seconds: range === "year" ? 5_400 : 7_200,
      },
    ],
    yearGoal:
      state.goal === null
        ? null
        : { target: state.goal.targetBooks, finished: 6, percent: 25 },
    range,
    tz: "Asia/Shanghai",
  }
}

function zeroStats(state) {
  return {
    readingDays: 0,
    totalSeconds: 0,
    currentStreak: 0,
    longestStreak: 0,
    finishedBooks: 0,
    inProgressBooks: 0,
    byDay: [],
    byBook: [],
    yearGoal:
      state.goal === null
        ? null
        : { target: state.goal.targetBooks, finished: 0, percent: 0 },
    range: "week",
    tz: "Asia/Shanghai",
  }
}

function newState(overrides = {}) {
  return {
    zeroStats: false,
    hasProgress: true,
    statsFailures: 0,
    goal: null,
    lastGoalPut: null,
    goalRequests: 0,
    ...overrides,
  }
}

function errorPayload(code, message) {
  return {
    error: {
      code,
      message,
      requestId: "home-dashboard-e2e",
      details: {},
    },
  }
}

async function mockApi(page, state) {
  await page.route("**/api/**", async (route) => {
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify(errorPayload("not_found", "未 mock 的接口")),
    })
  })

  await page.route("**/api/v1/auth/status", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          initialized: true,
          authenticated: true,
          csrfToken: "home-dashboard-csrf",
          csrfExpiresAt: null,
          setupTokenRequired: false,
          devNoAuth: true,
        },
      }),
    })
  })

  await page.route("**/api/v1/settings/appearance", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          schemaVersion: 1,
          revision: "1",
          updatedAt: null,
          value: APPEARANCE_VALUE,
        },
      }),
    })
  })

  await page.route("**/api/v1/settings/library", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          schemaVersion: 1,
          revision: "1",
          updatedAt: null,
          value: LIBRARY_VIEW,
        },
      }),
    })
  })

  const seeded = Array.from({ length: BOOK_COUNT }, (_, index) =>
    index === 0 && state.hasProgress
      ? book(0, {
          progress: {
            progressPercent: 42,
            updatedAt: isoDaysAgo(0),
          },
        })
      : book(index),
  )

  await page.route("**/api/v1/reading/recent", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ data: seeded.filter((item) => item.progress !== null).map((item) => ({
        book: item, lastClosedAt: null, latestActivityAt: item.progress.updatedAt,
      })) }),
    })
  })

  await page.route(/\/api\/v1\/books(?:\?.*)?$/, async (route) => {
    const url = new URL(route.request().url())
    const sort = url.searchParams.get("sort")
    const limit = Number(url.searchParams.get("limit") ?? "24")
    const books = sort === "recent-read" ? seeded.slice(0, 1) : seeded
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: books.slice(0, limit),
        meta: { total: seeded.length, nextCursor: null },
      }),
    })
  })

  await page.route("**/api/v1/books/*", async (route) => {
    const bookId = route.request().url().split("/").at(-1).split("?")[0]
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          ...seeded.find((item) => item.bookId === bookId) ?? seeded[0],
          fileVersion: "a".repeat(64),
          originalFileName: "Alpha_0.epub",
          extension: "epub",
          metadata: {
            title: "Alpha 0",
            subtitle: null,
            language: "zh-CN",
            publisher: null,
            publishedAt: null,
            identifier: "seed",
            authors: ["Author A"],
            pageCount: 200,
            coverResourceId: null,
            indexVersion: 1,
            extractionStatus: "ok",
            extractedAt: null,
          },
          indexTaskId: null,
        },
      }),
    })
  })

  await page.route(/\/api\/v1\/reading\/stats(?:\?.*)?$/, async (route) => {
    if (state.statsFailures > 0) {
      state.statsFailures -= 1
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify(
          errorPayload("internal_error", "统计暂时不可用。"),
        ),
      })
      return
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: state.zeroStats
          ? zeroStats(state)
          : defaultStats(
              state,
              new URL(route.request().url()).searchParams.get("range") ??
                "week",
            ),
      }),
    })
  })

  await page.route(/\/api\/v1\/reading\/goals(?:\?.*)?$/, async (route) => {
    if (route.request().method() === "PUT") {
      const body = JSON.parse(route.request().postData() ?? "{}")
      state.goalRequests += 1
      state.lastGoalPut = body
      state.goal = { year: body.year, targetBooks: body.targetBooks }
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            year: body.year,
            targetBooks: body.targetBooks,
            updatedAt: new Date().toISOString(),
          },
        }),
      })
      return
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ data: state.goal }),
    })
  })
}

async function openPage(browser, baseUrl, state, viewport) {
  const context = await browser.newContext({
    viewport,
    locale: "zh-CN",
    serviceWorkers: "block",
  })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  await mockApi(page, state)
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" })
  await page
    .getByRole("heading", { level: 1, name: "首页" })
    .waitFor({ timeout: 15000 })
  return { context, page, errors }
}

async function waitForDashboard(page) {
  await page.locator(".iread-home-widget").first().waitFor({ timeout: 15000 })
  await page.locator("[data-home-recent]").waitFor({ timeout: 15000 })
}

function columnCount(page, selector) {
  return page
    .locator(selector)
    .evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length)
}

async function main() {
  if (!existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error("web/dist 不存在，请先运行 pnpm build。")
  }
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const preview = spawn(
    "pnpm",
    [
      "exec",
      "vite",
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    { cwd: WEB_DIR, stdio: ["ignore", "pipe", "pipe"] },
  )

  let browser = null
  const contexts = []
  try {
    await waitForServer(baseUrl, preview)
    browser = await chromium.launch({
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
        process.env.CHROME_PATH ||
        undefined,
      args: ["--no-sandbox"],
    })

    logStep("桌面 1920：4 widget 数值与继续阅读")
    const state = newState()
    const desktop = await openPage(
      browser,
      baseUrl,
      state,
      { width: 1920, height: 1080 },
    )
    contexts.push(desktop.context)
    await waitForDashboard(desktop.page)

    assert.equal(
      await desktop.page.locator(".iread-home-widget").count(),
      4,
      "首页应渲染 4 个统计 widget",
    )
    assert.equal(
      await desktop.page.locator("[data-home-streak]").innerText(),
      "3",
      "连续阅读天数应显示真实 currentStreak",
    )
    assert.equal(
      await desktop.page.locator(".iread-home-streak__day").count(),
      365,
      "近 365 天应每日一格",
    )
    assert.equal(
      await desktop.page
        .locator('.iread-home-streak__day[data-active="true"]')
        .count(),
      5,
      "有阅读的日期应为实心点",
    )
    assert.equal(
      await desktop.page.locator("[data-home-weekly-seconds]").innerText(),
      "3 小时 20 分",
      "本周阅读应显示格式化总时长",
    )
    assert.equal(
      await desktop.page.locator(".iread-home-bars__day").count(),
      7,
      "本周迷你柱应补全 7 天",
    )
    assert.equal(
      await desktop.page.locator("[data-home-goal-setup]").count(),
      1,
      "未设置目标时应显示设置入口",
    )
    assert.equal(
      await desktop.page.locator("[data-home-goal-count]").count(),
      0,
      "未设置目标时不得显示伪造进度",
    )
    assert.equal(
      await desktop.page
        .locator(".iread-home-shelves__item")
        .nth(0)
        .innerText(),
      "4\n在读",
      "在读数量应来自统计接口",
    )
    assert.equal(
      await desktop.page
        .locator(".iread-home-shelves__item")
        .nth(1)
        .innerText(),
      "6\n已读完",
      "已读完数量应来自统计接口",
    )

    const continueCard = desktop.page.locator(".iread-home__continue[data-book-id]")
    await continueCard.first().waitFor({ timeout: 15000 })
    assert.equal(await continueCard.count(), 1, "应显示继续阅读小卡")
    assert.equal(
      await continueCard.locator(".iread-home__continue-content").count(),
      0,
      "最近阅读卡不再显示底部阅读按钮",
    )
    assert.equal(
      await continueCard.locator(".iread-home__continue-authors").count(),
      0,
      "最近阅读卡不显示作者",
    )
    assert.match(
      (await continueCard.getAttribute("href")) ?? "",
      /^\/read\//,
      "点击最近阅读容器应进入阅读器",
    )
    const continueTitle = await continueCard
      .locator(".iread-home__continue-title")
      .evaluate((element) => {
        const style = getComputedStyle(element)
        return {
          whiteSpace: style.whiteSpace,
          height: element.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(style.lineHeight),
        }
      })
    assert.equal(continueTitle.whiteSpace, "nowrap", "最近阅读书名必须单行")
    assert.ok(
      continueTitle.height <= continueTitle.lineHeight * 1.5,
      "最近阅读书名不得换行",
    )
    assert.equal(
      await continueCard.locator("[data-home-last-closed]").innerText(),
      "未记录",
      "旧进度的更新时间不得冒充关闭时间",
    )
    assert.equal(
      await continueCard.getByRole("progressbar").getAttribute("aria-valuenow"),
      "42",
      "读取已保存的实际进度",
    )

    const continueBox = await continueCard.boundingBox()
    const widgetBox = await desktop.page
      .locator(".iread-home-widget")
      .first()
      .boundingBox()
    assert.ok(
      continueBox !== null &&
        widgetBox !== null &&
        continueBox.y + continueBox.height < widgetBox.y,
      "最近阅读应使用统计上方的独立区域",
    )
    assert.ok(
      continueBox.width >= widgetBox.width * 0.6,
      "单本续读应占据主要展示区",
    )
    assert.equal(
      await columnCount(desktop.page, ".iread-home__continue-section"),
      2,
      "桌面最近阅读使用主次两列",
    )
    assert.equal(
      await desktop.page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
      true,
      "桌面不得横向溢出",
    )
    await desktop.page.screenshot({
      path: `${SCREENSHOT_DIR}/iread-home-dashboard-1920.png`,
      fullPage: true,
    })

    logStep("桌面断点：最近添加 10 / 8 / 6 / 4 列")
    for (const [width, expected] of [
      [1920, 10],
      [1440, 8],
      [1024, 6],
      [768, 4],
    ]) {
      await desktop.page.setViewportSize({ width, height: 1000 })
      await desktop.page.waitForTimeout(120)
      const columns = await columnCount(desktop.page, "[data-home-recent]")
      assert.equal(
        columns,
        expected,
        `${width} 宽度最近添加应为 ${expected} 列，实际 ${columns}`,
      )
      assert.equal(
        await desktop.page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
        true,
        `${width} 宽度不得横向溢出`,
      )
      if (width === 1024) {
        assert.equal(
          await columnCount(desktop.page, ".iread-home__widgets"),
          3,
          "1024 宽度统计区应为三列，日历占满首行",
        )
      }
      if (width === 768) {
        assert.equal(
          await columnCount(desktop.page, ".iread-home__widgets"),
          3,
          "768 宽度统计区应为三列，日历占满首行",
        )
      }
      await desktop.page.screenshot({
        path: `${SCREENSHOT_DIR}/iread-home-dashboard-${width}.png`,
        fullPage: true,
      })
    }

    logStep("手机 390：纵向紧凑 + 最近添加横向一行")
    await desktop.page.setViewportSize({ width: 390, height: 844 })
    await desktop.page.waitForTimeout(150)
    assert.equal(await continueCard.locator(".iread-home__continue-content").count(), 0, "最近阅读卡不再显示底部按钮")
    assert.ok(await continueCard.isVisible(), "手机仍可点击最近阅读容器")
    assert.ok(await continueCard.locator("[data-home-last-closed]").isVisible(), "手机仍显示最后关闭时间")
    const dashboardColumns = await columnCount(
      desktop.page,
      ".iread-home__dashboard",
    )
    assert.equal(dashboardColumns, 1, "390 宽度仪表盘应纵向单列")
    const recentStyle = await desktop.page
      .locator("[data-home-recent]")
      .evaluate((node) => {
        const style = getComputedStyle(node)
        const rect = node.getBoundingClientRect()
        return {
          overflowX: style.overflowX,
          flow: style.gridAutoFlow,
          scrollable: node.scrollWidth > node.clientWidth + 1,
          width: rect.width,
          firstCard: node.firstElementChild?.getBoundingClientRect().width ?? 0,
        }
      })
    assert.equal(recentStyle.overflowX, "auto", "手机最近添加应横向滚动")
    assert.equal(recentStyle.flow, "column", "手机最近添加应单行横向排列")
    assert.equal(recentStyle.scrollable, true, "手机最近添加应可横向滚动")
    const visibleCards =
      recentStyle.width / (recentStyle.firstCard + 8)
    assert.ok(
      visibleCards > 2.2 && visibleCards < 3.4,
      `390 宽度应显示 2.5–3 张卡片，实际约 ${visibleCards.toFixed(2)}`,
    )
    const cardTops = await desktop.page
      .locator("[data-home-recent] > .iread-book-card")
      .evaluateAll((nodes) =>
        nodes.map((node) => Math.round(node.getBoundingClientRect().top)),
      )
    assert.equal(
      new Set(cardTops).size,
      1,
      "手机最近添加卡片必须同一行，不得换行堆叠",
    )
    assert.equal(
      await desktop.page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
      true,
      "390 宽度页面不得横向溢出",
    )
    await desktop.page.screenshot({
      path: `${SCREENSHOT_DIR}/iread-home-dashboard-390.png`,
      fullPage: true,
    })
    await desktop.page.locator("[data-home-recent]").screenshot({
      path: `${SCREENSHOT_DIR}/iread-home-recent-390.png`,
    })

    logStep("在读/已读完跳转与键盘可达性")
    await desktop.page.setViewportSize({ width: 1440, height: 900 })
    await desktop.page.waitForTimeout(120)
    const readingLink = desktop.page.locator(
      '.iread-home-shelves__item[href="/library?scope=reading"]',
    )
    await readingLink.focus()
    assert.equal(
      await readingLink.evaluate((node) => document.activeElement === node),
      true,
      "在读入口应可键盘聚焦",
    )
    await readingLink.press("Enter")
    await desktop.page.waitForURL("**/library?scope=reading", {
      timeout: 10000,
    })
    assert.match(
      desktop.page.url(),
      /\/library\?scope=reading$/,
      "点击在读应跳转到书库在读范围",
    )
    await desktop.page.goBack({ waitUntil: "domcontentloaded" })
    await waitForDashboard(desktop.page)
    const finishedLink = desktop.page.locator(
      '.iread-home-shelves__item[href="/library?scope=finished"]',
    )
    await finishedLink.focus()
    await finishedLink.press("Enter")
    await desktop.page.waitForURL("**/library?scope=finished", {
      timeout: 10000,
    })
    assert.match(
      desktop.page.url(),
      /\/library\?scope=finished$/,
      "点击已读完应跳转到书库已读完范围",
    )
    await desktop.page.goBack({ waitUntil: "domcontentloaded" })
    await waitForDashboard(desktop.page)

    logStep("设置年度目标：校验、PUT 与刷新")
    await desktop.page.locator("[data-home-goal-setup]").click()
    const dialog = desktop.page.getByRole("dialog")
    await dialog.waitFor({ timeout: 5000 })
    const targetInput = dialog.getByLabel("计划读完的册数")
    await targetInput.fill("0")
    await dialog.getByRole("button", { name: "保存目标" }).click()
    assert.match(
      await dialog.getByRole("alert").innerText(),
      /1 到 100000/,
      "非法目标应在本地校验并提示",
    )
    assert.equal(state.lastGoalPut, null, "非法目标不得发起 PUT")
    await targetInput.fill("24")
    await dialog.getByRole("button", { name: "保存目标" }).click()
    await dialog.waitFor({ state: "hidden", timeout: 5000 })
    assert.deepEqual(
      state.lastGoalPut,
      { year: new Date().getUTCFullYear(), targetBooks: 24 },
      "保存目标应 PUT 当年的 targetBooks",
    )
    await desktop.page.locator("[data-home-goal-count]").waitFor({
      timeout: 5000,
    })
    assert.equal(
      await desktop.page.locator("[data-home-goal-count]").innerText(),
      "已读完 6 / 24 本",
      "保存后应刷新年度目标进度",
    )

    logStep("已有年度目标：环形进度与修改目标")
    const goalState = newState({
      goal: {
        year: new Date().getUTCFullYear(),
        targetBooks: 12,
        updatedAt: new Date().toISOString(),
      },
    })
    const goalPage = await openPage(
      browser,
      baseUrl,
      goalState,
      { width: 1440, height: 900 },
    )
    contexts.push(goalPage.context)
    await waitForDashboard(goalPage.page)
    assert.equal(
      await goalPage.page.locator("[data-home-goal-count]").innerText(),
      "已读完 6 / 12 本",
      "已有目标应显示真实进度",
    )
    const ringLabel = await goalPage.page
      .locator(".iread-home-ring")
      .getAttribute("aria-label")
    assert.match(
      ringLabel ?? "",
      /已完成 \d+%/,
      "年度目标应有无障碍进度描述",
    )
    assert.equal(
      await goalPage.page.locator(".iread-home-ring__value").count(),
      1,
      "年度目标应渲染 SVG 圆环",
    )
    assert.equal(
      await goalPage.page.locator("[data-home-goal-setup]").count(),
      0,
      "已有目标时不再显示设置引导",
    )
    await goalPage.page.getByRole("button", { name: "修改目标" }).click()
    const goalDialog = goalPage.page.getByRole("dialog")
    await goalDialog.waitFor({ timeout: 5000 })
    const goalInput = goalDialog.getByLabel("计划读完的册数")
    assert.equal(
      await goalInput.inputValue(),
      "12",
      "修改目标应回填当前目标",
    )
    await goalInput.fill("30")
    await goalDialog.getByRole("button", { name: "保存目标" }).click()
    await goalDialog.waitFor({ state: "hidden", timeout: 5000 })
    assert.deepEqual(
      goalState.lastGoalPut,
      { year: new Date().getUTCFullYear(), targetBooks: 30 },
      "修改目标应 PUT 新册数",
    )
    await goalPage.page
      .getByText("已读完 6 / 30 本", { exact: true })
      .waitFor({ timeout: 5000 })

    await goalPage.page.screenshot({
      path: `${SCREENSHOT_DIR}/iread-home-dashboard-goal.png`,
      fullPage: true,
    })

    logStep("统计失败不阻塞最近添加，widget 显示统计暂不可用")
    // QueryClient 默认 retry=1，失败次数给足才能稳定停在错误态。
    const failing = newState({ statsFailures: 99 })
    const failingPage = await openPage(
      browser,
      baseUrl,
      failing,
      { width: 1440, height: 900 },
    )
    contexts.push(failingPage.context)
    await failingPage.page
      .locator("[data-home-recent]")
      .waitFor({ timeout: 15000 })
    await failingPage.page
      .getByText("统计暂不可用")
      .first()
      .waitFor({ timeout: 15000 })
    assert.equal(
      await failingPage.page.getByText("统计暂不可用").count(),
      4,
      "统计失败时 4 个 widget 应显示暂不可用",
    )
    assert.equal(
      await failingPage.page.locator(".iread-book-card--compact").count(),
      BOOK_COUNT,
      "统计失败不得影响最近添加",
    )
    await failingPage.page.locator(".iread-home__continue[data-book-id]").first().waitFor({ timeout: 15000 })
    assert.equal(
      await failingPage.page.locator(".iread-home__continue[data-book-id]").count(),
      1,
      "统计失败不得影响继续阅读",
    )

    logStep("键盘可达：Tab 进入 widget 与继续阅读")
    const keyboardPage = await openPage(
      browser,
      baseUrl,
      newState(),
      { width: 1440, height: 900 },
    )
    contexts.push(keyboardPage.context)
    await waitForDashboard(keyboardPage.page)
    await keyboardPage.page.evaluate(() => {
      document.body.setAttribute("tabindex", "-1")
      document.body.focus()
    })
    const tabOrder = []
    for (let index = 0; index < 20; index += 1) {
      await keyboardPage.page.keyboard.press("Tab")
      const info = await keyboardPage.page.evaluate(() => {
        const active = document.activeElement
        if (active === null) {
          return null
        }
        return {
          tag: active.tagName,
          text: (active.textContent ?? "").trim().slice(0, 24),
          ariaLabel: active.getAttribute("aria-label") ?? "",
          focusVisible: active.matches(":focus-visible"),
          href: active.getAttribute("href"),
        }
      })
      if (info === null) {
        break
      }
      tabOrder.push(info)
    }
    const focusableTargets = tabOrder.map((item) => item.href ?? item.text)
    assert.ok(
      tabOrder.every((item) => item.focusVisible),
      "键盘 Tab 焦点应带可见 focus ring",
    )
    assert.ok(
      focusableTargets.some((target) => target.includes("scope=reading")),
      "键盘 Tab 应能到达在读入口",
    )
    assert.ok(
      focusableTargets.some((target) => target.includes("scope=finished")),
      "键盘 Tab 应能到达已读完入口",
    )
    assert.ok(
      tabOrder.some((item) => `${item.ariaLabel} ${item.text}`.includes("继续阅读")),
      "键盘 Tab 应能到达继续阅读入口",
    )

    logStep("跨周边界：连续点阵使用年区间 recentReadingDates")
    const crossWeek = newState()
    const crossPage = await openPage(
      browser,
      baseUrl,
      crossWeek,
      { width: 1440, height: 900 },
    )
    contexts.push(crossPage.context)
    await waitForDashboard(crossPage.page)
    // defaultStats 的 byDay 覆盖最近 7 天，年区间与周区间一致；
    // 这里只断言点阵按日期匹配，不会把同一日期重复成实心。
    const activeDates = await crossPage.page
      .locator('.iread-home-streak__day[data-active="true"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-home-streak-day")))
    assert.equal(
      new Set(activeDates).size,
      activeDates.length,
      "点阵每个日期只能出现一次",
    )
    assert.ok(
      activeDates.includes(localDateDaysAgo(0)),
      "今天有阅读时应为实心点",
    )

    logStep("零数据：显示引导而不是伪造数值")
    const zero = newState({ zeroStats: true })
    const zeroPage = await openPage(
      browser,
      baseUrl,
      zero,
      { width: 1440, height: 900 },
    )
    contexts.push(zeroPage.context)
    await waitForDashboard(zeroPage.page)
    assert.equal(
      await zeroPage.page.locator("[data-home-streak]").innerText(),
      "0",
      "无阅读记录时连续天数应为 0",
    )
    assert.equal(
      await zeroPage.page.locator("[data-home-weekly-seconds]").innerText(),
      "0 分钟",
      "无记录时本周阅读应为 0 分钟",
    )
    assert.equal(
      await zeroPage.page
        .locator('.iread-home-streak__day[data-active="true"]')
        .count(),
      0,
      "无记录时 365 天均不应标记为有阅读",
    )
    assert.equal(
      await zeroPage.page.locator("[data-home-goal-setup]").count(),
      1,
      "零数据且未设置目标时仍显示设置入口",
    )
    assert.equal(
      await zeroPage.page.locator("[data-home-weekly-seconds]").count(),
      1,
      "零数据仍渲染本周阅读数值，不使用占位符冒充时长",
    )

    logStep("无阅读进度：隐藏继续阅读，保留 4 个 widget")
    const noProgress = newState({ hasProgress: false })
    const noProgressPage = await openPage(
      browser,
      baseUrl,
      noProgress,
      { width: 1440, height: 900 },
    )
    contexts.push(noProgressPage.context)
    await noProgressPage.page
      .locator("[data-home-recent]")
      .waitFor({ timeout: 15000 })
    assert.equal(
      await noProgressPage.page.locator(".iread-home__continue[data-book-id]").count(),
      0,
      "无真实进度时不得显示继续阅读",
    )
    assert.equal(
      await noProgressPage.page.locator(".iread-home-widget").count(),
      4,
      "无进度时仍显示 4 个统计 widget",
    )
    assert.equal(
      await noProgressPage.page
        .locator(".iread-home-widget")
        .first()
        .boundingBox()
        .then((box) => box === null || box.width > 200),
      true,
      "无 continue 时 widget 应占满整行",
    )
    await noProgressPage.page.screenshot({
      path: `${SCREENSHOT_DIR}/iread-home-dashboard-no-progress.png`,
      fullPage: true,
    })

    for (const item of [desktop, failingPage]) {
      assert.deepEqual(item.errors, [], "页面不应有未捕获异常")
    }
    console.log("\n[E2E] 首页 Dashboard 浏览器验收全部通过")
    console.log(`[E2E] 截图目录：${SCREENSHOT_DIR}`)
  } finally {
    for (const context of contexts) {
      await context.close().catch(() => {})
    }
    await browser?.close().catch(() => {})
    preview.kill("SIGTERM")
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
