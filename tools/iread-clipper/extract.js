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
  const protectedArea = "input,textarea,form,select,button,[contenteditable],[hidden],[inert],[aria-hidden=true i],footer,aside,.book-recommend,.recommend,.recommendation,.related,.comments,.advert,.ads,.ad,.adsbox,.advertisement,.ad-slot,.related-books,.reader-nav,.ad-wrapper,.ad-container,.ad-banner,.chapter-ad,.chapter-ads,.reader-ad,.watermark,.water-mark,.share-tools,.chapter-nav,.read-tools,.pagination,.pager,.related-chapters,.recommend-list,[role=advertisement],[role=toolbar],[rel~=sponsored]"
  const unavailable = /[\uFFFD\u0000]|\p{Co}/u
  const blocked = /登录后(?:继续|方可|即可|才可|可)?(?:免费)?(?:阅读|查看)|请先登录|需要登录|解锁本章|订阅本章|请先订阅|订阅后(?:继续|方可|可)?(?:阅读|查看)|本章为(?:VIP|付费)|购买本章|章节未购买|本章已锁定|人机验证|安全验证|访问受限|captcha|just a moment/i
  const gate = ".captcha,.paywall,.pay-wall,.vip-cover,.vip-mask,.login-mask,.verify-page,#challenge-form,.reader-paywall,.subscribe-mask,.chapter-pay,.need-subscribe,.paywall-mask"
  const visibility = new WeakMap()
  function visible(el) {
    if (!(el instanceof Element)) return false
    if (visibility.has(el)) return visibility.get(el)
    const s = getComputedStyle(el)
    const shown = !el.matches(protectedArea) && s.visibility === "visible" && s.display !== "none" &&
      Number(s.opacity) > 0 && s.contentVisibility !== "hidden" && s.clip === "auto" && s.clipPath === "none" &&
      !s.filter.includes("blur(") && !s.filter.includes("opacity(0)") && !!el.getClientRects().length &&
      (!el.parentElement || visible(el.parentElement))
    visibility.set(el, shown)
    return shown
  }
  // 逐文本节点核对排版后的可见性，不读取脚本、隐藏替代层、表单值或站点数据。
  function printable(node) {
    const el = node.parentElement
    if (!visible(el)) return false
    const s = getComputedStyle(el)
    if (parseFloat(s.fontSize) < 1 || s.webkitTextSecurity !== "none" ||
        /^rgba\(.*, 0\)$/.test(s.webkitTextFillColor || s.color)) return false
    const range = document.createRange()
    range.selectNodeContents(node)
    const box = range.getBoundingClientRect()
    if (!box.width || !box.height || box.right <= 0 || box.bottom + scrollY <= 0 || box.left >= document.documentElement.scrollWidth) return false
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const style = getComputedStyle(e)
      if (!/(hidden|clip)/.test(style.overflow)) continue
      const clip = e.getBoundingClientRect()
      if (box.bottom > clip.bottom + 1 || box.top < clip.top - 1 || box.left < clip.left - 1 || box.right > clip.right + 1) return false
    }
    return true
  }
  function labelText(el) {
    if (!visible(el)) return ""
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let value = ""
    for (let n = walker.nextNode(); n && value.length < 512; n = walker.nextNode()) {
      if (printable(n)) value += n.data
    }
    return unavailable.test(value) ? "" : value.trim().replace(/\s+/g, " ").slice(0, 256)
  }
  const label = selector => labelText(document.querySelector(selector))
  if (blocked.test(document.title) || (page.chapter && blocked.test(document.body.innerText)) ||
      [...document.querySelectorAll(gate)].some(el => el.getClientRects().length)) {
    return { error: "请在原站处理访问限制。本工具不处理验证或受限内容。" }
  }
  function chapterRoot() {
    const selectors = {
      "ixdzs8.com": ".page-content,.chapter-content,.article-content",
      "www.69shuba.com": ".txtnav,.txt-content",
      "www.piaotia.com": "#content,#chaptercontent",
      "www.qidian.com": ".read-content,.chapter-content,.read-content-wrapper",
      "fanqienovel.com": ".muye-reader-content",
      "www.qimao.com": ".chapter-detail-article",
      "www.zongheng.com": "#content,.contentbox,.read-content,.content",
    }
    // 多个阅读容器可能是连续滚动加载的相邻章节，不能拼接到当前 URL。
    for (const selector of [selectors[page.site], "#chaptercontent,#chapterContent,#content", "article"]) {
      const roots = [...document.querySelectorAll(selector)].filter(el =>
        !el.closest("nav,header,[role=navigation],.ad-slot,.related-books,.reader-nav"))
      if (!roots.length) continue
      const shown = roots.filter(visible)
      if (!shown.length || shown.some((node, i) => i > 0 && !shown[i - 1].contains(node))) return null
      return shown[0]
    }
  }
  const skip = "script,style,noscript,template,iframe,object,embed,svg,canvas,audio,video,img,rp,rt,dialog,nav,header,figure,figcaption,h1,[rel~=prev],[rel~=next],[role=navigation],.chapter-title,.chapter-info,.author,.txtinfo,.bookname,.chapter-tips,.read-page,.bottom,.page-link,.navigation,.prev,.next,.chapter-bar"
  const noise = /^[‹«〈《<>»›》〉←→\s]*(?:上一页|下一页|上一章|下一章|返回目录|章节目录|加入书签|投推荐票|请收藏本站.*|请记住本站.*|手机用户请浏览.*|本章未完.*下一页.*)[‹«〈《<>»›》〉←→\s]*$/
  function extract(root) {
    const lines = []
    let pending = "", total = 0, refused = false
    function flush(empty = false) {
      const line = pending
      pending = ""
      if (line.trim() || empty) lines.push(line.trim() ? line : "")
    }
    function visit(node) {
      if (refused || total > 1048576) return
      if (node.nodeType === Node.TEXT_NODE) {
        if (!printable(node)) return
        const style = getComputedStyle(node.parentElement)
        const raw = node.data
        total += raw.length
        if (/pre|break-spaces/.test(style.whiteSpace)) {
          const parts = raw.split(/\r\n?|\n/)
          pending += parts[0]
          for (const next of parts.slice(1)) { flush(true); pending += next }
        } else if (raw.trim() || !/[\n\r]/.test(raw)) pending += raw.replace(/[\n\t\r]+/g, " ")
        return
      }
      if (!(node instanceof Element) || node.matches(skip) || !visible(node)) return
      if (node.tagName === "BR") { flush(true); return }
      if (node.tagName === "HR") { flush(); lines.push("***"); return }
      if (node.tagName === "A" && noise.test(labelText(node))) return
      if (getComputedStyle(node).userSelect === "none") { refused = true; return }
      const block = node.matches("div,p,section,article,blockquote,li,pre,tr,h2,h3,h4,h5,h6")
      if (block) flush()
      for (const child of node.childNodes) visit(child)
      if (block) flush(node.tagName === "P" && !node.textContent.trim() && !node.children.length)
    }
    visit(root)
    flush()
    if (refused || total > 1048576) return ""
    return lines.join("\n").replace(/^\n+|\n+$/g, "")
  }
  const result = {
    schemaVersion: 1, url: page.url, partial: true, chapters: [],
    title: page.chapter ? label(".muye-reader-nav-title,.book-name,.book-info--title") : label("h1,.book-name,.book-info--title,.book-detail-info .title"),
    author: label(".author-name-text,.author-name,.author-info--name").slice(0, 128),
  }
  if (page.site === "www.69shuba.com") result.title = result.title.replace(/最新章节(?:列表)?$/, "")
  if (mode === "chapter" || mode === "selection") {
    if (!page.chapter) return { error: "请先打开原站章节页。" }
    let text
    if (mode === "chapter") {
      const root = chapterRoot()
      if (!root) return { error: "未找到唯一可见的章节正文。请在原站选中可复制的正文后读取选文。" }
      text = extract(root)
    } else {
      const selection = window.getSelection()
      if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return { error: "请先选中可复制的章节正文。" }
      const range = selection.getRangeAt(0)
      const parent = range.commonAncestorContainer
      const root = parent.nodeType === Node.TEXT_NODE ? parent.parentElement : parent
      if (!visible(root) || root.closest(skip) || !range.getClientRects().length || getComputedStyle(root).userSelect === "none") {
        return { error: "请只选择可见且允许复制的普通正文。" }
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!range.intersectsNode(n) || !n.data.trim()) continue
        if (!printable(n) || n.parentElement.closest(skip) || getComputedStyle(n.parentElement).userSelect === "none") {
          return { error: "选文含隐藏、非正文或不可复制区域，请缩小选区。" }
        }
      }
      text = selection.toString().trim()
    }
    if (!text || !/[^\s*]/u.test(text) || unavailable.test(text) || blocked.test(text)) return { error: "正文为空、过长、受限或字形异常，无法导出。" }
    if (new TextEncoder().encode(text).length > 1048576) return { error: "单章正文不得超过 1 MiB。" }
    result.chapters.push({ title: label(".muye-reader-title,.chapter-title,.j_chapterName") || label("h1"), url: page.url, text })
  } else {
    if (page.chapter) return { error: "请在作品或目录页读取章节列表。" }
    const seen = new Set()
    for (const link of document.querySelectorAll("a[href]")) {
      const item = address(link.href)
      if (!item?.chapter || item.site !== page.site || (item.id && item.id !== page.id) || seen.has(item.url)) continue
      if (page.site === "fanqienovel.com" && !link.closest(".chapter-item,.chapter-list,.chapter")) continue
      if (!visible(link) || link.closest(".latest,.info-last,.book-info--chapter,.update-chapter-title,.related-books")) continue
      const title = labelText(link)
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
