// executeScript 在当前标签页的隔离环境中执行此函数，无外部状态或网络请求。
export function readVisible(mode) {
  const rules = {
    "ixdzs8.com": [/^\/read\/(\d+)(?:\/|\/index\.html)?$/, /^\/read\/(\d+)\/p?\d+(?:_\d+)?\.html$/],
    "www.69shuba.com": [/^\/(?:book|txt)\/(\d+)(?:\/|\.html?|\/index\.html)?$/, /^\/txt\/(\d+)\/\d+(?:_\d+)?(?:\.html?)?$/],
    "www.piaotia.com": [/^\/(?:html|bookinfo)\/(\d+\/\d+)(?:\/|\.html|\/index\.html)?$/, /^\/html\/(\d+\/\d+)\/\d+(?:_\d+)?\.html$/],
    "www.qidian.com": [/^\/book\/(\d+)(?:\/|\/catalog\/?)?$/, /^\/chapter\/(\d+)\/\d+\/?$/],
    "fanqienovel.com": [/^\/page\/(\d+)\/?$/, /^\/reader\/\d+\/?$/],
    "www.qimao.com": [/^\/shuku\/(\d+)\/?$/, /^\/shuku\/(\d+)-\d+\/?$/],
    "www.zongheng.com": [/^\/(?:detail|showchapter)\/(\d+)(?:\.html|\/)?$/, /^\/chapter\/(\d+)\/\d+\.html$/],
  }
  const aliases = { "read.zongheng.com": "www.zongheng.com", "read.qidian.com": "www.qidian.com" }
  function address(raw) {
    let url
    try { url = new URL(raw, location.href) } catch { return null }
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.pathname.length > 256) return null
    const site = aliases[url.hostname] || url.hostname
    if (!Object.hasOwn(rules, site)) return null
    const [bookRule, chapterRule] = rules[site]
    const book = site === url.hostname && bookRule.exec(url.pathname)
    const chapter = chapterRule.exec(url.pathname)
    if (!book && !chapter) return null
    return { url: url.origin + url.pathname, site, id: (book || chapter)[1], chapter: !!chapter }
  }
  const page = address(location.href)
  if (!page) return { error: "请在支持的 HTTPS 作品、目录或章节页使用此工具。" }
  const protectedArea = "input,textarea,form,select,[contenteditable],[hidden],[inert],[aria-hidden=true],footer,.book-recommend,.recommend,.recommendation,.related,.comments,.advert,.ads,.ad"
  const unavailable = /[\uFFFD\u0000]|\p{Co}/u
  const blocked = /登录后阅读|请先登录|解锁本章|订阅本章|本章为VIP|购买本章|人机验证|安全验证|访问受限|captcha/i
  function visible(el) {
    if (!(el instanceof Element) || el.closest(protectedArea) || !el.getClientRects().length) return false
    for (let n = el; n; n = n.parentElement) {
      const style = getComputedStyle(n)
      if (style.visibility !== "visible" || style.display === "none" || style.opacity === "0" || style.contentVisibility === "hidden") return false
    }
    return true
  }
  function label(selector) {
    const el = document.querySelector(selector)
    if (!visible(el)) return ""
    const value = el.innerText.trim().replace(/\s+/g, " ")
    return unavailable.test(value) ? "" : value.slice(0, 256)
  }
  if (blocked.test(document.title) || [...document.querySelectorAll(".captcha,.paywall,.vip-cover,.verify-page,#challenge-form,.reader-paywall,.subscribe-mask")].some(el => el.getClientRects().length)) {
    return { error: "请在原站处理访问限制。本工具不处理验证或受限内容。" }
  }
  const result = {
    schemaVersion: 1, url: page.url, partial: true, chapters: [],
    title: page.chapter ? label(".muye-reader-nav-title,.book-name,.book-info--title") : label("h1,.book-name,.book-info--title,.book-detail-info .title"),
    author: label(".author-name-text,.author-name,.author-info--name").slice(0, 128),
  }
  if (page.site === "www.69shuba.com") result.title = result.title.replace(/最新章节(?:列表)?$/, "")
  if (mode === "selection") {
    if (!page.chapter) return { error: "请在章节页选中需要保存的正文。" }
    const selection = window.getSelection()
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return { error: "未找到选文，请先在原站章节正文中选中文字。" }
    const range = selection.getRangeAt(0)
    const parent = range.commonAncestorContainer
    const root = parent.nodeType === Node.TEXT_NODE ? parent.parentElement : parent
    if (!visible(root) || !range.getClientRects().length || getComputedStyle(root).userSelect === "none") {
      return { error: "请只选择可见且允许复制的普通正文。" }
    }
    for (const el of root.querySelectorAll("*")) {
      if (!range.intersectsNode(el) || el.tagName === "BR") continue
      if (!visible(el) || getComputedStyle(el).userSelect === "none") return { error: "选文含隐藏、表单或不可复制区域，请缩小选区。" }
    }
    const text = selection.toString().trim()
    if (!text || unavailable.test(text) || blocked.test(text)) return { error: "正文为空、受限或字形异常，无法导出。" }
    if (new TextEncoder().encode(text).length > 1048576) return { error: "单章选文不得超过 1 MiB。" }
    result.chapters.push({ title: label(".muye-reader-title,.chapter-title,.j_chapterName") || label("h1"), url: page.url, text })
  } else {
    if (page.chapter) return { error: "请在作品或目录页读取章节列表。" }
    const seen = new Set()
    for (const link of document.querySelectorAll("a[href]")) {
      const item = address(link.href)
      if (!item?.chapter || item.site !== page.site || (item.id && item.id !== page.id) || seen.has(item.url)) continue
      if (page.site === "fanqienovel.com" && !link.closest(".chapter-item,.chapter-list,.chapter")) continue
      if (!visible(link) || link.closest(".latest,.info-last,.book-info--chapter,.update-chapter-title,.related-books")) continue
      const title = link.innerText.trim().replace(/\s+/g, " ")
      if (!title || unavailable.test(title) || blocked.test(title) || /^(开始阅读|立即阅读|下一章|上一章|免费阅读|继续阅读)$/.test(title)) continue
      const row = link.closest("li,dd,.chapter-item") || link
      const locked = !!(row.matches(".vip,.locked,.lock") || row.querySelector(".vip,.locked,.lock,.chapter-item-lock,.icon-lock"))
      if (seen.size >= 20000) return { error: "目录超过 20000 项，请选择较短的目录。" }
      seen.add(item.url)
      result.chapters.push({ title: title.slice(0, 256), url: item.url, locked })
    }
    if (page.site === "www.69shuba.com" && result.chapters.length > 1) {
      const number = c => Number(c.url.split("/").at(-1))
      if (number(result.chapters[0]) > number(result.chapters.at(-1))) result.chapters.reverse()
    }
    if (page.site === "ixdzs8.com" && result.chapters.every(c => /\/p\d+\.html$/.test(c.url))) {
      const number = c => Number(c.url.match(/\/p(\d+)\.html$/)[1])
      result.chapters.sort((a, b) => number(a) - number(b))
    }
    if (!seen.size) return { error: "没有找到可用目录。请在原站展开目录，或改从章节页导出选文。" }
  }
  return { data: result }
}
