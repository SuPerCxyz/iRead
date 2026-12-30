import { describe, expect, it } from "vitest"
import { calendarMonth, rangeLabel, shiftMonth } from "../src/features/library/components/reading-log-calendar"
import { parseBookReadingLog } from "../src/features/library/types"

describe("reading log calendar", () => {
  it("uses Monday first, leap years and cross-year months independent of the browser zone", () => {
    expect(calendarMonth("2024-02").dates.at(-1)).toBe("2024-02-29")
    expect(calendarMonth("2025-02").dates).toHaveLength(28)
    expect(calendarMonth("2026-11").blanks).toBe(6)
    expect(shiftMonth("2026-12", 1)).toBe("2027-01")
    expect(shiftMonth("2026-01", -1)).toBe("2025-12")
  })

  it("supports open bounds and a single day", () => {
    const date = "2026-01-01"
    expect(rangeLabel({ from: date, to: "" })).toBe(date + " 起")
    expect(rangeLabel({ from: "", to: date })).toBe("截至 " + date)
    expect(rangeLabel({ from: date, to: date })).toBe(date)
    expect(rangeLabel({ from: "", to: "" })).toBe("全部日期")
  })

  it("preserves reverse bounds and unknown historical pages", () => {
    const row = { sessionId: "01", startedAt: "2026-01-01T12:30:00Z", endedAt: "2026-01-01T12:34:00Z", durationSeconds: 240, pagesDelta: 9 }
    const log = parseBookReadingLog({ items: [row, { ...row, startPage: 16, endPage: 7 }, { ...row, endPage: 12 }], nextCursor: null })
    expect(log.items[0]).toMatchObject({ startPage: null, endPage: null })
    expect(log.items[1]).toMatchObject({ startPage: 16, endPage: 7 })
    expect(log.items[2]).toMatchObject({ startPage: null, endPage: 12 })
  })
})
