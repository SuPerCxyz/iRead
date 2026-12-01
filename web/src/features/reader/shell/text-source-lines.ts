export function sourceLineOffsets(source: string): Uint32Array {
  if (!source.length) return new Uint32Array()
  let count = 1
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index)
    if (code === 10 || code === 13 && source.charCodeAt(index + 1) !== 10) count++
  }
  const offsets = new Uint32Array(count)
  let line = 1
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index)
    if (code === 10 || code === 13 && source.charCodeAt(index + 1) !== 10) offsets[line++] = index + 1
  }
  return offsets
}

export function sourceLineExcerpt(source: string, offsets: Uint32Array, line: number): { text: string; clipped: boolean } {
  const start = offsets[line - 1]
  if (start === undefined) throw new Error("原文行超出范围。")
  let end = offsets[line] ?? source.length
  while (end > start && /[\r\n]/.test(source[end - 1])) end--
  let stop = Math.min(end, start + 4000)
  if (/[\uDC00-\uDFFF]/.test(source[stop] ?? "")) stop--
  return { text: source.slice(start, stop), clipped: stop < end }
}

export function textOffsetRect(text: Text, offset: number): DOMRect {
  const target = text.ownerDocument.createRange()
  target.setStart(text, offset)
  target.collapse(true)
  return target.getBoundingClientRect()
}

export function sourceLineAtViewport(text: Text, offsets: Uint32Array, top: number): number | null {
  if (!offsets.length) return null
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    const rect = textOffsetRect(text, offsets[middle])
    if (rect.height > 0 && rect.top <= top) low = middle
    else high = middle - 1
  }
  return low + 1
}
