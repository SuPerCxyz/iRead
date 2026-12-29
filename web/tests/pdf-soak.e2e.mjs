import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { chromium } from "playwright"

import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { pdfFixture } from "./reader-file-fixtures.mjs"

const base = new URL(process.env.IREAD_PDF_BENCH_URL ?? "http://127.0.0.1:1")
assert.ok(process.env.IREAD_PDF_BENCH_URL && base.protocol === "http:" && base.hostname === "127.0.0.1"
  && base.port && !["8080", "8081"].includes(base.port), "Use a dedicated loopback instance")
const minutes = Number(process.env.IREAD_PDF_SOAK_MINUTES ?? 30)
assert.ok(Number.isInteger(minutes) && minutes >= 0 && minutes <= 60)
const duration = minutes * 60_000
const size = 300_000_000
const log = values => console.log(JSON.stringify(values))

// 使用生产上传接口。原件由 Node 直接提交，避免 Playwright 将 300 MB 请求体转为 Base64。
async function upload(context, api) {
  const body = pdfFixture(false, 1500, 199500, size)
  assert.equal(body.byteLength, size)
  const intent = await api.post("/api/v1/uploads", {
    clientUploadId: randomUUID(), fileName: "qa-soak.pdf", byteSize: size,
  })
  assert.equal(intent.status, 201)
  const url = base.origin + "/api/v1/uploads/" + intent.payload.data.uploadId + "/content"
  const cookies = await context.cookies(url)
  const result = await fetch(url, {
    method: "PUT", body, redirect: "error",
    headers: {
      Origin: base.origin, "Content-Type": "application/octet-stream", "X-CSRF-Token": api.csrfToken,
      Cookie: cookies.map(c => c.name + "=" + c.value).join("; "),
    },
  })
  assert.ok(result.ok, "PDF upload: " + result.status)
  const book = (await result.json()).data
  const id = book.bookId ?? book.duplicateOfBookId
  for (let i = 0; i < 300; i++) {
    const detail = (await api.get("/api/v1/books/" + id)).payload.data
    if (detail?.status === "ready") return id
    assert.notEqual(detail?.status, "error")
    await sleep(400)
  }
  assert.fail("Index timeout")
}

// 取测试文档蓝色矩形内一点，空白或尚未绘制的 Canvas 不算可读。
async function visible(page, target) {
  await page.waitForFunction(n => {
    const c = document.querySelector('.iread-pdf__page[data-pdf-page="' + n + '"] canvas')
    if (!c || c.width < 100) return false
    const rect = c.getBoundingClientRect()
    if (rect.top >= innerHeight || rect.bottom <= 0) return false
    const color = c.getContext("2d").getImageData(c.width / 5, c.height / 5, 1, 1).data
    return color[0] < 100 && color[2] > 160
  }, target, { timeout: 30_000 })
}

const browser = await chromium.launch()
try {
  const context = await browser.newContext({ baseURL: base.origin, serviceWorkers: "block", viewport: { width: 1440, height: 900 } })
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  const id = await upload(context, api)
  const reader = "/read/" + id + "?diagnostics=1"
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = []
  const ranges = new Set()
  const network = { requests: 0, bytes: 0, cancelled: 0, duplicates: 0, failed: 0, non206: 0 }
  const metrics = []
  page.on("pageerror", e => errors.push(e.message.slice(0, 160)))
  page.on("requestfailed", r => {
    if (!r.url().includes(id) || !r.headers().range) return
    if (r.failure()?.errorText.includes("ABORTED")) network.cancelled++
    else network.failed++
  })
  page.on("response", r => {
    if (!r.url().includes(id) || r.request().method() !== "GET" || !r.headers()["content-type"]?.includes("application/pdf")) return
    network.requests++
    if (r.status() !== 206 || !r.headers()["content-range"]) network.non206++
    const range = r.headers()["content-range"]
    if (ranges.has(range)) network.duplicates++
    ranges.add(range)
    network.bytes += Number(r.headers()["content-length"])
  })
  const now = () => Math.round(performance.now())
  let start = now()
  async function sample(stage, target, ms) {
    const heap = await cdp.send("Runtime.getHeapUsage")
    const dom = await page.evaluate(() => {
      const canvases = [...document.querySelectorAll(".iread-pdf__page canvas")]
      return {
        nodes: document.querySelectorAll(".iread-pdf__page").length, canvases: canvases.length,
        pixels: canvases.reduce((s, c) => s + c.width * c.height, 0),
        panel: document.querySelector('[aria-label="阅读性能诊断"]')?.textContent,
      }
    })
    const row = { stage, time: new Date().toISOString(), target, ms, elapsedMs: now() - start, ...network, ...dom,
      jsBytes: heap.usedSize, buffers: heap.backingStorageSize }
    metrics.push(row)
    log(row)
  }
  async function jump(target) {
    const t = now()
    await page.locator("#reader-jump-page").fill(String(target))
    await page.getByRole("button", { name: "跳转", exact: true }).click()
    await visible(page, target)
    return now() - t
  }
  log({ engine: browser.version(), minutes, size, pages: 1500, sample: "clustered page dictionaries and padded text streams" })
  await page.goto(reader, { waitUntil: "domcontentloaded" })
  await visible(page, 1)
  const firstMs = now() - start
  await page.waitForLoadState("networkidle")
  await sample("cold", 1, firstMs)
  assert.ok(network.bytes > 0 && network.bytes < size)
  // 远跳、末页、往返缓存与快速改变目标。
  for (const target of [500, 1500, 100, 101, 100, 99, 101, 10, 500, 20]) {
    const ms = await jump(target)
    await sample("jump", target, ms)
  }
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: 140, downloadThroughput: 2_000_000, uploadThroughput: -1,
  })
  for (const n of [1220, 320, 1300, 411, 707, 1100]) {
    await page.locator("#reader-jump-page").fill(String(n))
    await page.locator("#reader-jump-page").press("Enter")
    await sleep(90)
  }
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  })
  await sleep(750)
  const distantMs = await jump(830)
  await sleep(2400)
  await page.waitForLoadState("networkidle")
  await sample("after-fast-jumps", 830, distantMs)
  await cdp.send("HeapProfiler.collectGarbage")
  start = now()
  await sample("start", 830, 0)
  assert.ok(metrics.at(-1).panel)
  let turns = 0
  const latencies = []
  while (now() - start < duration) {
    const next = 1 + ((830 + turns) % 1500)
    latencies.push(await jump(next))
    turns++
    if (turns % 12 === 0 || turns === 1) await sample("read", next, latencies.at(-1))
    await sleep(Math.max(0, Math.min(duration, turns * 5000) - (now() - start)))
  }
  const elapsed = now() - start
  const last = 1 + ((829 + turns) % 1500)
  await visible(page, last)
  await sample("end", last, 0)
  await cdp.send("HeapProfiler.collectGarbage")
  await sample("end-gc", last, 0)
  await page.locator(".iread-reader-shell__back-button").click()
  await page.waitForURL(url => !url.pathname.startsWith("/read/"))
  await page.locator(".iread-pdf__page canvas").first().waitFor({ state: "detached" })
  await page.waitForLoadState("networkidle")
  await cdp.send("HeapProfiler.collectGarbage")
  await sample("closed", last, 0)
  assert.equal(metrics.at(-1).canvases, 0)
  const saved = (await api.get("/api/v1/books/" + id + "/progress")).payload.data
  assert.equal(saved?.locatorPayload.page, last)
  const before = { ...network }
  const warm = now()
  await page.goto(reader, { waitUntil: "domcontentloaded" })
  await visible(page, last)
  const warmMs = now() - warm
  await sleep(2400)
  await page.waitForLoadState("networkidle")
  await sample("warm", last, warmMs)
  latencies.sort((a, b) => a - b)
  log({ elapsed, turns, last, warmMs, warmBytes: network.bytes - before.bytes,
    warmRequests: network.requests - before.requests, p95: latencies[Math.floor(turns * .95)],
    peakSamples: Object.fromEntries(["jsBytes", "buffers", "nodes", "pixels", "canvases"].map(k => [k, Math.max(...metrics.map(row => row[k]))])) })
  assert.ok(elapsed >= duration && (minutes === 0 || turns > 0))
  assert.ok(metrics.every(row => row.nodes < 32))
  assert.equal(network.non206, 0)
  assert.equal(network.failed, 0)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
