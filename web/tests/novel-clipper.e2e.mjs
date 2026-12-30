import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"
import { readVisible } from "../../tools/iread-clipper/extract.js"

// 使用合成页面，禁止请求真实第三方站点。扩展本身只保留 activeTab 与 scripting。
const folder = new URL("../../tools/iread-clipper/", import.meta.url)
const manifest = JSON.parse(readFileSync(new URL("manifest.json", folder)))
assert.deepEqual(manifest.permissions.toSorted(), ["activeTab", "scripting"])
for (const field of ["host_permissions", "optional_host_permissions", "content_scripts", "background"]) {
  assert.equal(manifest[field], undefined)
}
const popup = readFileSync(new URL(manifest.action.default_popup, folder), "utf8")
const ids = [...popup.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
assert.equal(new Set(ids).size, ids.length, "同名控件会让导出的章名和输入框不一致")
const dir = fileURLToPath(folder)
const context = await chromium.launchPersistentContext("", { channel: "chromium", serviceWorkers: "block",
  args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir] })
const samples = [
  ["ixdzs8.com/read/121/p1.html", ".page-content"],
  ["www.69shuba.com/txt/121/1", ".txtnav"],
  ["www.piaotia.com/html/0/121/1.html", "#content"],
  ["www.qidian.com/chapter/121/1/", ".read-content"],
  ["fanqienovel.com/reader/123", ".muye-reader-content"],
  ["www.qimao.com/shuku/121-1/", ".chapter-detail-article"],
  ["read.zongheng.com/chapter/121/1.html", ".contentbox"],
]
const expected = "夜里，风吹过。\n\n“几点？”\n“七点。”\n***\n灯塔亮起。"
const chapter = `<h1>晨曦</h1><p>夜里，<span>风</span>吹过。</p><br>“几点？”<br>“七点。”<hr>
  <span class="ad-slot">广告</span><div class="related-books">相关推荐</div><div class="reader-nav">导航</div>
  <div style="overflow:hidden;width:16px;white-space:nowrap">只显示部分文字</div>
  <nav>翻页</nav><aside>广告</aside><span class="ads">推广</span><div aria-hidden="true">隐藏</div>
  <span style="opacity:0">隐藏</span><div hidden>隐藏</div><div style="display:none">隐藏</div>
  <div style="position:absolute;left:-9999px">隐藏</div><div style="color:transparent">隐藏</div>
  <div style="overflow:hidden;height:0">隐藏</div><p>灯塔亮起。</p><a href="next">下一章</a>
  <form><input value="private"><span>账号</span></form><footer>导航</footer>`

try {
  const page = await context.newPage()
  let html, request = 0
  await context.route("**/*", route => route.request().resourceType() === "document"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort())
  const visit = async (url, content) => {
    html = '<!doctype html><meta charset="utf-8"><main><div class="book-name">海风<span hidden>隐藏</span></div>' + content + "</main>"
    await page.goto("https://" + url + "?from=sample" + (++request) + "#fragment")
  }
  for (const [url, selector] of samples) {
    const attr = selector.startsWith("#") ? "id" : "class"
    await visit(url, "<div " + attr + '="' + selector.slice(1) + '">' + chapter + "</div>")
    const { data, error } = await page.evaluate(readVisible, "chapter")
    assert.equal(error, undefined, url)
    assert.equal(data.title, "海风")
    assert.deepEqual(data.chapters, [{ title: "晨曦", url: "https://" + url, text: expected }], url)
    await page.locator("p").last().selectText()
    const selected = await page.evaluate(readVisible, "selection")
    assert.equal(selected.data.chapters[0].text, "灯塔亮起。")
  }
  console.log("PASS 7 个站点的章节、段落、分隔、隐藏元素、选文和来源")
  const url = samples[2][0]
  for (const content of [
    '<div id="content" style="user-select:none">禁止复制</div>',
    '<div id="content">试读</div><div class="vip-cover"></div>',
    '<div id="content">试读</div><div>订阅后继续阅读</div>',
    '<div id="content">正文</div><div class="captcha"></div>',
    '<div id="content" style="filter: blur(8px)">模糊文字</div>',
    '<div id="content">字形异常\uE112</div>',
    '<div hidden id="content">隐藏</div><article>推荐</article>',
    '<article>第一章</article><article>第二章</article>',
    '<div id="content"><p>***</p></div>',
    '<div id="content">' + "多".repeat(350000) + "</div>",
  ]) {
    await visit(url, content)
    const out = await page.evaluate(readVisible, "chapter")
    assert.ok(out.error && !out.data, content.slice(0, 60))
  }
  await visit(samples[3][0], '<div class="read-content-wrapper"><div class="read-content">嵌套正文</div></div>')
  assert.equal((await page.evaluate(readVisible, "chapter")).data.chapters[0].text, "嵌套正文")
  await visit(url, '<div id="content"><h2>后记</h2><p>　　请收藏本站，这是故事里的原话。</p><p>&nbsp;</p><p>晚安。</p></div>')
  assert.equal((await page.evaluate(readVisible, "chapter")).data.chapters[0].text, "后记\n　　请收藏本站，这是故事里的原话。\n\n晚安。")
  await visit(url, '<div id="content">可见<span style="opacity:0">隐藏</span></div>')
  await page.locator("#content").selectText()
  assert.ok((await page.evaluate(readVisible, "selection")).error)
  await visit("www.69shuba.com/book/121/", '<a href="/txt/121/8">乙</a><a href="/txt/121/4">甲</a><a href="/txt/121/5" hidden>其他</a>')
  assert.deepEqual((await page.evaluate(readVisible, "catalog")).data.chapters.map(c => c.title), ["甲", "乙"])
  assert.ok((await page.evaluate(readVisible, "chapter")).error)
  console.log("PASS 目录、复制限制、验证与订阅、空白与过量、字形异常保护")
  // 原生工具栏需在隔离显示器上人工或系统级触发。此处只测弹窗逻辑，不写宿主剪贴板。
  const panel = await context.newPage()
  panel.setDefaultTimeout(3000)
  await panel.route("https://clipper.invalid/*", route => {
    const name = new URL(route.request().url()).pathname.slice(1)
    if (!["popup.html", "popup.css", "popup.js", "extract.js"].includes(name)) return route.abort()
    return route.fulfill({ path: fileURLToPath(new URL(name, folder)) })
  })
  await panel.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async text => {
        if (window.deny) throw Error("blocked")
        window.copied = text
      },
    } })
    window.chrome.tabs = { query: async () => [{ id: 1 }] }
    window.chrome.scripting = { executeScript: async () => [{ result: { data: {
      schemaVersion: 1, title: "潮汐来信", author: "", partial: true, url: "https://ixdzs8.com/read/121/p1.html",
      chapters: [{ title: "潮水", url: "https://ixdzs8.com/read/121/p1.html", text: "船帆。\n海灯。" }],
    } } }] }
  })
  await panel.goto("https://clipper.invalid/popup.html")
  await panel.locator("#readChapter").click()
  await panel.locator("#chapter").fill("第一章 潮水")
  await panel.locator("#chapter").press("Enter")
  assert.equal(await panel.evaluate(() => window.copied), undefined)
  await panel.locator("#copy").click()
  await panel.getByText(/已复制 JSON/).waitFor()
  const copied = await panel.evaluate(() => JSON.parse(window.copied))
  assert.equal(copied.chapters[0].title, "第一章 潮水")
  await panel.evaluate(() => { window.deny = true })
  await panel.locator("#copy").click()
  await panel.getByText(/无法写入剪贴板/).waitFor()
  const [download] = await Promise.all([panel.waitForEvent("download"), panel.locator("#download").click()])
  assert.deepEqual(JSON.parse(readFileSync(await download.path(), "utf8")), copied)
  console.log("PASS 主动复制及拒绝后的文件回退（模拟剪贴板）")
} finally {
  await context.close()
}
