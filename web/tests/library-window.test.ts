import { expect, it } from "vitest"
import { rowOffsets, visibleRows } from "../src/features/library/components/library-window"

it("uses the tallest cover per row, then replaces estimates with measurements", () => {
  const books = Array.from({ length: 5 }, () => ({ cover: null }))
  const geometry = { columns: 2, width: 80, gap: 4, list: false }
  const measured = new Map([[0, 110], [2, 310]])
  const offsets = rowOffsets(books, geometry, measured)
  expect(offsets).toEqual([0, 114, 428, 628])
  expect(visibleRows(offsets, 2, 120, 200, 0)).toEqual({ first: 2, end: 4, above: 114, below: 200 })
  expect(visibleRows(offsets, 2, 428, 100, 1)).toEqual({ first: 2, end: 6, above: 114, below: 0 })
  expect(rowOffsets(books, { ...geometry, columns: 1, list: true }, new Map())).toEqual([0, 144, 288, 432, 576, 720])
})
