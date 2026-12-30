type RowGeometry = { columns: number; gap: number; width: number; list: boolean; ratio: number }

// 只为尚未进入视口的行估算高度。封面槽比例固定，标题与进度行等高度由 ResizeObserver 修正。
export function rowOffsets(
  count: number,
  { columns, gap, width, list, ratio }: RowGeometry,
  heights: ReadonlyMap<number, number>,
) {
  const offsets = [0]
  const image = width / ratio
  const estimate = list ? Math.max(44, image) + 20 : image + 76
  for (let start = 0; start < count; start += columns) {
    const height = heights.get(start) ?? estimate
    offsets.push(offsets[offsets.length - 1] + height + gap)
  }
  return offsets
}

function rowAt(offsets: number[], top: number) {
  let low = 0
  let high = offsets.length - 1
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2)
    if (offsets[mid] <= top) low = mid
    else high = mid
  }
  return low
}

export function visibleRows(offsets: number[], columns: number, top: number, viewport: number, buffer: number) {
  const start = Math.max(0, rowAt(offsets, top) - buffer)
  const total = offsets.length - 1
  const end = Math.min(total, rowAt(offsets, top + viewport) + buffer + 1)
  return {
    first: start * columns,
    end: end * columns,
    above: offsets[start],
    below: offsets[total] - offsets[end],
  }
}
