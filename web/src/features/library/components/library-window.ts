import type { BookSummary } from "../types"

type RowGeometry = { columns: number; gap: number; width: number; list: boolean }

// 只为尚未进入视口的行估算高度。真实封面解码后由 ResizeObserver 修正。
export function rowOffsets(
  books: Pick<BookSummary, "cover">[],
  { columns, gap, width, list }: RowGeometry,
  heights: ReadonlyMap<number, number>,
) {
  const offsets = [0]
  for (let start = 0; start < books.length; start += columns) {
    let height = heights.get(start)
    if (height === undefined) {
      height = 0
      for (let i = start; i < Math.min(books.length, start + columns); i++) {
        const cover = books[i].cover
        const ratio = cover?.height && cover.width ? cover.height / cover.width : 1.5
        const image = width * ratio
        height = Math.max(height, list ? Math.max(44, image) + 20 : image + 76)
      }
    }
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
