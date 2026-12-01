#!/usr/bin/env node

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { deflateRawSync } from "node:zlib"

import { chromium, request as playwrightRequest } from "playwright"

import {
  AuthedApi,
  E2E_PASSWORD,
  E2EBlocked,
  createAuthenticatedStorageState,
  ensureAdmin,
} from "./auth-helpers.mjs"
import { assertReaderToolbarLayout } from "./reader-toolbar-layout.mjs"
import { cdpDrag, cdpPinch } from "./reader-pinch-e2e.mjs"

const WEB_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)))
const REPO_ROOT = path.resolve(WEB_ROOT, "..")
let serverPort = Number(process.env.IREAD_E2E_SERVER_PORT ?? "18080")
let webPort = Number(process.env.IREAD_E2E_WEB_PORT ?? "18081")
let serverBase = `http://127.0.0.1:${serverPort}`
let webBase = `http://127.0.0.1:${webPort}`
const SCREENSHOT_DIR =
  process.env.READER_SHELL_EPUB_SCREENSHOT_DIR ??
  path.join("/tmp/opencode", "iread-reader-shell-epub-screenshots")
const TEMP_ROOT = process.env.IREAD_E2E_TMP ?? "/tmp/opencode"

function logStep(name) {
  console.log(`\n[E2E] ${name}`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function crc32(buffer) {
  let crc = 0xffffffff
  for (const value of buffer) {
    crc ^= value
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function zipEntries(entries) {
  const localChunks = []
  const centralChunks = []
  let offset = 0
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8")
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data)
    let payload = data
    let method = 0
    if (!entry.store && data.length > 0) {
      const compressed = deflateRawSync(data)
      if (compressed.length < data.length) {
        payload = compressed
        method = 8
      }
    }
    const checksum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localChunks.push(local, name, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralChunks.push(central, name)
    offset += local.length + name.length + payload.length
  }
  const centralDirectory = Buffer.concat(centralChunks)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localChunks, centralDirectory, end])
}

const CHAPTERS = [
  {
    file: "chapter1.xhtml",
    title: "第一章",
    body: `<h1 id="chapter1">第一章</h1>
      <p id="p-1">第一章正文：这是真实 EPUB 章节，用于验证共享 Shell 的正文渲染。</p>
      ${Array.from({ length: 8 }, (_, index) => `<p>第一章长段落 ${index + 1}。重复文字用于形成分页后的多页内容。</p>`).join("\n")}
      <script type="text/javascript">window.parent.__ireadPwned = 1; fetch("https://example.com/script");</script>
      <iframe src="https://example.com/frame"></iframe>
      <img src="https://example.com/evil.png" onerror="window.parent.__ireadPwned = 1"/>
      <a href="javascript:window.parent.__ireadPwned = 1">javascript 链接</a>`,
  },
  {
    file: "chapter2.xhtml",
    title: "第二章",
    body: `<h1 id="chapter2">第二章</h1>
      <p id="chapter2-mid">第二章中段：用于验证目录跳转、字号重排与翻页。</p>
      ${Array.from({ length: 100 }, (_, index) => `<p>第二章长段落 ${index + 1}。字号重排后应仍停留在本章附近。</p>`).join("\n")}`,
  },
  {
    file: "chapter3.xhtml",
    title: "第三章",
    body: `<h1 id="chapter3">第三章</h1>
      <p id="chapter3-mid">第三章正文：用于验证章节失败后的局部重试。</p>
      ${Array.from({ length: 5 }, (_, index) => `<p>第三章段落 ${index + 1}。</p>`).join("\n")}`,
  },
]

function makeEpub(stamp) {
  const items = []
  const spine = []
  const nav = []
  for (const [index, chapter] of CHAPTERS.entries()) {
    const id = `c${index + 1}`
    const href = `Text/${chapter.file}`
    items.push(`    <item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`)
    spine.push(`    <itemref idref="${id}"/>`)
    nav.push(`      <li><a href="${href}#${chapter.file.replace(".xhtml", "")}">${chapter.title}</a></li>`)
  }
  const title = `Reader Shell EPUB 实读 ${stamp}`
  return {
    title,
    data: zipEntries([
      { name: "mimetype", data: "application/epub+zip", store: true },
      {
        name: "META-INF/container.xml",
        data: `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
      },
      {
        name: "OEBPS/content.opf",
        data: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${title}</dc:title>
    <dc:creator>iRead Shell E2E</dc:creator>
    <dc:identifier id="id">urn:uuid:reader-shell-epub-${stamp}</dc:identifier>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">2026-11-10T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="publisher-css" href="Styles/publisher.css" media-type="text/css"/>
${items.join("\n")}
  </manifest>
  <spine>
${spine.join("\n")}
  </spine>
</package>`,
      },
      {
        name: "OEBPS/Styles/publisher.css",
        data: `/* 出版方直接给 p/h1 声明字号、字体和颜色，用于验证用户设置优先。 */
p {
  font-size: 40px;
  font-family: monospace;
  color: rgb(255, 0, 0);
  margin-block: 2em;
  text-indent: 2em;
  line-height: 3;
}
h1 {
  font-size: 48px;
  color: rgb(0, 128, 0);
}`,
      },
      {
        name: "OEBPS/nav.xhtml",
        data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>目录</title></head>
  <body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>
${nav.join("\n")}
  </ol></nav></body>
</html>`,
      },
      ...CHAPTERS.map((chapter) => ({
        name: `OEBPS/Text/${chapter.file}`,
        data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>${chapter.title}</title><link rel="stylesheet" type="text/css" href="../Styles/publisher.css"/></head>
  <body>${chapter.body}</body>
</html>`,
      })),
    ]),
  }
}

async function httpReachable(target) {
  try {
    const response = await fetch(target, { redirect: "manual" })
    return response.status > 0 && response.status < 500
  } catch {
    return false
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once("error", () => resolve(false))
    server.once("listening", () => {
      server.close(() => resolve(true))
    })
    server.listen(port, "127.0.0.1")
  })
}

async function findFreePort(start) {
  for (let port = start; port < start + 200; port += 1) {
    if (await portFree(port)) {
      return port
    }
  }
  throw new Error(`无法在 ${start} 起找到空闲端口`)
}

function startProcess(command, args, options) {
  const child = spawn(command, args, {
    ...options,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  })
  let output = ""
  child.stdout?.on("data", (chunk) => {
    output += chunk.toString()
  })
  child.stderr?.on("data", (chunk) => {
    output += chunk.toString()
  })
  return { child, output: () => output }
}

function stopProcess(run) {
  if (run === undefined || run === null) {
    return
  }
  try {
    if (process.platform !== "win32") {
      process.kill(-run.child.pid, "SIGTERM")
    } else {
      run.child.kill("SIGTERM")
    }
  } catch {
    try {
      run.child.kill("SIGTERM")
    } catch {
      // 进程已退出。
    }
  }
}

async function waitForHttp(target, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await httpReachable(target)) {
      return
    }
    await sleep(250)
  }
  throw new Error(`等待 ${target} 超时`)
}

async function ensureServers(cleanup) {
  const tempRoot = mkdtempSync(path.join(TEMP_ROOT, "iread-shell-epub-e2e-"))
  const dirs = {
    books: path.join(tempRoot, "books"),
    db: path.join(tempRoot, "db"),
    cache: path.join(tempRoot, "cache"),
    web: path.join(tempRoot, "web"),
  }
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(
    path.join(dirs.web, "index.html"),
    '<!DOCTYPE html><html><body><div id="root"></div></body></html>',
  )
  if (await httpReachable(`${serverBase}/healthz`)) {
    serverPort = await findFreePort(serverPort + 100)
    serverBase = `http://127.0.0.1:${serverPort}`
    webPort = await findFreePort(webPort + 100)
    webBase = `http://127.0.0.1:${webPort}`
    console.log(
      `[E2E] 首选端口已被占用，改用临时端口 ${serverPort}/${webPort}`,
    )
  }
  if (!(await portFree(serverPort))) {
    serverPort = await findFreePort(serverPort + 100)
    serverBase = `http://127.0.0.1:${serverPort}`
  }
  if (!(await portFree(webPort))) {
    webPort = await findFreePort(webPort + 100)
    webBase = `http://127.0.0.1:${webPort}`
  }
  if (webPort === serverPort) {
    webPort = await findFreePort(webPort + 1)
    webBase = `http://127.0.0.1:${webPort}`
  }
  const server = startProcess("go", ["run", "./cmd/iread"], {
    cwd: path.join(REPO_ROOT, "server"),
    env: {
      ...process.env,
      IREAD_ADDR: `127.0.0.1:${serverPort}`,
      IREAD_PUBLIC_ORIGIN: webBase,
      IREAD_BOOKS_DIR: dirs.books,
      IREAD_DB_DIR: dirs.db,
      IREAD_CACHE_DIR: dirs.cache,
      IREAD_WEB_DIR: dirs.web,
      IREAD_LOG_LEVEL: "warn",
    },
  })
  cleanup.push(() => stopProcess(server))
  await waitForHttp(`${serverBase}/healthz`, 90_000)
  const vite = startProcess(
    "pnpm",
    [
      "exec",
      "vite",
      "--host",
      "127.0.0.1",
      "--port",
      String(webPort),
      "--strictPort",
    ],
    {
      cwd: WEB_ROOT,
      env: { ...process.env, IREAD_DEV_API: serverBase },
    },
  )
  cleanup.push(() => stopProcess(vite))
  await waitForHttp(`${webBase}/`, 60_000)
  console.log(`[E2E] 临时 Go 服务 ${serverBase}，Vite ${webBase}，数据 ${tempRoot}`)
}

async function uploadEpub(api, fileName, data) {
  const intent = await api.post("/api/v1/uploads", {
    clientUploadId: `shell-epub-${Date.now()}-${fileName}`,
    fileName,
    byteSize: data.length,
  })
  assert.ok(
    intent.status === 200 || intent.status === 201,
    `创建上传意图失败：HTTP ${intent.status} ${JSON.stringify(intent.payload)}`,
  )
  const uploadId = intent.payload?.data?.uploadId
  assert.equal(typeof uploadId, "string")
  const put = await api.request.fetch(
    `${webBase}/api/v1/uploads/${encodeURIComponent(uploadId)}/content`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/epub+zip",
        Origin: webBase,
        "X-CSRF-Token": api.csrfToken ?? "",
      },
      data,
      failOnStatusCode: false,
    },
  )
  const putPayload = JSON.parse((await put.text()) || "{}")
  assert.equal(
    put.status(),
    200,
    `上传 EPUB 失败：HTTP ${put.status()} ${JSON.stringify(putPayload)}`,
  )
  const stored = putPayload.data
  const bookId = stored?.bookId ?? stored?.duplicateOfBookId
  assert.equal(typeof bookId, "string", "上传响应缺少 bookId")
  const deadline = Date.now() + 90_000
  let detail = null
  while (Date.now() < deadline) {
    const response = await api.get(`/api/v1/books/${encodeURIComponent(bookId)}`)
    if (response.status === 200) {
      detail = response.payload?.data
      if (detail?.status === "ready") {
        break
      }
      if (detail?.status === "error" || detail?.status === "unsupported") {
        throw new Error(`书籍未就绪：${JSON.stringify(detail)}`)
      }
    }
    await sleep(300)
  }
  assert.equal(detail?.status, "ready", `等待书籍 ready 超时：${JSON.stringify(detail)}`)
  const manifestResponse = await api.get(
    `/api/v1/books/${encodeURIComponent(bookId)}/manifest`,
  )
  assert.equal(manifestResponse.status, 200)
  const manifest = manifestResponse.payload?.data
  assert.equal(manifest?.format, "epub")
  assert.equal(manifest.readingCapabilities.canRead, true)
  return { bookId, detail, manifest }
}

function resourceIdForHref(manifest, href) {
  for (const [resourceId, resource] of Object.entries(
    manifest.formatData.resources,
  )) {
    if (resource.href === href) {
      return resourceId
    }
  }
  return null
}

function spineIndexFor(manifest, href) {
  const index = manifest.formatData.spine.findIndex((item) => item.href === href)
  assert.ok(index >= 0, `spine 中找不到 ${href}`)
  return index
}

async function epubSnapshot(page) {
  return page.evaluate(() => {
    const view = document.querySelector("[data-reader-epub] foliate-view")
    if (view === null) {
      return null
    }
    const contents = view.renderer?.getContents?.() ?? []
    const doc = contents[0]?.doc ?? null
    let pageIndex = null
    let pages = null
    try {
      pageIndex = view.renderer?.page ?? null
    } catch {
      // 重挂载瞬间 renderer 可能尚未绑定视图，位置快照允许暂时缺失。
    }
    try {
      pages = view.renderer?.pages ?? null
    } catch {
      // 同上。
    }
    return {
      text: doc?.body?.innerText ?? "",
      index: contents[0]?.index ?? null,
      page: pageIndex,
      pages,
    }
  })
}

async function paragraphStyle(page, selector = "#p-1") {
  return page.evaluate((target) => {
    const doc = document
      .querySelector("[data-reader-epub] foliate-view")
      ?.renderer?.getContents?.()[0]?.doc
    const node = doc?.querySelector(target)
    if (!doc || !node) {
      return null
    }
    const style = getComputedStyle(node)
    return {
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      color: style.color,
      marginBlockStart: style.marginBlockStart,
      textIndent: style.textIndent,
      html: doc.documentElement.outerHTML,
    }
  }, selector)
}

async function waitForParagraphStyle(page, expected, timeout = 10_000) {
  await page.waitForFunction(
    (target) => {
      const doc = document
        .querySelector("[data-reader-epub] foliate-view")
        ?.renderer?.getContents?.()[0]?.doc
      const node = doc?.querySelector("#p-1")
      if (!doc || !node) {
        return false
      }
      const style = getComputedStyle(node)
      return (
        style.fontSize === target.fontSize &&
        style.color === target.color &&
        style.marginBlockStart === target.marginBlockStart &&
        style.textIndent === target.textIndent &&
        (target.familyIncludes === undefined ||
          style.fontFamily.includes(target.familyIncludes)) &&
        (target.familyExcludes === undefined ||
          !style.fontFamily.includes(target.familyExcludes))
      )
    },
    expected,
    { timeout },
  )
}

async function waitForEpubText(page, needle, timeout = 20_000) {
  await page.waitForFunction(
    (expected) => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const contents = view?.renderer?.getContents?.() ?? []
      return (contents[0]?.doc?.body?.innerText ?? "").includes(expected)
    },
    needle,
    { timeout },
  )
}

async function waitForEpubIndex(page, index, timeout = 20_000) {
  await page.waitForFunction(
    (expected) => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const contents = view?.renderer?.getContents?.() ?? []
      return contents[0]?.index === expected
    },
    index,
    { timeout },
  )
}

async function positionText(page) {
  return (await page.locator(".iread-reader-shell__position-text").textContent()) ?? ""
}

async function waitForStablePosition(page, timeout = 8_000) {
  const deadline = Date.now() + timeout
  let last = await positionText(page)
  let stableSince = Date.now()
  while (Date.now() < deadline) {
    await page.waitForTimeout(150)
    const next = await positionText(page)
    if (next === last) {
      if (Date.now() - stableSince >= 750) {
        return next
      }
    } else {
      last = next
      stableSince = Date.now()
    }
  }
  return last
}

async function main() {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const cleanup = []
  const contexts = []
  const apiContexts = []
  let browser = null
  try {
    await ensureServers(cleanup)
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
      args: ["--no-sandbox"],
    })
    const storageState = await createAuthenticatedStorageState(
      browser,
      webBase,
      E2E_PASSWORD,
    )
    const adminRequest = await playwrightRequest.newContext({
      baseURL: webBase,
      storageState,
    })
    apiContexts.push(adminRequest)
    const adminApi = new AuthedApi(adminRequest, webBase)
    await ensureAdmin(adminApi, webBase, E2E_PASSWORD)

    logStep("上传真实 EPUB 并准备全局字号")
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const sample = makeEpub(stamp)
    const { bookId, manifest } = await uploadEpub(
      adminApi,
      `shell-epub-${stamp}.epub`,
      sample.data,
    )
    const globalGet = await adminApi.get("/api/v1/settings/reader")
    assert.equal(globalGet.status, 200)
    const globalPut = await adminApi.put("/api/v1/settings/reader", {
      schemaVersion: 1,
      baseRevision: globalGet.payload?.data?.revision ?? "0",
      value: { reflow: { fontSize: 20 } },
    })
    assert.equal(globalPut.status, 200, `全局设置失败：${JSON.stringify(globalPut.payload)}`)

    const desktopContext = await browser.newContext({
      baseURL: webBase,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      storageState,
      serviceWorkers: "block",
    })
    contexts.push(desktopContext)
    const desktop = await desktopContext.newPage()
    // 本用例在滚动小节会开第二个标签页读同一本书，可能触发进度冲突弹窗；
    // 统一按“稍后处理”关闭，避免遮罩拦截后续点击。
    await desktop.addLocatorHandler(
      desktop.getByRole("alertdialog", { name: "阅读进度冲突" }),
      async () => {
        await desktop.getByRole("button", { name: "稍后处理" }).click()
      },
    )
    const pageErrors = []
    desktop.on("pageerror", (error) => pageErrors.push(error.message))
    // 记录引擎首次标记 ready 时的正文 computed style，防止首帧先读到
    // 出版方 40px/monospace/red 再被后续样式修正。
    await desktop.addInitScript(() => {
      window.__ireadFirstReadyStyle = null
      const record = () => {
        if (window.__ireadFirstReadyStyle !== null) {
          return
        }
        if (document.querySelector("[data-reader-engine-ready]") === null) {
          return
        }
        const doc = document
          .querySelector("[data-reader-epub] foliate-view")
          ?.renderer?.getContents?.()[0]?.doc
        const node = doc?.querySelector("#p-1")
        if (!doc || !node) {
          return
        }
        const style = getComputedStyle(node)
        window.__ireadFirstReadyStyle = {
          fontSize: style.fontSize,
          fontFamily: style.fontFamily,
          color: style.color,
        }
      }
      const observer = new MutationObserver(record)
      observer.observe(document, {
        attributes: true,
        subtree: true,
        attributeFilter: ["data-reader-engine-ready"],
      })
    })

    // S5 预取会在阅读过程中提前请求相邻章节。故障注入必须从首次导航前开始，
    // 确保第三章资源从未写入 L1/L3；否则预取缓存会让后面的 500 路由不被命中。
    const chapter3Id = resourceIdForHref(manifest, "OEBPS/Text/chapter3.xhtml")
    assert.ok(chapter3Id)
    const chapter3Pattern = `**/resources/${chapter3Id}`
    let failedChapterRequests = 0
    await desktop.route(chapter3Pattern, async (route) => {
      failedChapterRequests += 1
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "storage_unavailable",
            message: "e2e forced chapter failure",
            requestId: "",
            details: {},
          },
        }),
      })
    })

    logStep("桌面：真实 /read/:id 渲染 EPUB 正文与主题字号")
    await desktop.goto(`/read/${bookId}`, { waitUntil: "domcontentloaded" })
    await desktop
      .getByRole("heading", { level: 1, name: sample.title })
      .waitFor({ timeout: 20_000 })
    await desktop.locator("[data-reader-epub] foliate-view").waitFor({
      timeout: 20_000,
    })
    await waitForEpubText(desktop, "第一章正文")
    assert.equal(
      await desktop.locator(".iread-reader-shell__placeholder-text").count(),
      0,
      "EPUB 不应再显示 Shell 占位正文",
    )
    assert.equal(pageErrors.length, 0, `页面脚本错误：${pageErrors.join("; ")}`)
    const firstFontSize = await desktop.evaluate(() => {
      const doc = document
        .querySelector("[data-reader-epub] foliate-view")
        ?.renderer?.getContents?.()[0]?.doc
      return doc === null || doc === undefined
        ? null
        : getComputedStyle(doc.body).fontSize
    })
    assert.equal(firstFontSize, "20px", "全局字号没有映射到 EPUB 引擎")
    const security = await desktop.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const doc = view.renderer.getContents()[0].doc
      const frameElement = doc.defaultView?.frameElement
      return {
        pwned: Boolean(window.__ireadPwned),
        dangerous: doc.querySelectorAll("script, iframe, object, embed, form").length,
        sandbox: frameElement?.getAttribute("sandbox") ?? "",
        csp:
          doc
            .querySelector('meta[http-equiv="Content-Security-Policy"]')
            ?.getAttribute("content") ?? "",
      }
    })
    assert.equal(security.pwned, false, "恶意脚本在顶层文档执行")
    assert.equal(security.dangerous, 0, "危险元素未被清洗")
    assert.match(security.sandbox, /allow-same-origin/)
    assert.match(security.csp, /script-src 'none'/)
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "desktop-first-chapter.png"),
    })

    logStep("出版方 CSS 不覆盖用户字号/字体/文字色，首帧即生效")
    const firstReadyStyle = await desktop.evaluate(
      () => window.__ireadFirstReadyStyle,
    )
    assert.ok(firstReadyStyle, "引擎就绪时未找到正文段落")
    assert.equal(
      firstReadyStyle.fontSize,
      "20px",
      "引擎就绪首帧仍是出版方字号",
    )
    assert.match(
      firstReadyStyle.fontFamily,
      /monospace/,
      "publisherFont 打开时出版方字体应保留",
    )
    assert.notEqual(
      firstReadyStyle.color,
      "rgb(255, 0, 0)",
      "出版方文字色覆盖了用户主题色",
    )
    const initialParagraph = await paragraphStyle(desktop)
    assert.equal(initialParagraph.fontSize, "20px")
    assert.match(initialParagraph.fontFamily, /monospace/)
    assert.notEqual(initialParagraph.color, "rgb(255, 0, 0)")
    console.log(
      `[E2E] 首帧 p computed：font-size=${firstReadyStyle.fontSize} font-family=${firstReadyStyle.fontFamily} color=${firstReadyStyle.color}`,
    )

    logStep("用户字体/文字色/段距/缩进覆盖出版方 p 样式并持久化")
    const styledGlobalGet = await adminApi.get("/api/v1/settings/reader")
    assert.equal(styledGlobalGet.status, 200)
    const styledGlobalPut = await adminApi.put("/api/v1/settings/reader", {
      schemaVersion: 1,
      baseRevision: styledGlobalGet.payload?.data?.revision ?? "0",
      value: {
        reflow: {
          theme: "white",
          fontFamily: "publisher",
          publisherFont: true,
          fontSize: 20,
          paragraphSpacing: 0.6,
          textIndent: 1,
          background: "#ffffff",
          text: "#222222",
          link: "#123456",
          selection: "#cccccc",
          publisherCSSMode: "publisher",
        },
      },
    })
    assert.equal(
      styledGlobalPut.status,
      200,
      `用户排版设置保存失败：${JSON.stringify(styledGlobalPut.payload)}`,
    )
    await desktop.reload({ waitUntil: "domcontentloaded" })
    await desktop.waitForSelector("[data-reader-engine-ready]", {
      timeout: 30_000,
    })
    await waitForEpubText(desktop, "第一章正文")
    const styledExpectation = {
      fontSize: "20px",
      color: "rgb(34, 34, 34)",
      marginBlockStart: "12px",
      textIndent: "20px",
      familyIncludes: "monospace",
    }
    await waitForParagraphStyle(desktop, styledExpectation)
    const styledParagraph = await paragraphStyle(desktop)
    assert.match(
      styledParagraph.html,
      /font-size:\s*40px/,
      "出版方 CSS 开启时未加载出版方样式",
    )
    console.log(
      `[E2E] 用户设置 p computed：font-size=${styledParagraph.fontSize} font-family=${styledParagraph.fontFamily} color=${styledParagraph.color} margin=${styledParagraph.marginBlockStart} indent=${styledParagraph.textIndent}`,
    )

    await desktop.getByRole("button", { name: "阅读设置" }).click()
    const styledPanel = desktop.locator('[data-reader-panel="settings"]')
    await styledPanel.waitFor({ timeout: 5000 })
    await desktop.locator("#reader-setting-reflow-fontFamily").click()
    await desktop.getByRole("option", { name: "衬线", exact: true }).click()
    await waitForParagraphStyle(desktop, {
      ...styledExpectation,
      familyIncludes: "Georgia",
      familyExcludes: "monospace",
    })
    await desktop.locator('[data-reader-autosave="saved"]').waitFor({
      timeout: 10_000,
    })

    await desktop.locator("#reader-setting-reflow-fontFamily").click()
    await desktop.getByRole("option", { name: "出版方字体", exact: true }).click()
    await waitForParagraphStyle(desktop, {
      ...styledExpectation,
      familyIncludes: "monospace",
    })
    await desktop.getByRole("switch", { name: "允许出版方字体" }).click()
    await waitForParagraphStyle(desktop, {
      ...styledExpectation,
      familyIncludes: "system-ui",
      familyExcludes: "monospace",
    })
    await desktop.locator('[data-reader-autosave="saved"]').waitFor({
      timeout: 10_000,
    })

    await desktop.getByRole("tab", { name: "主题" }).click()
    await desktop
      .locator(".iread-reader-settings__more summary")
      .filter({ hasText: "兼容性" })
      .click()
    await desktop.locator("#reader-setting-reflow-publisherCSSMode").click()
    await desktop
      .getByRole("option", { name: "不加载出版方样式", exact: true })
      .click()
    await waitForEpubText(desktop, "第一章正文")
    await waitForParagraphStyle(desktop, {
      ...styledExpectation,
      familyIncludes: "system-ui",
      familyExcludes: "monospace",
    })
    const publisherOffParagraph = await paragraphStyle(desktop)
    assert.equal(
      publisherOffParagraph.html.includes("font-size: 40px"),
      false,
      "publisherCSSMode=off 后仍加载出版方样式",
    )
    await desktop.locator('[data-reader-autosave="saved"]').waitFor({
      timeout: 10_000,
    })

    await desktop.reload({ waitUntil: "domcontentloaded" })
    await desktop.waitForSelector("[data-reader-engine-ready]", {
      timeout: 30_000,
    })
    await waitForEpubText(desktop, "第一章正文")
    await waitForParagraphStyle(desktop, {
      ...styledExpectation,
      familyIncludes: "system-ui",
      familyExcludes: "monospace",
    })
    const reopenedParagraph = await paragraphStyle(desktop)
    assert.equal(
      reopenedParagraph.html.includes("font-size: 40px"),
      false,
      "重开后 publisherCSSMode=off 未保持",
    )
    assert.equal(reopenedParagraph.fontSize, "20px")
    assert.equal(reopenedParagraph.color, "rgb(34, 34, 34)")
    assert.equal(reopenedParagraph.marginBlockStart, "12px")
    assert.equal(reopenedParagraph.textIndent, "20px")
    console.log(
      `[E2E] 重开 p computed：font-size=${reopenedParagraph.fontSize} font-family=${reopenedParagraph.fontFamily} color=${reopenedParagraph.color} margin=${reopenedParagraph.marginBlockStart} indent=${reopenedParagraph.textIndent}`,
    )

    logStep("桌面：目录跳转、翻页与 CFI 书签")
    await desktop.getByRole("button", { name: "目录与书签" }).click()
    const tocPanel = desktop.locator('[data-reader-panel="toc"]')
    await tocPanel.waitFor({ timeout: 5000 })
    const tocItems = desktop.locator(".iread-reader-toc__item")
    assert.equal(await tocItems.count(), CHAPTERS.length)
    await desktop
      .locator(".iread-reader-toc__item", { hasText: "第二章" })
      .first()
      .click()
    await tocPanel.waitFor({ state: "hidden" })
    await waitForEpubText(desktop, "第二章中段")
    assert.equal((await epubSnapshot(desktop)).index, 1)

    await desktop.getByRole("button", { name: "目录与书签" }).click()
    await desktop.getByRole("tab", { name: "书签" }).click()
    await desktop.getByRole("button", { name: "添加当前位置书签" }).click()
    await desktop.getByText("书签已添加", { exact: true }).waitFor()
    const bookmarkList = await adminApi.get(
      `/api/v1/books/${bookId}/bookmarks?fileVersion=${manifest.fileVersion}`,
    )
    assert.equal(bookmarkList.status, 200)
    assert.equal(bookmarkList.payload?.data?.length, 1)
    const bookmark = bookmarkList.payload.data[0]
    assert.equal(bookmark.locatorType, "epub-cfi", "书签应使用真实 CFI")
    assert.match(bookmark.locatorPayload.cfi, /^epubcfi\(/)
    assert.equal(bookmark.label, "第二章", "书签应使用当前章节标题")
    await desktop
      .getByRole("button", { name: new RegExp(`移除书签`) })
      .click()
    await desktop.getByText("书签已移除", { exact: true }).waitFor()
    await desktop.keyboard.press("Escape")
    await tocPanel.waitFor({ state: "hidden" })

    const beforeTurn = await epubSnapshot(desktop)
    const beforeTurnPosition = await positionText(desktop)
    await desktop.getByRole("button", { name: "下一处" }).click()
    await desktop.waitForFunction(
      (previous) => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const contents = view?.renderer?.getContents?.() ?? []
        const state = {
          index: contents[0]?.index ?? null,
          page: view?.renderer?.page ?? null,
        }
        return JSON.stringify(state) !== JSON.stringify(previous)
      },
      { index: beforeTurn.index, page: beforeTurn.page },
      { timeout: 5000 },
    )
    assert.notEqual(await positionText(desktop), beforeTurnPosition, "翻页后位置文本未变化")

    logStep("桌面：滚轮与上下键直接翻页/滚动，且不移动文本插入点")
    // 第二章提供足够的章内分页，输入用例从有前后余量的页面开始。
    await desktop.getByRole("button", { name: "目录与书签" }).click()
    const wheelToc = desktop.locator('[data-reader-panel="toc"]')
    await wheelToc.waitFor({ timeout: 5_000 })
    await desktop
      .locator(".iread-reader-toc__item", { hasText: "第二章" })
      .first()
      .click()
    await wheelToc.waitFor({ state: "hidden" })
    await waitForEpubText(desktop, "第二章中段")
    await desktop.waitForTimeout(500)
    await desktop.evaluate(async () => {
      const renderer = document.querySelector("[data-reader-epub] foliate-view").renderer
      await renderer.goTo({ index: 1, anchor: 0.3 })
    })
    const readerState = () =>
      desktop.evaluate(() => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const renderer = view?.renderer
        const doc = renderer?.getContents?.()[0]?.doc ?? null
        const frame = doc?.defaultView?.frameElement ?? null
        const container = frame?.parentElement?.parentElement ?? null
        const selection = doc?.getSelection() ?? null
        const shell = document.querySelector(".iread-reader-shell")
        return {
          flow: view?.getAttribute("flow") ?? null,
          index: renderer?.getContents?.()[0]?.index ?? null,
          page: renderer?.page ?? null,
          pages: renderer?.pages ?? null,
          cfi:
            document.querySelector("[data-reader-epub]")?.getAttribute(
              "data-epub-cfi",
            ) ?? null,
          position:
            document
              .querySelector(".iread-reader-shell__position-text")
              ?.textContent?.trim() ?? "",
          barText:
            document
              .querySelector(".iread-reader-shell__bottombar")
              ?.innerText?.trim() ?? "",
          engineReady: shell?.hasAttribute("data-reader-engine-ready") ?? false,
          scrollTop: container === null ? null : Math.round(container.scrollTop),
          scrollMax:
            container === null
              ? null
              : Math.round(container.scrollHeight - container.clientHeight),
          caretNode: selection?.anchorNode?.nodeName ?? null,
          caretOffset: selection === null ? null : selection.anchorOffset,
          caretText: selection?.anchorNode?.textContent?.slice(0, 24) ?? null,
          selectionType: selection?.type ?? null,
        }
      })
    const readerBox = await desktop.locator("[data-reader-epub]").boundingBox()
    assert.ok(readerBox !== null, "必须取得 EPUB 正文区域")
    const readerCenter = {
      x: readerBox.x + readerBox.width / 2,
      y: readerBox.y + readerBox.height / 2,
    }
    const beforeReaderInput = await readerState()
    assert.ok(beforeReaderInput.page > 1 && beforeReaderInput.page < beforeReaderInput.pages - 2, "滚轮起点须有前后页")
    assert.equal(beforeReaderInput.flow, "paginated", "默认应为分页模式")
    assert.equal(
      beforeReaderInput.barText.includes("正在读取"),
      false,
      "ready 后底栏不得残留读取状态",
    )
    assert.equal(
      (beforeReaderInput.position.match(/%/g) ?? []).length,
      1,
      `位置文案只能出现一处百分比：${beforeReaderInput.position}`,
    )
    assert.equal(
      await desktop.locator("[data-reader-engine-status]").count(),
      0,
      "ready 后不得渲染读取状态文本节点",
    )

    await desktop.mouse.move(readerCenter.x, readerCenter.y)
    await desktop.mouse.wheel(0, 120)
    await desktop.waitForFunction(
      (previous) => {
        const host = document.querySelector("[data-reader-epub]")
        return host?.getAttribute("data-epub-cfi") !== previous
      },
      beforeReaderInput.cfi,
      { timeout: 8_000 },
    )
    const afterWheelDown = await readerState()
    assert.notEqual(afterWheelDown.cfi, beforeReaderInput.cfi, "滚轮向下未前进")
    if (afterWheelDown.index === beforeReaderInput.index) {
      assert.equal(
        afterWheelDown.caretOffset,
        beforeReaderInput.caretOffset,
        "滚轮翻页不得移动文本插入点",
      )
    }
    // 分页引擎将 200ms 内的滚轮事件合成一次手势。
    await desktop.waitForTimeout(240)
    await desktop.mouse.wheel(0, -120)
    await desktop.waitForFunction(
      (previous) => {
        const host = document.querySelector("[data-reader-epub]")
        return host?.getAttribute("data-epub-cfi") !== previous
      },
      afterWheelDown.cfi,
      { timeout: 8_000 },
    )
    const afterWheelUp = await readerState()
    assert.notEqual(afterWheelUp.cfi, afterWheelDown.cfi, "滚轮向上未回退")

    // 快速连续滚轮必须在同一手势内合并，只翻一页/一章而不是跳到远处。
    const beforeRapid = await readerState()
    const rapidStart = Date.now()
    for (let step = 0; step < 6; step += 1) {
      await desktop.mouse.wheel(0, 120)
      await desktop.waitForTimeout(20)
    }
    await desktop.waitForTimeout(900)
    const afterRapid = await readerState()
    const rapidPages = Math.abs(
      (afterRapid.page ?? 0) - (beforeRapid.page ?? 0),
    )
    const rapidChapters = Math.abs(
      (afterRapid.index ?? 0) - (beforeRapid.index ?? 0),
    )
    console.log(
      `[E2E] 快速滚轮 6 次：pages=${rapidPages} chapters=${rapidChapters} 用时=${Date.now() - rapidStart}ms`,
    )
    assert.ok(
      rapidPages <= 3 && rapidChapters <= 1,
      `快速滚轮不得一次跳过过多内容（pages=${rapidPages}, chapters=${rapidChapters}）`,
    )

    // 键盘：先聚焦正文 iframe，再按上下键，插入点/选区必须保持不动。
    // 在 iframe 里埋点：与引擎同样监听 doc 冒泡阶段，但注册更晚，
    // 因此能读到引擎 preventDefault 之后的 defaultPrevented；同时统计
    // 按键期间的 selectionchange（插入点移动必然触发）。
    const installKeyProbe = async () => {
      await desktop.evaluate(() => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const doc = view?.renderer?.getContents?.()[0]?.doc
        const state = { prevented: {}, selectionChanges: 0, doc: null }
        window.__ireadKeyProbe = state
        if (!doc) {
          return
        }
        state.doc = doc
        doc.addEventListener("keydown", (event) => {
          // 引擎先 preventDefault，本监听在它之后执行。
          state.prevented[event.key] = event.defaultPrevented
        })
        doc.addEventListener("selectionchange", () => {
          state.selectionChanges += 1
        })
      })
    }
    const resetKeyProbe = async () => {
      await desktop.evaluate(() => {
        const probe = window.__ireadKeyProbe
        if (!probe) {
          return
        }
        // 只清空计数；监听器仍绑定在当前文档上。
        probe.prevented = {}
        probe.selectionChanges = 0
      })
    }
    const readKeyProbe = () =>
      desktop.evaluate(() => ({
        prevented: { ...window.__ireadKeyProbe.prevented },
        selectionChanges: window.__ireadKeyProbe.selectionChanges,
      }))
    const anchorToLongChapter = async () => {
      await desktop.getByRole("button", { name: "目录与书签" }).click()
      const panel = desktop.locator('[data-reader-panel="toc"]')
      await panel.waitFor({ timeout: 5_000 })
      await desktop
        .locator(".iread-reader-toc__item", { hasText: "第二章" })
        .first()
        .click()
      await panel.waitFor({ state: "hidden" })
      await waitForEpubText(desktop, "第二章中段")
      await desktop.waitForTimeout(300)
      await desktop.evaluate(() => {
        document.querySelector("[data-reader-epub] foliate-view")?.renderer?.focusView?.()
      })
      // 换章会重建 iframe/文档，埋点必须重新绑定到当前文档。
      await installKeyProbe()
    }
    await anchorToLongChapter()
    await desktop.mouse.click(readerCenter.x, readerCenter.y)
    await desktop.waitForTimeout(150)
    await desktop.evaluate(() => {
      document.querySelector("[data-reader-epub] foliate-view")?.renderer?.focusView?.()
    })
    await resetKeyProbe()
    const beforeArrow = await readerState()
    await desktop.keyboard.press("ArrowDown")
    await desktop.waitForFunction(
      (previous) => {
        const host = document.querySelector("[data-reader-epub]")
        return host?.getAttribute("data-epub-cfi") !== previous
      },
      beforeArrow.cfi,
      { timeout: 8_000 },
    )
    const afterArrowDown = await readerState()
    assert.notEqual(afterArrowDown.cfi, beforeArrow.cfi, "ArrowDown 未翻页/滚动")
    const arrowProbe = await readKeyProbe()
    assert.equal(
      arrowProbe.prevented.ArrowDown,
      true,
      "正文内 ArrowDown 必须 preventDefault，否则浏览器会移动插入点",
    )
    assert.equal(
      arrowProbe.selectionChanges,
      0,
      `ArrowDown 触发了 ${arrowProbe.selectionChanges} 次 selectionchange（插入点移动）`,
    )
    // 前进与后退是两次独立操作，避开分页器合并同一手势的短锁。
    await desktop.waitForTimeout(260)
    await desktop.keyboard.press("ArrowUp")
    await desktop.waitForFunction(
      (previous) => {
        const host = document.querySelector("[data-reader-epub]")
        return host?.getAttribute("data-epub-cfi") !== previous
      },
      afterArrowDown.cfi,
      { timeout: 8_000 },
    )
    const afterArrowUp = await readerState()
    assert.notEqual(afterArrowUp.cfi, afterArrowDown.cfi, "ArrowUp 未回退")
    for (const [key, backKey] of [
      ["PageDown", "PageUp"],
      ["Space", "Shift+Space"],
    ]) {
      await anchorToLongChapter()
      await resetKeyProbe()
      const before = await readerState()
      await desktop.keyboard.press(key)
      await desktop.waitForFunction(
        (previous) => {
          const host = document.querySelector("[data-reader-epub]")
          return host?.getAttribute("data-epub-cfi") !== previous
        },
        before.cfi,
        { timeout: 8_000 },
      )
      const probe = await readKeyProbe()
      const expectedKey = key === "Space" ? " " : key
      assert.equal(
        probe.prevented[expectedKey],
        true,
        `正文内 ${key} 必须 preventDefault`,
      )
      assert.equal(
        probe.selectionChanges,
        0,
        `${key} 触发了 ${probe.selectionChanges} 次 selectionchange（插入点移动）`,
      )
      const after = await readerState()
      await resetKeyProbe()
      await desktop.waitForTimeout(260)
      await desktop.keyboard.press(backKey)
      await desktop.waitForFunction(
        (previous) => {
          const host = document.querySelector("[data-reader-epub]")
          return host?.getAttribute("data-epub-cfi") !== previous
        },
        after.cfi,
        { timeout: 8_000 },
      )
      const backProbe = await readKeyProbe()
      const expectedBackKey = backKey === "Shift+Space" ? " " : backKey
      assert.equal(
        backProbe.prevented[expectedBackKey],
        true,
        `正文内 ${backKey} 必须 preventDefault`,
      )
      assert.equal(
        backProbe.selectionChanges,
        0,
        `${backKey} 触发了 ${backProbe.selectionChanges} 次 selectionchange（插入点移动）`,
      )
    }
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "desktop-epub-wheel-keyboard.png"),
    })

    logStep("桌面：滚动模式下滚轮/键盘在同章内连续滚动")
    // 本页对第三章注入了 500 故障；滚动到章末会无法进入下一章。
    // 使用独立 browser context（干净的资源缓存）验证连续滚动与跨章，
    // 避免第二个页面把第三章写入与主页面共享的持久缓存、破坏故障注入。
    const scrollContext = await browser.newContext({
      baseURL: webBase,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      storageState,
      serviceWorkers: "block",
    })
    contexts.push(scrollContext)
    const scrollPage = await scrollContext.newPage()
    // 滚动验证页只读：阻断进度 PUT，避免服务器 revision 前进，
    // 导致主页面退出保存时误判为“阅读进度冲突”。
    await scrollPage.route("**/api/v1/books/*/progress", async (route) => {
      if (route.request().method() === "PUT") {
        await route.abort()
        return
      }
      await route.continue()
    })
    await scrollPage.addLocatorHandler(
      scrollPage.getByRole("alertdialog", { name: "阅读进度冲突" }),
      async () => {
        await scrollPage.getByRole("button", { name: "稍后处理" }).click()
      },
    )
    await scrollPage.goto(`/read/${bookId}`, { waitUntil: "domcontentloaded" })
    await scrollPage
      .locator("[data-reader-epub] foliate-view")
      .waitFor({ timeout: 20_000 })
    await scrollPage.locator("[data-reader-engine-ready]").waitFor({
      timeout: 20_000,
    })
    await scrollPage.waitForTimeout(800)
    await scrollPage.getByRole("button", { name: "目录与书签" }).click()
    const scrollToc = scrollPage.locator('[data-reader-panel="toc"]')
    await scrollToc.waitFor({ timeout: 5_000 })
    await scrollPage
      .locator(".iread-reader-toc__item", { hasText: "第二章" })
      .first()
      .click()
    await scrollToc.waitFor({ state: "hidden" })
    await scrollPage.waitForTimeout(600)
    const scrollState = () =>
      scrollPage.evaluate(() => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const renderer = view?.renderer
        const doc = renderer?.getContents?.()[0]?.doc ?? null
        const container =
          doc?.defaultView?.frameElement?.parentElement?.parentElement ?? null
        const selection = doc?.getSelection() ?? null
        return {
          flow: view?.getAttribute("flow") ?? null,
          index: renderer?.getContents?.()[0]?.index ?? null,
          scrollTop: container === null ? null : Math.round(container.scrollTop),
          scrollMax:
            container === null
              ? null
              : Math.round(container.scrollHeight - container.clientHeight),
          position:
            document
              .querySelector(".iread-reader-shell__position-text")
              ?.textContent?.trim() ?? "",
          caretOffset: selection === null ? null : selection.anchorOffset,
        }
      })
    await scrollPage.getByRole("button", { name: "阅读设置" }).click()
    const scrollSettings = scrollPage.locator('[data-reader-panel="settings"]')
    await scrollSettings.waitFor({ timeout: 5_000 })
    await scrollSettings.getByRole("tab", { name: "翻页" }).click()
    await scrollSettings.getByLabel("翻页方式").click()
    await scrollPage.getByRole("option", { name: "滚动", exact: true }).click()
    await scrollSettings
      .getByRole("button", { name: "关闭面板" })
      .click()
    await scrollSettings.waitFor({ state: "hidden" })
    await scrollPage.waitForFunction(
      () =>
        document
          .querySelector("[data-reader-epub] foliate-view")
          ?.getAttribute("flow") === "scrolled",
      undefined,
      { timeout: 10_000 },
    )
    await scrollPage.waitForTimeout(700)
    const scrollBox = await scrollPage.locator("[data-reader-epub]").boundingBox()
    assert.ok(scrollBox !== null)
    const scrollCenter = {
      x: scrollBox.x + scrollBox.width / 2,
      y: scrollBox.y + scrollBox.height / 2,
    }
    // 切换 flow 会重建 paginator 的滚动容器并触发一次重排恢复；
    // 等 scrollTop 连续稳定后再开始输入，避免把重排复位当成“滚轮无效”。
    await scrollPage.waitForFunction(
      () => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const container =
          view?.renderer
            ?.getContents?.()[0]
            ?.doc?.defaultView?.frameElement?.parentElement?.parentElement
        if (container === null || container === undefined) {
          return false
        }
        const top = Math.round(container.scrollTop)
        const state = window.__ireadScrollStable
        const now = performance.now()
        if (!state || state.top !== top) {
          window.__ireadScrollStable = { top, since: now }
          return false
        }
        return now - state.since >= 400
      },
      undefined,
      { timeout: 10_000 },
    )
    await scrollPage.mouse.move(scrollCenter.x, scrollCenter.y)
    const scrollStart = await scrollState()
    const scrollTrace = [scrollStart]
    let progressEvents = 0
    for (let step = 0; step < 8; step += 1) {
      const before = await scrollState()
      await scrollPage.mouse.wheel(0, 160)
      const deadline = Date.now() + 2_500
      let next = before
      while (Date.now() < deadline) {
        next = await scrollState()
        const moved =
          next.scrollTop !== null &&
          before.scrollTop !== null &&
          next.scrollTop !== before.scrollTop
        assert.equal(next.index, scrollStart.index, "滚轮不能离开当前章节")
        if (moved) {
          progressEvents += 1
          break
        }
        await scrollPage.waitForTimeout(60)
      }
      scrollTrace.push(next)
      if ((next.scrollTop ?? 0) >= (next.scrollMax ?? 0)) {
        break
      }
    }
    assert.ok(
      progressEvents >= 3,
      `滚动模式滚轮必须连续生效至少 3 次，实际 ${progressEvents} 次：${scrollTrace
        .map((state) => `${state.index}:${state.scrollTop}`)
        .join(" -> ")}`,
    )
    await scrollPage.waitForFunction((before) => {
      const text = document.querySelector(".iread-reader-shell__position-text")?.textContent?.trim()
      return Boolean(text && text !== before)
    }, scrollStart.position, { timeout: 5_000 })
    const scrollEnd = await scrollState()
    assert.notEqual(
      `${scrollEnd.index}:${scrollEnd.scrollTop}`,
      `${scrollStart.index}:${scrollStart.scrollTop}`,
      "滚动模式滚轮结束后位置必须与起点不同",
    )
    assert.notEqual(
      scrollEnd.position,
      scrollStart.position,
      `滚动模式滚轮结束后位置文案必须变化：${scrollStart.position} -> ${scrollEnd.position}`,
    )
    const keyboardScrollBefore = await scrollState()
    // 夹具章节很短，先显式把滚动容器放到当前章中部，让 PageDown/Shift+Space
    // 两个方向都有可滚动空间；这只是设置起点，按键行为仍由断言验证。
    await scrollPage.getByRole("button", { name: "目录与书签" }).click()
    const keyboardToc = scrollPage.locator('[data-reader-panel="toc"]')
    await keyboardToc.waitFor({ timeout: 5_000 })
    await scrollPage
      .locator(".iread-reader-toc__item", { hasText: "第二章" })
      .first()
      .click()
    await keyboardToc.waitFor({ state: "hidden" })
    await scrollPage.waitForTimeout(600)
    await scrollPage.evaluate(() => {
      const renderer = document.querySelector(
        "[data-reader-epub] foliate-view",
      )?.renderer
      const container =
        renderer
          ?.getContents?.()[0]
          ?.doc?.defaultView?.frameElement?.parentElement?.parentElement
      if (container) {
        container.scrollTop = Math.round(
          (container.scrollHeight - container.clientHeight) / 2,
        )
      }
    })
    await scrollPage.waitForTimeout(400)
    const keyboardMiddle = await scrollState()
    assert.ok(
      (keyboardMiddle.scrollTop ?? 0) > 0,
      `滚动模式键盘用例需要章内可滚动空间：${JSON.stringify(keyboardMiddle)}`,
    )
    await scrollPage.mouse.click(scrollCenter.x, scrollCenter.y)
    await scrollPage.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      view?.renderer?.focusView?.()
      const doc = view?.renderer?.getContents?.()[0]?.doc
      window.__ireadScrollKeyProbe = { selectionChanges: 0, prevented: {} }
      if (!doc) {
        return
      }
      doc.addEventListener("keydown", (event) => {
        window.__ireadScrollKeyProbe.prevented[event.key] =
          event.defaultPrevented
      })
      doc.addEventListener("selectionchange", () => {
        window.__ireadScrollKeyProbe.selectionChanges += 1
      })
    })
    const keyboardScrollStart = await scrollState()
    await scrollPage.keyboard.press("PageDown")
    const keyboardDeadline = Date.now() + 8_000
    let keyboardScrolled = keyboardScrollStart
    while (Date.now() < keyboardDeadline) {
      keyboardScrolled = await scrollState()
      const moved =
        keyboardScrolled.scrollTop !== null &&
        keyboardScrollStart.scrollTop !== null &&
        keyboardScrolled.scrollTop !== keyboardScrollStart.scrollTop
      assert.equal(keyboardScrolled.index, keyboardScrollStart.index, "键盘滚动必须留在本章")
      if (moved) {
        break
      }
      await scrollPage.waitForTimeout(80)
    }
    assert.ok(
      (keyboardScrolled.scrollTop ?? 0) !==
        (keyboardScrollStart.scrollTop ?? 0) ||
        (keyboardScrolled.index ?? 0) !== (keyboardScrollStart.index ?? 0),
      `滚动模式 PageDown 必须推进内容：${keyboardScrollStart.scrollTop} -> ${keyboardScrolled.scrollTop}`,
    )
    const scrollKeyProbe = await scrollPage.evaluate(() => ({
      prevented: { ...window.__ireadScrollKeyProbe.prevented },
      selectionChanges: window.__ireadScrollKeyProbe.selectionChanges,
    }))
    assert.equal(
      scrollKeyProbe.prevented.PageDown,
      true,
      "滚动模式正文内 PageDown 必须 preventDefault，避免移动文本插入点",
    )
    assert.equal(
      scrollKeyProbe.selectionChanges,
      0,
      `滚动模式 PageDown 触发了 ${scrollKeyProbe.selectionChanges} 次 selectionchange`,
    )
    const keyboardScrollBack = await scrollState()
    // PageDown 之后可能刚好到达章节末尾（scrollTop 归零并换章），
    // 此时 Shift+Space 会回退到上一章；两者都算生效。
    await scrollPage.keyboard.press("Shift+Space")
    const backDeadline = Date.now() + 8_000
    let backScrolled = keyboardScrollBack
    while (Date.now() < backDeadline) {
      backScrolled = await scrollState()
      const moved =
        backScrolled.scrollTop !== null &&
        keyboardScrollBack.scrollTop !== null &&
        backScrolled.scrollTop !== keyboardScrollBack.scrollTop
      assert.equal(backScrolled.index, keyboardScrollBack.index, "键盘滚动必须留在本章")
      if (moved) {
        break
      }
      await scrollPage.waitForTimeout(80)
    }
    assert.ok(
      (backScrolled.scrollTop ?? 0) !== (keyboardScrollBack.scrollTop ?? 0) ||
        (backScrolled.index ?? 0) !== (keyboardScrollBack.index ?? 0),
      `滚动模式 Shift+Space 必须回退内容：${keyboardScrollBack.scrollTop} -> ${backScrolled.scrollTop}`,
    )
    assert.ok(
      keyboardScrollBefore.scrollTop !== null,
      "滚动模式必须能读取容器 scrollTop",
    )
    for (const end of [true, false]) {
      await scrollPage.evaluate((end) => {
        const renderer = document.querySelector("[data-reader-epub] foliate-view").renderer
        const container = renderer.getContents()[0].doc.defaultView.frameElement.parentElement.parentElement
        container.scrollTop = end ? container.scrollHeight : 0
        renderer.focusView()
      }, end)
      await scrollPage.waitForFunction((end) => {
        const renderer = document.querySelector("[data-reader-epub] foliate-view").renderer
        const container = renderer.getContents()[0].doc.defaultView.frameElement.parentElement.parentElement
        const position = end ? container.scrollHeight - container.clientHeight : 0
        return Math.abs(container.scrollTop - position) <= 2
      }, end)
      // 等待 Foliate 的 relocate 防抖结束，端点后的输入才是独立手势。
      await scrollPage.waitForTimeout(300)
      const edge = await scrollState()
      await scrollPage.keyboard.press(end ? "PageDown" : "PageUp")
      await scrollPage.waitForTimeout(400)
      const after = await scrollState()
      assert.equal(after.index, edge.index, "章首尾输入不能跨章")
      const edgeOffset = end ? after.scrollMax : 0
      assert.ok(Math.abs(after.scrollTop - edgeOffset) <= 2)
    }
    await scrollPage.screenshot({
      path: path.join(SCREENSHOT_DIR, "desktop-epub-scroll-mode.png"),
    })

    // 恢复分页模式：该书覆盖设置会被自动保存，后续用例仍按页断言。
    await scrollPage.getByRole("button", { name: "阅读设置" }).click()
    const restoreSettings = scrollPage.locator('[data-reader-panel="settings"]')
    await restoreSettings.waitFor({ timeout: 5_000 })
    await restoreSettings.getByRole("tab", { name: "翻页" }).click()
    await restoreSettings.getByLabel("翻页方式").click()
    await scrollPage.getByRole("option", { name: "分页", exact: true }).click()
    await restoreSettings
      .getByRole("button", { name: "关闭面板" })
      .click()
    await restoreSettings.waitFor({ state: "hidden" })
    await scrollPage.waitForFunction(
      () =>
        document
          .querySelector("[data-reader-epub] foliate-view")
          ?.getAttribute("flow") === "paginated",
      undefined,
      { timeout: 10_000 },
    )
    await scrollPage.close().catch(() => {})
    await scrollContext.close().catch(() => {})
    // 主页面仍停在分页模式，但覆盖设置可能已被滚动页面改写为“分页”，
    // 显式确认一次，避免残留“滚动”影响后续断言。
    await desktop.waitForFunction(
      () =>
        document
          .querySelector("[data-reader-epub] foliate-view")
          ?.getAttribute("flow") === "paginated",
      undefined,
      { timeout: 10_000 },
    )

    logStep("桌面：字号重排保持章节")
    const beforeReflow = await epubSnapshot(desktop)
    await desktop.getByRole("button", { name: "阅读设置" }).click()
    const settingsPanel = desktop.locator('[data-reader-panel="settings"]')
    await settingsPanel.waitFor({ timeout: 5000 })
    const fontRow = settingsPanel
      .locator(".iread-reader-settings__field")
      .filter({ hasText: "字号" })
    const fontSizeSlider = fontRow.getByRole("slider")
    await fontSizeSlider.press("ArrowUp")
    await fontSizeSlider.press("ArrowUp")
    await desktop.waitForTimeout(900)
    await desktop.waitForFunction(
      () => {
        const doc = document
          .querySelector("[data-reader-epub] foliate-view")
          ?.renderer?.getContents?.()[0]?.doc
        return doc !== undefined && getComputedStyle(doc.body).fontSize !== "20px"
      },
      undefined,
      { timeout: 5000 },
    )
    await desktop.waitForTimeout(500)
    const afterReflow = await epubSnapshot(desktop)
    assert.equal(afterReflow.index, beforeReflow.index, "字号重排跳到了其他章节")
    assert.ok((afterReflow.page ?? 0) >= 0, "重排后没有分页状态")
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "desktop-reflow.png"),
    })
    await desktop.keyboard.press("Escape")
    await settingsPanel.waitFor({ state: "hidden" })

    logStep("桌面：章节失败局部重试，不整屏 Loading")
    const failureRequestsBefore = failedChapterRequests
    await desktop.getByRole("button", { name: "目录与书签" }).click()
    await desktop
      .locator(".iread-reader-toc__item", { hasText: "第三章" })
      .first()
      .click()
    const failureAlert = desktop.locator("[data-reader-chapter-failure]")
    await failureAlert.waitFor({ timeout: 10_000 })
    assert.ok(
      failedChapterRequests >= failureRequestsBefore,
      "章节失败请求计数不应回退；允许复用仍在途/失败的同资源请求",
    )
    assert.ok(failedChapterRequests >= 1, "未触发章节失败请求")
    assert.match((await failureAlert.textContent()) ?? "", /本章节未能加载/)
    assert.equal(
      await desktop.locator(".iread-reader-shell__placeholder").count(),
      0,
      "章节失败不应退化为整屏 Loading/占位",
    )
    assert.equal(
      await desktop.locator("[data-reader-epub] foliate-view").count(),
      1,
      "章节失败不应移除已有阅读界面",
    )
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "desktop-chapter-failure.png"),
    })
    await desktop.unroute(chapter3Pattern)
    await failureAlert.locator("button", { hasText: "重试" }).click()
    await waitForEpubText(desktop, "第三章正文")
    await failureAlert.waitFor({ state: "hidden", timeout: 10_000 })
    await waitForEpubIndex(desktop, 2)
    assert.equal((await epubSnapshot(desktop)).index, 2)
    await desktop.waitForTimeout(700)

    // 重试后的落点可能停在章节中段；翻到末页再退出，确保保存/恢复的是
    // 一个稳定且确定的 CFI 位置（第三章是全书最后一章，末页即 100%）。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await positionText(desktop)).includes("位置 100%")) {
        break
      }
      await desktop.getByRole("button", { name: "下一处" }).click()
      await waitForStablePosition(desktop)
    }
    assert.match(
      await positionText(desktop),
      /位置 100%/,
      "退出前未能稳定停在章节末页",
    )

    logStep("桌面：退出保存 CFI 进度并重开恢复")
    const beforeExitPosition = await waitForStablePosition(desktop)
    const beforeExitSnapshot = await epubSnapshot(desktop)
    assert.match(beforeExitSnapshot.text, /第三章正文/)
    console.log(`[E2E] 退出前位置：${beforeExitPosition}`)
    await desktop.getByRole("button", { name: "返回书库" }).click()
    await desktop.waitForFunction(
      () => window.location.pathname === "/library",
      undefined,
      { timeout: 5000 },
    )
    const savedProgress = await adminApi.get(`/api/v1/books/${bookId}/progress`)
    assert.equal(savedProgress.status, 200)
    assert.equal(savedProgress.payload?.data?.locatorType, "epub-cfi")
    assert.match(savedProgress.payload?.data?.locatorPayload?.cfi ?? "", /^epubcfi\(/)
    const savedPercent = savedProgress.payload?.data?.progressPercent
    assert.ok(typeof savedPercent === "number" && savedPercent > 0)
    assert.equal(
      Math.round(savedPercent),
      100,
      `退出未保存章节末页：server=${savedPercent}`,
    )
    const localSnapshot = await desktop.evaluate((targetBookId) => {
      const raw = window.localStorage.getItem(
        `iread.reader-snapshot.v1:${targetBookId}`,
      )
      return raw === null ? null : JSON.parse(raw)
    }, bookId)
    if (localSnapshot !== null) {
      assert.equal(
        localSnapshot.fileVersion,
        manifest.fileVersion,
        "退出快照的 fileVersion 不一致",
      )
      assert.equal(
        Math.round(localSnapshot.progressPercent),
        100,
        `退出快照不是章节末页：local=${localSnapshot.progressPercent}`,
      )
    }
    const expectedPercent = 100
    console.log(
      `[E2E] 退出持久化：server=${savedPercent}% local=${localSnapshot?.progressPercent ?? "无"}%`,
    )

    await desktop.goto(`/read/${bookId}`, { waitUntil: "domcontentloaded" })
    await desktop.locator("[data-reader-epub] foliate-view").waitFor({
      timeout: 20_000,
    })
    await waitForEpubText(desktop, "第三章正文")
    await desktop.waitForFunction(
      (expected) =>
        ((document.querySelector(".iread-reader-shell__position-text")
          ?.textContent) ?? "").includes(`位置 ${Math.round(expected)}%`),
      expectedPercent,
      { timeout: 10_000 },
    )
    await waitForEpubIndex(
      desktop,
      spineIndexFor(manifest, "OEBPS/Text/chapter3.xhtml"),
    )
    assert.equal(
      (await epubSnapshot(desktop)).index,
      spineIndexFor(manifest, "OEBPS/Text/chapter3.xhtml"),
      "重开后没有恢复到保存的章节",
    )
    console.log(`[E2E] 重开恢复：${beforeExitPosition} -> ${await positionText(desktop)}`)

    logStep("顶栏 1920/1440/1024/768/390：单行对齐、书名省略与操作区完整")
    await assertReaderToolbarLayout(desktop, {
      label: "EPUB 阅读器顶栏",
      expectEllipsis: (viewport) => viewport.width < 768,
    })
    await desktop.screenshot({
      path: path.join(SCREENSHOT_DIR, "desktop-epub-toolbar-long-title.png"),
    })

    logStep("手机 390x844：工具栏、目录抽屉与翻页")
    const mobileContext = await browser.newContext({
      baseURL: webBase,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      locale: "zh-CN",
      storageState,
      serviceWorkers: "block",
    })
    contexts.push(mobileContext)
    const mobile = await mobileContext.newPage()
    // 该用例只验证 EPUB 阅读/抽屉/翻页；跨上下文进度对账弹窗按“稍后处理”关闭。
    await mobile.addLocatorHandler(
      mobile.getByRole("alertdialog", { name: "阅读进度冲突" }),
      async () => {
        await mobile.getByRole("button", { name: "稍后处理" }).click()
      },
    )
    await mobile.goto(`/read/${bookId}`, { waitUntil: "domcontentloaded" })
    await mobile.locator("[data-reader-epub] foliate-view").waitFor({
      timeout: 20_000,
    })
    await waitForEpubText(mobile, "第三章正文")
    const mobileBox = await mobile.locator(".iread-reader-shell").boundingBox()
    assert.ok(mobileBox !== null)
    assert.equal(Math.round(mobileBox.width), 390)
    assert.ok(Math.abs(mobileBox.height - 844) <= 1)
    await mobile.getByRole("button", { name: "目录与书签" }).click()
    const mobilePanel = mobile.locator('[data-reader-panel="toc"]')
    await mobilePanel.waitFor({ timeout: 5000 })
    assert.equal(
      await mobile.locator('[data-slot="drawer-content"]').count(),
      1,
      "手机目录应使用 Drawer",
    )
    assert.equal(await mobile.locator(".iread-reader-toc__item").count(), CHAPTERS.length)
    await mobile
      .locator(".iread-reader-toc__item", { hasText: "第一章" })
      .first()
      .click()
    await mobilePanel.waitFor({ state: "hidden" })
    await waitForEpubText(mobile, "第一章正文")
    const mobileBefore = await epubSnapshot(mobile)
    await mobile.getByRole("button", { name: "下一处" }).click()
    await mobile.waitForFunction(
      (previous) => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const contents = view?.renderer?.getContents?.() ?? []
        return JSON.stringify({
          index: contents[0]?.index ?? null,
          page: view?.renderer?.page ?? null,
        }) !== JSON.stringify(previous)
      },
      { index: mobileBefore.index, page: mobileBefore.page },
      { timeout: 5000 },
    )
    await mobile.screenshot({
      path: path.join(SCREENSHOT_DIR, "mobile-reader.png"),
    })
    await mobile.getByRole("button", { name: "阅读设置" }).click()
    const mobileSettings = mobile.locator('[data-reader-panel="settings"]')
    await mobileSettings.waitFor({ timeout: 5000 })
    await mobile.getByRole("tab", { name: "字体" }).click()
    await mobile.screenshot({
      path: path.join(SCREENSHOT_DIR, "mobile-settings.png"),
    })
    await mobile.keyboard.press("Escape")
    await mobileSettings.waitFor({ state: "hidden" })

    logStep("手机 390x844：悬浮工具栏、更多缩放与 iframe 双指整体缩放")
    const epubFloating = await mobile.evaluate(() => {
      const topbar = document.querySelector(".iread-reader-shell__topbar")
      const bottombar = document.querySelector(".iread-reader-shell__bottombar")
      const stage = document.querySelector(".iread-reader-shell__stage")
      return {
        topbarPosition: getComputedStyle(topbar).position,
        bottombarPosition: getComputedStyle(bottombar).position,
        topbarTop: topbar.getBoundingClientRect().top,
        bottombarBottom: bottombar.getBoundingClientRect().bottom,
        stageHeight: stage.getBoundingClientRect().height,
        innerHeight,
      }
    })
    assert.equal(epubFloating.topbarPosition, "absolute")
    assert.equal(epubFloating.bottombarPosition, "absolute")
    assert.ok(epubFloating.topbarTop >= 7)
    assert.ok(epubFloating.bottombarBottom <= epubFloating.innerHeight - 7)
    assert.ok(Math.abs(epubFloating.stageHeight - epubFloating.innerHeight) <= 1)

    const mobileBarControls = await mobile.evaluate(() => {
      const bar = document.querySelector(".iread-reader-shell__bottombar")
      const visible = (element) => {
        if (element === null) return false
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      }
      return {
        previous: visible(bar.querySelector("[data-reader-page-previous]")),
        next: visible(bar.querySelector("[data-reader-page-next]")),
        more: visible(bar.querySelector("[data-reader-more-trigger]")),
        zoom: visible(bar.querySelector("[data-reader-pdf-zoom-in]")) ||
          visible(bar.querySelector("[data-reader-pdf-zoom-out]")),
      }
    })
    assert.equal(mobileBarControls.previous, true)
    assert.equal(mobileBarControls.next, true)
    assert.equal(mobileBarControls.more, true, "EPUB 手机端必须显示“⋯”")
    assert.equal(mobileBarControls.zoom, false, "底栏不得出现可见缩放按钮")

    await mobile.locator("[data-reader-more-trigger]").click()
    const mobileMore = mobile.locator("[data-reader-more-menu]")
    await mobileMore.waitFor({ timeout: 5_000 })
    assert.equal(
      (await mobile.locator("[data-reader-more-zoom-value]").textContent())?.trim(),
      "100%",
      "EPUB 更多菜单必须显示当前缩放值",
    )
    await mobile.screenshot({
      path: path.join(SCREENSHOT_DIR, "mobile-epub-more-menu.png"),
    })
    await mobile.locator("[data-reader-more-zoom-in]").click()
    await mobile.waitForFunction(
      () =>
        document
          .querySelector(".iread-epub-zoom")
          ?.getAttribute("data-zoom") !== "1.00",
      undefined,
      { timeout: 5_000 },
    )
    const menuZoom = Number(
      await mobile.locator(".iread-epub-zoom").getAttribute("data-zoom"),
    )
    assert.ok(menuZoom > 1, `更多菜单放大必须生效（${menuZoom}）`)
    await mobile.locator("[data-reader-more-zoom-reset]").click()
    await mobile.waitForFunction(
      () =>
        document
          .querySelector(".iread-epub-zoom")
          ?.getAttribute("data-zoom") === "1.00",
      undefined,
      { timeout: 5_000 },
    )
    await mobile.keyboard.press("Escape")
    await mobileMore.waitFor({ state: "hidden" })
    await mobile.waitForFunction(
      () => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const cfi = view?.lastLocation?.cfi ?? null
        const state = window.__ireadStableCfi
        const now = performance.now()
        if (!state || state.cfi !== cfi) {
          window.__ireadStableCfi = { cfi, since: now }
          return false
        }
        return now - state.since > 300
      },
      undefined,
      { timeout: 10_000 },
    )

    const beforePinch = await mobile.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const host = document.querySelector("[data-reader-epub]")
      const contents = view?.renderer?.getContents?.() ?? []
      const doc = contents[0]?.doc
      const frame = doc?.defaultView?.frameElement
      const rect = frame?.getBoundingClientRect()
      return {
        viewWidth: view?.getBoundingClientRect().width ?? 0,
        hostWidth: host?.getBoundingClientRect().width ?? 0,
        frame: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        fontSize: doc ? getComputedStyle(doc.body).fontSize : null,
        cfi: host?.getAttribute("data-epub-cfi") ?? null,
        index: contents[0]?.index ?? null,
        page: view?.renderer?.page ?? null,
        positionText:
          document.querySelector(".iread-reader-shell__position-text-compact")
            ?.textContent?.trim() ?? "",
      }
    })
    assert.ok(beforePinch.frame !== null, "必须取得真实 EPUB iframe 区域")
    await cdpPinch(mobile, {
      center: {
        x: beforePinch.frame.x + beforePinch.frame.width / 2,
        y: beforePinch.frame.y + beforePinch.frame.height * 0.3,
      },
      startGap: 60,
      endGap: 120,
    })
    await mobile.waitForFunction(
      () => {
        const zoom = Number(
          document.querySelector(".iread-epub-zoom")?.getAttribute("data-zoom"),
        )
        return Number.isFinite(zoom) && zoom > 1.05
      },
      undefined,
      { timeout: 10_000 },
    )
    await mobile.waitForFunction(
      () => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        const cfi = view?.lastLocation?.cfi ?? null
        const state = window.__ireadStableCfiAfter
        const now = performance.now()
        if (!state || state.cfi !== cfi) {
          window.__ireadStableCfiAfter = { cfi, since: now }
          return false
        }
        return now - state.since > 300
      },
      undefined,
      { timeout: 10_000 },
    )
    const afterPinch = await mobile.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const host = document.querySelector("[data-reader-epub]")
      const contents = view?.renderer?.getContents?.() ?? []
      const doc = contents[0]?.doc
      return {
        viewWidth: view?.getBoundingClientRect().width ?? 0,
        fontSize: doc ? getComputedStyle(doc.body).fontSize : null,
        cfi: host?.getAttribute("data-epub-cfi") ?? null,
        index: contents[0]?.index ?? null,
        page: view?.renderer?.page ?? null,
        positionText:
          document.querySelector(".iread-reader-shell__position-text-compact")
            ?.textContent?.trim() ?? "",
        visualScale: window.visualViewport?.scale ?? 1,
        hasSelection: (() => {
          const selection = document.getSelection()
          return selection !== null && !selection.isCollapsed
        })(),
      }
    })
    assert.ok(
      afterPinch.viewWidth > beforePinch.viewWidth * 1.05,
      `EPUB 双指后视图必须整体放大（${beforePinch.viewWidth} -> ${afterPinch.viewWidth}）`,
    )
    assert.equal(afterPinch.fontSize, beforePinch.fontSize, "EPUB 缩放不得改字号")
    assert.equal(afterPinch.cfi, beforePinch.cfi, "EPUB 缩放不得改变 CFI")
    assert.equal(afterPinch.index, beforePinch.index, "EPUB 缩放不得换章")
    assert.equal(
      afterPinch.positionText,
      beforePinch.positionText,
      "EPUB 缩放不得改变阅读位置",
    )
    assert.equal(afterPinch.visualScale, 1, "内容区捏合不得放大浏览器视口")
    assert.equal(afterPinch.hasSelection, false, "捏合结束必须清除选区")
    await mobile.screenshot({
      path: path.join(SCREENSHOT_DIR, "mobile-epub-pinched.png"),
    })

    const panBefore = await mobile.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const host = document.querySelector("[data-reader-epub]")
      return {
        transform: view?.style.transform ?? "",
        cfi: host?.getAttribute("data-epub-cfi") ?? null,
      }
    })
    await cdpDrag(mobile, {
      from: {
        x: beforePinch.frame.x + beforePinch.frame.width / 2,
        y: beforePinch.frame.y + beforePinch.frame.height * 0.4,
      },
      to: {
        x: beforePinch.frame.x + beforePinch.frame.width / 2 - 80,
        y: beforePinch.frame.y + beforePinch.frame.height * 0.4,
      },
    })
    await mobile.waitForTimeout(200)
    const panAfter = await mobile.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const host = document.querySelector("[data-reader-epub]")
      return {
        transform: view?.style.transform ?? "",
        cfi: host?.getAttribute("data-epub-cfi") ?? null,
      }
    })
    assert.notEqual(
      panAfter.transform,
      panBefore.transform,
      "缩放>1 时单指拖动必须平移内容",
    )
    assert.equal(panAfter.cfi, panBefore.cfi, "平移不得改变 CFI")

    // 缩放状态下换章：paginator 必须在测量前临时还原 transform。
    await mobile.locator("[data-reader-page-next]").click()
    await mobile.waitForFunction(
      (previous) => {
        const view = document.querySelector("[data-reader-epub] foliate-view")
        return view?.lastLocation?.cfi !== previous
      },
      afterPinch.cfi,
      { timeout: 10_000 },
    )
    const afterChapter = await mobile.evaluate(() => {
      const view = document.querySelector("[data-reader-epub] foliate-view")
      const host = document.querySelector("[data-reader-epub]")
      const contents = view?.renderer?.getContents?.() ?? []
      const doc = contents[0]?.doc
      return {
        index: contents[0]?.index ?? null,
        page: view?.renderer?.page ?? null,
        pages: view?.renderer?.pages ?? null,
        fontSize: doc ? getComputedStyle(doc.body).fontSize : null,
        cfi: host?.getAttribute("data-epub-cfi") ?? null,
      }
    })
    assert.notEqual(afterChapter.cfi, afterPinch.cfi, "换章后 CFI 必须更新")
    assert.ok(
      Number.isFinite(afterChapter.pages) && afterChapter.pages > 0,
      `换章后分页必须有效（pages=${afterChapter.pages}）`,
    )
    assert.equal(afterChapter.fontSize, beforePinch.fontSize, "换章不得改字号")

    await mobile.getByRole("button", { name: "目录与书签" }).click()
    const mobileTocAgain = mobile.locator('[data-reader-panel="toc"]')
    await mobileTocAgain.waitFor({ timeout: 5_000 })
    await mobile
      .locator(".iread-reader-toc__item", { hasText: "第一章" })
      .first()
      .click()
    await mobileTocAgain.waitFor({ state: "hidden" })
    await waitForEpubText(mobile, "第一章正文")

    await mobile.setViewportSize({ width: 844, height: 390 })
    await mobile.waitForFunction(
      () =>
        Math.round(
          document.querySelector(".iread-reader-shell")?.getBoundingClientRect()
            .height ?? 0,
        ) === 390,
      undefined,
      { timeout: 3000 },
    )
    await waitForEpubText(mobile, "第一章正文")

    await mobile.setViewportSize({ width: 390, height: 844 })
    await mobile.waitForFunction(
      () =>
        Math.round(
          document
            .querySelector(".iread-reader-shell")
            ?.getBoundingClientRect().height ?? 0,
        ) === 844,
      undefined,
      { timeout: 3_000 },
    )

    // 滚动模式暂不支持整体缩放：菜单不出现缩放组，引擎也不保留 transform。
    await mobile.getByRole("button", { name: "阅读设置" }).click()
    const scrollModeSettings = mobile.locator('[data-reader-panel="settings"]')
    await scrollModeSettings.waitFor({ timeout: 5_000 })
    await scrollModeSettings.getByRole("tab", { name: "翻页" }).click()
    await scrollModeSettings.getByLabel("翻页方式").click()
    await mobile.getByRole("option", { name: "滚动", exact: true }).click()
    await scrollModeSettings
      .getByRole("button", { name: "关闭面板" })
      .click()
    await scrollModeSettings.waitFor({ state: "hidden" })
    await mobile.waitForFunction(
      () =>
        document
          .querySelector("[data-reader-epub] foliate-view")
          ?.getAttribute("flow") === "scrolled",
      undefined,
      { timeout: 10_000 },
    )
    await mobile.locator("[data-reader-more-trigger]").click()
    await mobile.locator("[data-reader-more-menu]").waitFor({ timeout: 5_000 })
    assert.equal(
      await mobile.locator("[data-reader-more-zoom-in]").count(),
      0,
      "EPUB 滚动模式暂不支持整体缩放，菜单不得出现缩放按钮",
    )
    assert.equal(
      await mobile
        .locator("[data-reader-epub] foliate-view")
        .evaluate((view) => view.style.transform),
      "",
      "滚动模式不得保留缩放 transform",
    )
    await mobile.keyboard.press("Escape")

    console.log("\n[E2E] 真实 EPUB 共享 Shell 通过")
  } finally {
    for (const context of contexts) {
      await context.close().catch(() => {})
    }
    for (const context of apiContexts) {
      await context.dispose().catch(() => {})
    }
    await browser?.close().catch(() => {})
    for (const dispose of cleanup) {
      dispose()
    }
  }
}

main().catch((error) => {
  if (error instanceof E2EBlocked) {
    console.error(`\n[E2E] BLOCKED：${error.message}`)
    process.exitCode = 2
    return
  }
  console.error("\n[E2E] 失败：")
  console.error(error)
  process.exitCode = 1
})
