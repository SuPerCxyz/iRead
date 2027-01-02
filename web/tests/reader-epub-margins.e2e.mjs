import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"

import { AuthedApi, ensureAdmin } from "./auth-helpers.mjs"
import { uploadFixture } from "./reader-file-fixtures.mjs"
import { zipReaderFixture } from "./reader-improvements-fixtures.mjs"

const connectionPath = process.env.IREAD_READER_FIX_CONNECTION
const fixture = connectionPath?.startsWith("/tmp/") ? JSON.parse(readFileSync(connectionPath, "utf8")) : null
const base = new URL(fixture?.webBase ?? process.env.IREAD_EPUB_MARGINS_URL ?? "http://127.0.0.1:1")
assert.ok((fixture || process.env.IREAD_EPUB_MARGINS_URL) && base.hostname === "127.0.0.1" &&
  !["8080", "8081"].includes(base.port), "请提供隔离的 EPUB 测试连接或空白回环实例")
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

// 带有出版方强制样式、普通和嵌套段落、纯图及图文混排的独立回归样本。
function epubSample() {
  const id = crypto.randomUUID()
  const image = '<img width="8" height="8" alt="图" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" />'
  const long = Array.from({ length: 100 }, (_, n) =>
    `<p id="p${n}">${n === 35 ? '<a id="back" href="#first">返回</a>' : ""}第${n}段${"这是段落位置测试，连续调整后原位置仍应在视口内。".repeat(10)}</p>`).join("")
  return zipReaderFixture([
    ["mimetype", "application/epub+zip"],
    ["META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ["book.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier id="id">${id}</dc:identifier><dc:title>重排 ${id}</dc:title><dc:language>zh-CN</dc:language></metadata>
      <manifest><item id="body" href="body.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="body"/></spine></package>`],
    ["body.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>重排</title>
      <style>
      #wrap .prose, #wrap span { font: 900 38px/3 monospace !important; color:red !important;
          margin: 40px !important; text-align: right !important; text-indent: 80px !important; }
      #wrap span { margin:0 !important; }
      body { padding: 17px !important; }
      #wide { width: 1152px; height: 289px; }
      #picture { margin: 7px; text-align:center; }
      </style></head><body><div id="wrap"><div id="nested">
      <p class="prose" id="first">段落甲</p>
      <div class="prose" id="second" style="font-size:51px!important; margin:22px!important">段落乙</div>
      <div class="prose" id="third"><span>段落丙</span></div>
      <p class="prose" id="mixed">随文小图${image}<a id="jump" href="#p35">跳转</a></p></div>
      <p id="picture">${image}</p><figure><figcaption><div id="caption">图注</div></figcaption></figure>
      ${long}
      <div><a><img id="wide" alt="独立插图" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAIAAAB2XpiaAAAAC0lEQVR4nGNgQAIAAA0AATBGj/4AAAAASUVORK5CYII=" /></a></div>
      </div></body></html>`],
  ])
}

async function createBook(context) {
  const api = new AuthedApi(context.request, base.origin)
  await ensureAdmin(api, base.origin)
  return uploadFixture(base, api, "epub", epubSample())
}

// 链接获得指针焦点后，分页器曾在下一帧把视口从目标段落拉回原页。
async function checkLink(page) {
  const point = await page.evaluate(() => {
    const { doc } = document.querySelector("foliate-view").renderer.getContents()[0]
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const link = doc.getElementById("jump").getBoundingClientRect()
    return { x: frame.x + link.x + 8, y: frame.y + link.y + 6 }
  })
  await page.mouse.click(point.x, point.y)
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.page > 2)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const destination = await page.evaluate(() => {
    const view = document.querySelector("foliate-view")
    const { doc } = view.renderer.getContents()[0]
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const link = doc.getElementById("back").getBoundingClientRect()
    const host = view.getBoundingClientRect()
    return frame.x + link.left >= host.left && frame.x + link.right <= host.right
  })
  assert.ok(destination, "链接应停在目标段落")
  await page.keyboard.press("Tab")
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.getContents()[0].doc.activeElement.id === "back")
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.page === 1)
  console.log("PASS 页内链接跳转与键盘返回")
}

function measuredText(page) {
  return page.evaluate(() => {
    const view = document.querySelector("foliate-view")
    const renderer = view.renderer
    const { doc } = renderer.getContents()[0]
    const host = view.getBoundingClientRect()
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const dx = frame.x - host.x
    const byId = id => doc.getElementById(id)
    const rect = id => byId(id).getBoundingClientRect()
    const style = node => doc.defaultView.getComputedStyle(node)
    const range = doc.createRange()
    range.selectNodeContents(byId("first"))
    const text = range.getClientRects()[0]
    const secondColumn = Array.from(doc.querySelectorAll("p")).flatMap(n => [...n.getClientRects()])
      .find(box => box.x + dx > host.width / 2 && box.right + dx <= host.width + 1)
    const paras = ["first", "second", "third", "mixed"].map(byId)
    const left = rect("first").x + dx
    return {
      page: renderer.page, pages: renderer.pages, host: host.width, left,
      glyph: text.x + dx, right: host.width - dx - (secondColumn ?? rect("first")).right,
      gutter: secondColumn && secondColumn.left - rect("first").right,
      gaps: paras.slice(1).map((node, i) => node.getBoundingClientRect().top - paras[i].getBoundingClientRect().bottom),
      marked: ["wrap", "nested", "picture", "caption"].some(id => byId(id).hasAttribute("data-iread-paragraph")),
      picture: [style(byId("picture")).marginLeft, style(byId("picture")).textAlign, byId("picture").firstElementChild.naturalWidth],
      bg: style(doc.body).backgroundColor,
      fonts: [...paras, byId("third").firstElementChild].map(node => {
        const s = style(node)
        return [s.fontSize, s.fontWeight, s.lineHeight, s.fontFamily, s.color, s.textAlign]
      }),
    }
  })
}

function near(value, expected, label) {
  assert.ok(Math.abs(value - expected) <= 1, label + ": " + value + " vs " + expected)
}

async function checkText(page, horizontal, waitSaved, double = false, minimum = 0) {
  const steps = []
  for (const [key, percent] of [["Home", 0], ["ArrowRight", 1], ["ArrowRight", 2], ["End", 12]]) {
    await horizontal.press(key)
    await waitSaved()
    const m = await measuredText(page)
    const expected = Math.max(minimum, Math.min(m.host * percent / 100, (m.host - 240) / 2))
    near(m.left, expected, "段落左边距")
    near(m.right, expected, "段落右边距")
    near(m.glyph, expected, "文字起点")
    if (double) near(m.gutter, 24, "栏间距")
    steps.push(m.left)
  }
  console.log("PASS 实际外留白", steps, double ? "双栏" : "单栏")
  await horizontal.press("Home")
  await waitSaved()
}

// 验证分页器跨页后第二栏的实际文字和覆盖层坐标，不只检查两栏设置值。
async function checkSpread(page) {
  await page.getByRole("button", { name: "关闭面板" }).click()
  const first = (await measuredText(page)).page
  const turn = async (key, target) => {
    await page.evaluate(() => {
      const renderer = document.querySelector("foliate-view").renderer
      const positions = new Set()
      const sample = () => positions.add(renderer.start)
      renderer.addEventListener("scroll", sample)
      window.finishTurnSample = () => {
        renderer.removeEventListener("scroll", sample)
        return positions.size
      }
    })
    await page.getByRole("button", { name: key, exact: true }).click()
    await page.waitForFunction(target => {
      const r = document.querySelector("foliate-view").renderer
      return Math.abs(r.start - target * r.size) < 1
    }, target)
    assert.ok(await page.evaluate(() => window.finishTurnSample() > 1), "轻量动画翻页应出现中间帧")
  }
  await turn("下一处", first + 1)
  const targetId = await page.evaluate(() => {
    const view = document.querySelector("foliate-view")
    const { doc } = view.renderer.getContents()[0]
    const host = view.getBoundingClientRect()
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const node = [...doc.querySelectorAll('p[id^="p"]')].find(node => {
      const rect = node.getClientRects()[0]
      return rect && rect.left + frame.x > host.x + host.width / 2 &&
        rect.right + frame.x <= host.right + 1 && rect.height >= 50
    })
    if (!node) throw new Error("没有找到可选取的第二栏文字")
    const range = doc.createRange()
    range.setStart(node.firstChild, 0)
    range.setEnd(node.firstChild, 5)
    doc.getSelection().removeAllRanges()
    doc.getSelection().addRange(range)
    doc.dispatchEvent(new Event("selectionchange"))
    return node.id
  })
  await page.getByRole("button", { name: "绿色高亮" }).click()
  await page.waitForFunction(() => document.querySelector("foliate-view").renderer.getContents()[0]
    .overlayer.element.querySelector("[data-iread-highlight] rect") !== null)
  const { marked, selected } = await page.evaluate(id => {
    const { doc, overlayer } = document.querySelector("foliate-view").renderer.getContents()[0]
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const range = doc.createRange()
    range.setStart(doc.getElementById(id).firstChild, 0)
    range.setEnd(doc.getElementById(id).firstChild, 5)
    const { x, y } = range.getClientRects()[0]
    return {
      marked: overlayer.element.querySelector("[data-iread-highlight] rect").getBoundingClientRect().toJSON(),
      selected: { x: x + frame.x, y: y + frame.y },
    }
  }, targetId)
  near(marked.x, selected.x, "第二栏标注横坐标")
  near(marked.y, selected.y, "第二栏标注纵坐标")
  await turn("上一处", first)
  await page.getByRole("button", { name: "阅读设置", exact: true }).click()
  await page.getByRole("tab", { name: "翻页" }).click()
  console.log("PASS 双栏翻页、返回与第二栏选区高亮坐标")
}

async function checkTypography(page, tab, choose, waitSaved) {
  const slider = name => page.getByRole("slider", { name, exact: true })
  const original = await measuredText(page)
  assert.equal(original.marked, false)
  assert.deepEqual(original.picture, ["7px", "center", 1])
  assert.deepEqual(original.gaps, [0, 0, 0])
  assert.equal(original.fonts[0][3], "monospace")
  await tab("字体")
  await choose("fontFamily", "衬线")
  for (const [label, steps] of [["字号", 4], ["字重", 3], ["行高", 8]]) {
    for (let i = 0; i < steps; i++) await slider(label).press("ArrowRight")
    await waitSaved()
  }
  await tab("排版")
  for (const label of ["段间距", "首行缩进"]) await slider(label).press("End")
  await choose("align", "两端对齐")
  await tab("主题")
  await choose("theme", "深蓝黑")
  const changed = await measuredText(page)
  assert.notEqual(changed.bg, original.bg)
  assert.notEqual(changed.fonts[0][4], original.fonts[0][4])
  assert.equal(changed.marked, false)
  assert.deepEqual(changed.picture, original.picture)
  for (const font of changed.fonts) {
    assert.deepEqual(font.slice(0, 3), ["20px", "700", "40px"])
    assert.ok(font[3].includes("Georgia"))
    assert.equal(font[4], changed.fonts[0][4])
    if (font !== changed.fonts.at(-1)) assert.equal(font[5], "justify")
  }
  near(changed.glyph - changed.left, 40, "2em 首行缩进")
  for (const gap of changed.gaps) near(gap, 60, "3em 段间距")
  console.log("PASS 段落、插图、字体、行高、字重、缩进、对齐和主题", changed.gaps)
  await page.locator("summary").filter({ hasText: "兼容性" }).click()
  await choose("publisherCSSMode", "不加载出版方样式")
  await page.waitForFunction(() => {
    const doc = document.querySelector("foliate-view").renderer.getContents()[0]?.doc
    return doc?.getElementById("picture") && getComputedStyle(doc.getElementById("picture")).textAlign !== "center"
  })
  assert.deepEqual((await measuredText(page)).gaps, changed.gaps)
  await tab("排版")
  await slider("首行缩进").press("Home")
  await slider("段间距").press("Home")
  await waitSaved()
}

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
  for (const width of [1440, 382]) {
    const context = await browser.newContext({
      baseURL: base.origin,
      storageState: fixture?.statePath,
      viewport: { width, height: 900 },
      isMobile: width < 768,
      hasTouch: width < 768,
      serviceWorkers: "block",
    })
    try {
      const bookId = fixture?.bookId ?? await createBook(context)
      const page = await context.newPage()
      page.setDefaultTimeout(7000)
      await page.goto("/read/" + bookId)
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
      if (!fixture && width < 768) {
        const picture = await page.evaluate(async () => {
          const { doc } = document.querySelector("foliate-view").renderer.getContents()[0]
          const image = doc.getElementById("wide")
          await image.decode()
          const rect = image.getBoundingClientRect()
          return { width: rect.width, height: rect.height, inline: doc.querySelector("#mixed img").width }
        })
        assert.ok(picture.width > 0 && picture.width <= width)
        assert.ok(Math.abs(picture.height - picture.width / 4) < 1, "缩窄时不能保留出版方的固定高度")
        assert.equal(picture.inline, 8)
      }
      if (!fixture && width === 1440) await checkLink(page)
      if (width < 768 && !(await panel.isVisible())) {
        await page.touchscreen.tap(width / 2, 450)
      }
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

      if (!fixture) {
        await checkText(page, horizontal, waitSaved)
        if (width === 1440) {
          await tab("翻页")
          await choose("columns", "双栏（可用时）")
          await choose("animation", "轻量")
          await tab("排版")
          await checkText(page, horizontal, waitSaved, true)
          await checkSpread(page)
          await choose("animation", "无")
          assert.equal(await page.evaluate(() => document.querySelector("foliate-view").renderer.hasAttribute("animated")), false)
          await choose("columns", "单栏")
          await tab("排版")
        }
        await checkTypography(page, tab, choose, waitSaved)
      }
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
      if (!fixture) {
        await checkText(page, horizontal, waitSaved, false, width === 382 ? 6 : 0)
        const spacing = page.getByRole("slider", { name: "段间距" })
        await spacing.press("ArrowRight")
        await waitSaved()
        for (const gap of (await measuredText(page)).gaps) near(gap, 2, "滚动段距")
      }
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
      if (!fixture) {
        // 不等滚动回调落盘就重排，验证阅读器按实际可见段落定位。
        await page.evaluate(() => {
          const { doc } = document.querySelector("foliate-view").renderer.getContents()[0]
          const target = doc.getElementById("p35").getBoundingClientRect()
          doc.defaultView.frameElement.parentElement.parentElement.scrollTop = target.top + target.height / 2
        })
        await horizontal.press("End")
        await waitSaved()
        assert.equal((await geometry(page)).paragraph, "p35")
        await page.evaluate(() => {
          const { doc } = document.querySelector("foliate-view").renderer.getContents()[0]
          doc.defaultView.frameElement.parentElement.parentElement.scrollTop = 0
        })
        await horizontal.press("Home")
        await waitSaved()
        assert.equal((await geometry(page)).offset, 0, "回到章首后立即重排不能跳回旧位置")
      }
      const profile = width < 768 ? "mobile" : "web"
      const response = await context.request.get("/api/v1/books/" + bookId + "/reader-overrides?profile=" + profile)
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
