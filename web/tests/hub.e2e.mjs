import { createServer } from "node:http"
import { chromium } from "playwright"
import assert from "node:assert/strict"
const baseURL = process.env.IREAD_HUB_TEST_URL
assert.match(baseURL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/)
const model = createServer((req, res) => {
  let body = ""
  req.on("data", (d) => (body += d))
  req.on("end", () => {
    const valid = body.includes("测试剪藏正文")
    res.writeHead(valid ? 200 : 400, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ choices: [{ message: { content: "已核对资料 [1]" } }] }))
  })
})
await new Promise((resolve) => model.listen(19878, "127.0.0.1", resolve))
const browser = await chromium.launch({ args: ["--no-sandbox"] })
try {
  const p = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } })
  p.setDefaultTimeout(6500)
  p.on("response", (res) => {
    if (res.status() >= 400) console.error(res.status(), res.url())
  })
  p.on("pageerror", (err) => console.error(err.message))
  await p.goto("/library")
  await p.getByRole("link", { name: "阅读计划", exact: true }).click()
  await p.getByLabel("每日分钟").fill("33")
  await p.getByRole("button", { name: "制定计划" }).click()
  await p.getByText("0 / 33 分钟", { exact: false }).waitFor()
  await p.reload()
  await p.getByText("0 / 33 分钟", { exact: false }).waitFor()
  await p.getByRole("button", { name: "取消计划" }).click()
  await p.getByRole("button", { name: "制定计划" }).waitFor()
  assert.equal(await p.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  console.log("hub plan create, reload, remove OK")
  await p.goto("/library")
  const libraryTools = p.getByRole("navigation", { name: "书库工具" })
  await libraryTools.waitFor()
  assert.deepEqual(await libraryTools.locator("a").allTextContents(), ["阅读计划", "剪藏与追更", "有声书", "作品版本"])
  await libraryTools.getByText("作品版本").click()
  await p.getByText("书库暂无图书", { exact: false }).waitFor()
  await p.getByRole("button", { name: "返回书库" }).click()
  await libraryTools.getByText("剪藏与追更").click()
  await p.getByLabel("内容类型").waitFor()
  await p.goto("/library?text=来自分享%20https%3A%2F%2Fexample.com%2Fnew&title=分享测试")
  await p.locator('input[name="url"]').waitFor()
  assert.equal(await p.locator('input[name="url"]').inputValue(), "https://example.com/new")
  await p.goto("/discover?url=https%3A%2F%2Fexample.com%2Fclip&title=文章测试")
  await p.waitForURL((url) => url.pathname === "/library")
  await p.getByLabel("手动正文", { exact: false }).fill("测试剪藏正文，链接 https://example.com")
  await p.getByRole("button", { name: "保存来源" }).click()
  await p.getByText("缓存入库", { exact: true }).click()
  await p.getByRole("link", { name: "阅读与下载" }).waitFor()
  await p.getByRole("button", { name: "标为已读" }).click()
  await p.getByRole("button", { name: "标为未读" }).waitFor()
  await p.reload()
  await p.getByRole("button", { name: "标为未读" }).waitFor()
  await p.getByRole("link", { name: "阅读与下载" }).click()
  await p.getByText("作品版本", { exact: true }).waitFor()
  await p.getByRole("link", { name: "开始阅读", exact: true }).first().waitFor({ timeout: 12000 })
  const first = new URL(p.url()).pathname.split("/").at(-1)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.goto("/read/" + first)
  await p
    .waitForFunction(
      () =>
        document
          .querySelector("foliate-view")
          ?.renderer?.getContents()?.[0]
          ?.doc?.body?.textContent.includes("测试剪藏正文"),
      null,
      { timeout: 4000 },
    )
    .catch(async (e) => {
      console.log(
        await p.evaluate(() => [
          document.body.innerText.slice(0, 350),
          document.querySelector("foliate-view")?.renderer?.getContents()?.[0]?.doc?.body?.innerText,
        ]),
      )
      throw e
    })
  await p.getByRole("button", { name: "更多阅读工具" }).click()
  await p.getByText("朗读与 AI 助手", { exact: true }).click()
  await p.getByRole("heading", { name: "AI 阅读助手" }).waitFor()
  await p.keyboard.press("Escape")
  console.log("desktop EPUB assistant opens from reader toolbar")
  const selection = await p.evaluate(() => {
    const view = document.querySelector("foliate-view")
    const doc = view.renderer.getContents()[0].doc
    const r = doc.createRange()
    r.selectNodeContents(doc.querySelector("p").firstChild)
    return { quote: r.toString(), cfi: view.getCFI(0, r) }
  })
  const api = p.request
  const manifest = (await (await api.get("/api/v1/books/" + first + "/manifest")).json()).data
  const spine = manifest.formatData.spine[0]
  const mark = await api.put("/api/v1/books/" + first + "/annotations", {
    data: {
      fileVersion: manifest.fileVersion,
      sectionPath: [0],
      quote: selection.quote,
      rects: [],
      locatorType: "epub-cfi",
      locatorPayload: {
        locatorVersion: 1,
        spineIndex: 0,
        resourceId: spine.resourceId,
        href: spine.href,
        cfi: selection.cfi,
        chapterProgress: 0.1,
        textQuote: null,
      },
      field: "highlighted",
      value: true,
      color: "blue",
    },
  })
  assert.equal(mark.status(), 200, await mark.text())
  await p.goto("/discover?tab=daily")
  await p.waitForURL("**/library?tab=daily")
  await p.getByRole("link", {name:"每日回顾", exact:true}).click()
  await p.getByText("明天回顾").waitFor()
  await p.goto("/excerpts")
  await p.getByRole("link", { name: "每日回顾", exact: true }).click()
  await p.waitForURL("**/excerpts?tab=review")
  assert.equal(await p.getByLabel("每日分钟").count(), 0)
  await p.getByText("明天回顾").click()
  await p.getByText("撤销回顾").click()
  await p.getByText("明天回顾").waitFor()
  const post = async (url, data) => {
    const res = await api.post(url, { data })
    assert.ok(res.ok(), await res.text())
    return (await res.json()).data
  }
  const secondSource = await post("/api/v1/publications", {
    action: "save",
    source: { kind: "article", title: "另一版本", url: "https://example.com/other" },
    text: "另一个版本的正文",
  })
  const p2 = (await (await api.get("/api/v1/publications?id=" + secondSource)).json()).data[0].firstId
  const second = await post("/api/v1/publications", { action: "cache", parts: [p2] })
  await p.goto("/books/" + first)
  await p.getByRole("link", { name: "朗读与 AI 助手" }).click()
  await p.getByRole("link", { name: "跨书问答与选书" }).click()
  await p.getByLabel("选择资料").waitFor()
  await p.goBack()
  await p.getByRole("heading", { name: "AI 阅读助手" }).waitFor()
  await p.getByRole("button", { name: "返回上一页" }).click()
  await p.getByText("关联其他版本").click()
  await p.locator('select[name="book"]').selectOption(second)
  await p.getByRole("button", { name: "关联版本" }).click()
  await p.getByRole("button", { name: "设为首选" }).last().click()
  await p.getByText("首选", { exact: false }).first().waitFor()
  await p.reload()
  await p.getByRole("button", { name: "拆分" }).first().click()
  await p.waitForFunction(
    () => Array.from(document.querySelectorAll("button")).filter((b) => b.textContent === "拆分").length < 2,
  )
  console.log("EPUB content, review undo and edition linking OK")
  await p.goto("/library?scope=text")
  await p.getByText("补建正文索引").click()
  await p.getByText(/已索引 2 本/).waitFor()
  await p.addInitScript(() => {
    const speech = new EventTarget()
    window.spoken = []
    Object.defineProperty(window, "speechSynthesis", {
      value: Object.assign(speech, {
        getVoices: () => [
          { voiceURI: "remote", localService: false, name: "外部" },
          { voiceURI: "local", localService: true, name: "本机" },
        ],
        speak: (u) => {
          window.spoken.push([u.voice.voiceURI, u.text])
          setTimeout(() => u.onend(), 30)
        },
        cancel: () => {},
      }),
    })
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: class {
        constructor(text) {
          this.text = text
        }
      },
    })
  })
  await p.goto("/discover?tab=assistant&book=" + first)
  await p.getByText("开始朗读", { exact: true }).click()
  await p.getByText("朗读结束", { exact: true }).waitFor()
  const spoken = await p.evaluate(() => window.spoken)
  assert.ok(spoken.some(([, text]) => text.includes("剪藏正文")))
  assert.ok(spoken.every(([uri]) => uri === "local"))
  console.log("TTS local voice fixture, indexed text, natural end OK")
  await p.getByLabel("检索词").fill("剪藏")
  await p.getByLabel("问题或要求").fill("文章讲什么")
  await p.getByLabel("章、页或行号").fill("1")
  await p.getByText("发送给模型").click()
  await p.getByText("已核对资料 [1]", { exact: true }).waitFor()
  await p.locator(".iread-hub article a").first().click()
  await p.waitForURL((url) => url.pathname === "/read/" + first)
  await p.getByRole("button", { name: "返回上一页" }).click()
  await p.getByRole("heading", { name: "AI 阅读助手" }).waitFor()
  await p.getByRole("link", { name: "管理索引" }).click()
  await p.waitForURL("**/library?scope=text")
  await p.getByRole("button", { name: "返回上一页" }).click()
  await p.getByRole("heading", { name: "AI 阅读助手" }).waitFor()
  console.log("indexed AI response, source link and return OK")
  for (const reduced of [false, true]) {
    await p.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" })
    await p.goto("/library")
    await p.locator(".iread-book-card__cover-link").first().waitFor()
    await p.evaluate(() => {
      window.turns = 0
      const start = document.startViewTransition.bind(document)
      document.startViewTransition = (callback) => {
        window.turns++
        return start(callback)
      }
    })
    await p.locator(".iread-book-card__cover-link").first().click()
    await p.locator(".iread-book__cover .iread-book-cover").waitFor()
    assert.equal(await p.evaluate(() => window.turns), reduced ? 0 : 1)
  }
  console.log("shared cover transition respects reduced motion")
  await p.goto("/discover?tab=content")
  await p.getByLabel("内容类型").selectOption("source")
  await p.getByLabel("名称", { exact: true }).fill("示例")
  await p.getByLabel("搜索网址", { exact: false }).fill("https://example.com/?q={q}")
  await p.getByText("保存来源").click()
  await p.getByRole("button", { name: "暂停" }).click()
  await p.getByRole("button", { name: "恢复" }).waitFor()
  console.log("source settings, pause OK")
  console.log("share + article import + EPUB view + read state OK")
  await p.goto("/discover?tab=audio")
  const wav = Buffer.alloc(160044)
  wav.write("RIFF")
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  await p.getByLabel("专辑名").fill("录音")
  await p
    .getByLabel("章节文件")
    .setInputFiles(["01.wav", "02.wav"].map((name) => ({ name, mimeType: "audio/wav", buffer: wav })))
  await p.getByRole("button", { name: "导入音频" }).click()
  await p.getByText("已保存", { exact: true }).waitFor()
  await p.getByRole("button", { name: "播放", exact: true }).first().click()
  await p.waitForFunction(() => document.querySelector("audio")?.currentTime > 0)
  await p.getByLabel("播放倍速").selectOption("1.5")
  await p.getByLabel("定时关闭").selectOption("15")
  await p.getByRole("button", { name: "下章" }).click()
  await p.waitForFunction(
    () =>
      document.querySelector("audio")?.src.endsWith("/2") &&
      document.querySelector("audio")?.playbackRate === 1.5,
  )
  assert.equal(await p.getByLabel("定时关闭").inputValue(), "active")
  await p.getByRole("button", { name: "返回书库" }).click()
  await libraryTools.waitFor()
  await p.locator(".iread-mini a").click()
  await p.waitForURL("**/library?tab=audio")
  assert.equal(await p.getByLabel("定时关闭").inputValue(), "active")
  await p.locator("audio").waitFor()
  console.log("audio upload, rate, timer, next chapter, mini player OK")
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.goto("/settings?group=appearance")
  await p.getByLabel("站点名称").fill("新书房")
  await p.getByLabel("定时明暗").check()
  assert.equal(await p.getByRole("checkbox", { name: "计划与回顾" }).count(), 0)
  await p.getByRole("checkbox", { name: "今日更新" }).uncheck()
  await p.getByRole("button", { name: "保存书房外观" }).click()
  await p.getByText("已在本机保存").waitFor()
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.reload()
  await p.getByRole("link", { name: "新书房" }).waitFor()
  await p.goto("/library")
  await p.getByRole("link", { name: "阅读计划", exact: true }).click()
  await p.getByLabel("每日分钟").waitFor()
  await p.goto("/?tab=daily")
  await p.waitForURL("**/library?tab=daily")
  await p.goto("/discover")
  await p.getByText("制定计划").waitFor()
  assert.equal(await p.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  const mobile = await browser.newPage({
    baseURL,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  })
  await mobile.goto("/discover?tab=works")
  await mobile.waitForURL("**/library?tab=works")
  await mobile.locator('.iread-mobile-nav a[aria-current="page"][href="/library"]').waitFor()
  await mobile.getByRole("heading", { name: "作品版本" }).waitFor()
  await mobile.locator(".iread-mobile-nav").waitFor()
  assert.deepEqual(await mobile.locator(".iread-mobile-nav a").allTextContents(), [
    "首页",
    "书库",
    "书摘",
    "设置",
  ])
  assert.equal(await mobile.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  console.log("appearance preferences survive reload, four mobile links OK")
} finally {
  model.close()
  await browser.close()
}
