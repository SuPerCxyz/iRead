export interface Edit { from: number; to: number; value: string; align?: boolean }

const hidden = /[\u00ad\u200b\u2060\ufeff]/gu
const scene = /^(?:[*＊·•※◆◇✦★☆—─-]\s*){3,}$/u
export function isSeparator(text: string) {
  return scene.test(text.trim())
}

// 仅删除独立的站点提示。对白、作者附言、含网址的普通句子均不匹配。
function boilerplate(text: string) {
  if (text.length > 240) return false
  const line = text.replace(/\s+/gu, "")
  return /^(?:https?:\/\/|www\.)[a-z0-9.-]+\.[a-z]{2,}(?:[/?#][\w./?=&%:#-]*)?$/i.test(line)
    || /^(?:请(?:大家)?记住(?:本书|本站)?(?:首发)?(?:网址|域名|地址)|(?:本书|本站)(?:首发|最新)?(?:网址|域名)|手机(?:版)?阅读(?:网址|地址))[：:]?[a-z0-9./:_?-]+[。！!]?$/i.test(line)
    || /^(?:[＜<«‹【[]?(?:上一[章页]|返回目录|章节目录|目录|加入书签|下一[章页])[＞>»›】\]]?[|｜·-]*){2,6}$/u.test(line)
    || /^(?:[（(【]?(?:本章完|本章结束|点击下一页继续阅读|本章未完[，,]请(?:点击|翻到)下一页继续阅读)[。！!]?[）)】]?|[【[]?(?:上一[章页]|下一[章页]|返回目录)[】\]]?)$/u.test(line)
    || /^(?:本章节?由|本书由|本书首发于|首发于)(?:起点中文网|纵横中文网|爱下电子书|69书吧|飘天文学|番茄小说|七猫中文网)(?:提供|整理|发布)?[。！!]?$/u.test(line)
    || /^(?:[【[]广告[】\]]|请关闭广告拦截插件|去广告请下载本站APP)$/iu.test(line)
}

function titleKey(s: string) {
  return s.replace(/[\s《》【】]/gu, "")
}

function continuation(last: string, line: string) {
  // 长中文行在词中硬断开。避免合并短诗、引语、列表、带缩进的新段和有标点的句末。
  return last.length >= 24 && /\p{Script=Han}$/u.test(last) && /^[\p{Script=Han}]/u.test(line)
    && !/^[第其][一二三四五六七八九十百千\d]/u.test(line)
}

export function* cleanEdits(text: string, titles: string[]): Generator<Edit> {
  const headings = titles.map(titleKey).filter(Boolean)
  let lastEnd = 0
  let last = ""
  let blank = false
  for (const row of text.matchAll(/[^\n]+|\n\n+/gu)) {
    if (row[0].startsWith("\n")) { blank = true; continue }
    const value = row[0].replace(hidden, "").trim()
    if (!value) { blank = true; continue }
    if ((!last && value.length <= 512 && headings.includes(titleKey(value))) || boilerplate(value)) continue
    const start = row.index + row[0].search(/[^\s\u00ad\u200b\u2060\ufeff]/u)
    let end = row.index + row[0].length
    while (end > start && /[\s\u00ad\u200b\u2060\ufeff]/u.test(text[end - 1])) end--
    const join = start === row.index && continuation(last, value)
    const separator = !last ? "" : blank ? "\n\n" : join ? "" : "\n"
    if (text.slice(lastEnd, start) !== separator) yield { from: lastEnd, to: start, value: separator }
    const body = text.slice(start, end)
    for (const gap of body.matchAll(/[\s\u00ad\u200b\u2060\ufeff]+/gu)) {
      const original = gap[0]
      const visible = original.replace(hidden, "")
      const stop = gap.index + original.length
      const betweenHan = /\p{Script=Han}$/u.test(body.slice(Math.max(0, gap.index - 2), gap.index)) &&
        /^\p{Script=Han}/u.test(body.slice(stop, stop + 2))
      const abnormal = visible.length > 1 || /[\u3000\u00a0\t]/u.test(visible)
      const space = !visible || (abnormal && betweenHan && value.length >= 24) ? "" : " "
      if (original !== space) yield { from: start + gap.index, to: start + stop, value: space }
    }
    lastEnd = end
    last = value
    blank = false
  }
  // 仅有疑似站点提示时保留整篇，避免丢失正文。
  if (last && lastEnd < text.length) yield { from: lastEnd, to: text.length, value: "" }
}
