export type ReadingRangeUnit = "page" | "epub-page" | "line"

export interface ReadingRange {
  start: number
  end: number
}

function storageKey(bookId: string, version: string, unit: ReadingRangeUnit): string {
  return `iread.reader-range.v1:${bookId}:${version}:${unit}`
}

export function validReadingRange(range: ReadingRange, total: number): boolean {
  return Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) &&
    range.start >= 1 && range.start <= range.end && range.end <= total
}

export function readReadingRange(bookId: string, version: string, unit: ReadingRangeUnit): ReadingRange | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(bookId, version, unit)) ?? "null") as ReadingRange | null
    return saved && validReadingRange(saved, Number.MAX_SAFE_INTEGER)
      ? { start: saved.start, end: saved.end }
      : null
  } catch {
    return null
  }
}

export function writeReadingRange(bookId: string, version: string, unit: ReadingRangeUnit, range: ReadingRange | null): boolean {
  try {
    const key = storageKey(bookId, version, unit)
    if (range) window.localStorage.setItem(key, JSON.stringify(range))
    else window.localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}
