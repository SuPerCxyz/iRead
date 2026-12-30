import { memo } from "react"
import type { Mark } from "./model"

// 标注跨行时按章内的连续文本范围拆分；重复选段取距记录位置最近的一处。
function passages(text: string, items: Mark[], id: string) {
  const ranges: { start: number; end: number; color: Mark["color"] }[] = []
  for (const item of items) {
    if (!item.quote || item.chapterId !== id) continue
    const target = Math.round(item.offset * text.length)
    const left = text.lastIndexOf(item.quote, target)
    const right = text.indexOf(item.quote, target)
    const start = left < 0 || (right >= 0 && right - target < target - left) ? right : left
    if (start >= 0) ranges.push({ start, end: start + item.quote.length, color: item.color })
  }
  return ranges.sort((a, b) => a.start - b.start)
}

export const ChapterLines = memo(function ChapterLines({ text, items = [], id }: {
  text: string; items?: Mark[]; id: string
}) {
  const ranges = passages(text, items, id)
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
    return <p key={i} data-line={i}>{children}</p>
  })
})
