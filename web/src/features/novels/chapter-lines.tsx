import { memo } from "react"
import { isSeparator } from "./cleanup"
import { displayRange, type Projection } from "./projection"
import type { Mark } from "./model"

// 标注跨行时按章内的连续文本范围拆分；重复选段取距记录位置最近的一处。
function passages(view: Projection, items: Mark[], id: string) {
  const ranges: { start: number; end: number; color: Mark["color"] }[] = []
  for (const item of items) {
    if (!item.quote || item.chapterId !== id || item.kind === "bookmark") continue
    // 兼容旧版写入显示文本的标注。
    const original = view.raw.includes(item.quote)
    const text = original ? view.raw : view.text
    const target = Math.round(item.offset * text.length)
    const left = text.lastIndexOf(item.quote, target)
    const right = text.indexOf(item.quote, target)
    const start = left < 0 || (right >= 0 && right - target < target - left) ? right : left
    if (start < 0) continue
    const end = start + item.quote.length
    const range = original ? displayRange(view, start, end) : { start, end }
    if (range.end > range.start) ranges.push({ ...range, color: item.color })
  }
  return ranges.sort((a, b) => a.start - b.start)
}

export const ChapterLines = memo(function ChapterLines({ view, items = [], id }: {
  view: Projection; items?: Mark[]; id: string
}) {
  const { text } = view
  const ranges = passages(view, items, id)
  let offset = 0
  let index = 0
  return text.split("\n").map((line, i) => {
    const begin = offset
    const limit = offset + line.length
    offset = limit + 1
    const children = []
    let pointer = begin
    while (index < ranges.length && ranges[index].start < limit) {
      const range = ranges[index]
      const start = Math.max(pointer, range.start)
      const end = Math.min(limit, range.end)
      if (end > start) {
        children.push(text.slice(pointer, start), <mark key={start} data-color={range.color}>{text.slice(start, end)}</mark>)
        pointer = end
      }
      if (range.end > limit) break
      index++
    }
    children.push(text.slice(pointer, limit))
    return <p key={i} data-line={i} data-start={begin} data-break={isSeparator(line) || undefined}
      data-indented={/^\s/u.test(line) || undefined}>{children}</p>
  })
})
