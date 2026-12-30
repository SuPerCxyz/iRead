import { displayRange, originalQuote, type Projection } from "./projection"

function distance(node: Node, offset: number, stage: HTMLElement) {
  const parent = node instanceof Element ? node : node.parentElement
  const line = parent?.closest<HTMLElement>("p[data-start]")
  if (!line || !stage.contains(line)) return null
  const range = document.createRange()
  range.selectNodeContents(line)
  range.setEnd(node, offset)
  return Number(line.dataset.start) + range.toString().length
}

export function selectedQuote(stage: HTMLElement, view: Projection) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return ""
  const range = selection.getRangeAt(0)
  const start = distance(range.startContainer, range.startOffset, stage)
  const end = distance(range.endContainer, range.endOffset, stage)
  if (start === null || end === null) return ""
  return Array.from(originalQuote(view, start, end).trim()).slice(0, 8192).join("")
}

export function readingAnchor(stage: HTMLElement, view: Projection, root = false) {
  const rect = stage.getBoundingClientRect()
  const x = rect.left + rect.width / 2
  for (const y of [72, 100, 128, 158, 208]) {
    const top = (root ? 0 : rect.top) + y
    const line = document.elementFromPoint(x, top)?.closest<HTMLElement>("p[data-start]")
    if (!line || !stage.contains(line) || !line.textContent) continue
    const point = document.caretPositionFromPoint?.(x, top)
    const range = !point ? document.caretRangeFromPoint?.(x, top) : null
    const index = point ? distance(point.offsetNode, point.offset, stage)
      : range ? distance(range.startContainer, range.startOffset, stage) : null
    const begin = Number(line.dataset.start)
    // 长段使用视口内的字，不把整段开头当成当前行。
    const start = line.textContent.length > 80 && index !== null && index > begin && index < begin + line.textContent.length ? index : begin
    const offset = view.starts?.[start] ?? start
    const raw = view.raw.slice(offset, offset + 160).split("\n")[0].trim()
    return Array.from(raw).slice(0, 80).join("")
  }
  return ""
}

export function alignAnchor(stage: HTMLElement, view: Projection, original: number, root = false) {
  const { start } = displayRange(view, original, original + 1)
  const lines = stage.querySelectorAll<HTMLElement>("p[data-start]")
  let low = 0
  let high = lines.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (Number(lines[mid].dataset.start) <= start) low = mid + 1
    else high = mid
  }
  const line = lines[low - 1]
  if (!line) return
  let offset = start - Number(line.dataset.start)
  let top = line.getBoundingClientRect().top
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const length = n.textContent?.length ?? 0
    if (offset < length) {
      const range = document.createRange()
      range.setStart(n, offset)
      range.setEnd(n, offset + 1)
      top = range.getBoundingClientRect().top
      break
    }
    offset -= length
  }
  const delta = top - (root ? 0 : stage.getBoundingClientRect().top) - 72
  if (Math.abs(delta) <= parseFloat(getComputedStyle(line).lineHeight)) return
  if (root) window.scrollBy({ top: delta, behavior: "instant" })
  else stage.scrollTop += delta
}
