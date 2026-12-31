import { describe, expect, it } from "vitest"

import {
  formatReadingDuration,
  formatReadingRelativeTime,
  parseReadingGoal,
  parseReadingStats,
  readingBarLevel,
  readingCalendarWeekCount,
  readingCalendarDays,
  readingDateInTimeZone,
  readingDaySeries,
  readingHeatLevel,
  readingWeekDates,
  recentReadingDates,
  remainingReadingCopy,
  shiftReadingDate,
  validateGoalTarget,
} from "../src/features/reading/types"

const STATS_PAYLOAD = {
  readingDays: 3,
  totalSeconds: 12_000,
  currentStreak: 3,
  longestStreak: 5,
  finishedBooks: 2,
  inProgressBooks: 4,
  byDay: [
    { date: "2026-11-10", seconds: 3600 },
    { date: "2026-11-12", seconds: 8_400 },
  ],
  byBook: [{ bookId: "book-1", title: "测试图书", seconds: 7_200 }],
  yearGoal: { target: 24, finished: 6, percent: 25 },
  range: "week",
  tz: "Asia/Shanghai",
}

describe("reading stats DTO", () => {
  it("parses a full stats payload", () => {
    const stats = parseReadingStats(STATS_PAYLOAD)
    expect(stats.totalSeconds).toBe(12_000)
    expect(stats.byDay).toHaveLength(2)
    expect(stats.byBook[0]?.bookId).toBe("book-1")
    expect(stats.yearGoal).toEqual({ target: 24, finished: 6, percent: 25 })
    expect(stats.range).toBe("week")
    expect(stats.tz).toBe("Asia/Shanghai")
  })

  it("keeps yearGoal null when the server has no goal", () => {
    const stats = parseReadingStats({ ...STATS_PAYLOAD, yearGoal: null })
    expect(stats.yearGoal).toBeNull()
  })

  it("rejects malformed ranges, counts and days", () => {
    expect(() =>
      parseReadingStats({ ...STATS_PAYLOAD, range: "day" }),
    ).toThrow(/统计区间/)
    expect(() =>
      parseReadingStats({ ...STATS_PAYLOAD, totalSeconds: -1 }),
    ).toThrow(/阅读总时长/)
    expect(() =>
      parseReadingStats({
        ...STATS_PAYLOAD,
        byDay: [{ date: "11/10/2026", seconds: 1 }],
      }),
    ).toThrow(/统计日期/)
    expect(() =>
      parseReadingStats({ ...STATS_PAYLOAD, byBook: "nope" }),
    ).toThrow(/分书阅读统计/)
  })

  it("parses goal response and rejects out-of-contract values", () => {
    expect(
      parseReadingGoal({
        year: 2026,
        targetBooks: 12,
        updatedAt: "2026-11-10T00:00:00Z",
      }),
    ).toEqual({
      year: 2026,
      targetBooks: 12,
      updatedAt: "2026-11-10T00:00:00Z",
    })
    expect(parseReadingGoal(null)).toBeNull()
    expect(() => parseReadingGoal({ year: 2026, targetBooks: 100_001 })).toThrow(
      /年度目标册数/,
    )
    expect(() => parseReadingGoal({ year: 1900, targetBooks: 1 })).toThrow(
      /年度目标年份/,
    )
  })
})

describe("goal validation", () => {
  it("accepts 1 to 100000 integers only", () => {
    expect(validateGoalTarget("12")).toEqual({
      ok: true,
      value: 12,
      message: null,
    })
    expect(validateGoalTarget(" 100000 ").value).toBe(100_000)
    expect(validateGoalTarget("0").ok).toBe(false)
    expect(validateGoalTarget("100001").ok).toBe(false)
    expect(validateGoalTarget("1.5").ok).toBe(false)
    expect(validateGoalTarget("-3").ok).toBe(false)
    expect(validateGoalTarget("").ok).toBe(false)
    expect(validateGoalTarget("1e3").ok).toBe(false)
  })
})

describe("reading duration formatting", () => {
  it("formats hours and minutes", () => {
    expect(formatReadingDuration(12_000)).toBe("3 小时 20 分")
    expect(formatReadingDuration(2_700)).toBe("45 分钟")
    expect(formatReadingDuration(7_200)).toBe("2 小时")
    expect(formatReadingDuration(59)).toBe("不足 1 分钟")
    expect(formatReadingDuration(0)).toBe("0 分钟")
  })
})

describe("seven day series", () => {
  it("fills missing days with zero and marks activity", () => {
    const dates = recentReadingDates("2026-11-16")
    expect(dates).toEqual([
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
      "2026-11-13",
      "2026-11-14",
      "2026-11-15",
      "2026-11-16",
    ])
    const series = readingDaySeries(
      [
        { date: "2026-11-10", seconds: 600 },
        { date: "2026-11-16", seconds: 900 },
      ],
      dates,
    )
    expect(series).toHaveLength(7)
    expect(series[0]).toEqual({
      date: "2026-11-10",
      seconds: 600,
      active: true,
    })
    expect(series[1]).toEqual({
      date: "2026-11-11",
      seconds: 0,
      active: false,
    })
    expect(series[6]?.seconds).toBe(900)
  })

  it("builds Monday-first natural week dates", () => {
    // 2026-11-16 是周一。
    expect(readingWeekDates("2026-11-16")[0]).toBe("2026-11-16")
    // 2026-11-22 是周日，仍属于 11-16 开始的那一周。
    expect(readingWeekDates("2026-11-22")[0]).toBe("2026-11-16")
    expect(readingWeekDates("2026-11-19")[0]).toBe("2026-11-16")
  })

  it("maps bar heights with a visible baseline", () => {
    expect(readingBarLevel(0, 100)).toBe(0)
    expect(readingBarLevel(1, 100)).toBe(1)
    expect(readingBarLevel(100, 100)).toBe(4)
    expect(readingBarLevel(10, 0)).toBe(1)
  })

  it("merges duplicate dates and keeps order stable", () => {
    const dates = recentReadingDates("2026-11-16")
    const series = readingDaySeries(
      [
        { date: "2026-11-16", seconds: 60 },
        { date: "2026-11-16", seconds: 120 },
      ],
      dates,
    )
    expect(series[6]?.seconds).toBe(180)
    expect(series.map((day) => day.date)).toEqual(dates)
  })

  it("derives the local date in the stats timezone", () => {
    expect(
      readingDateInTimeZone(
        new Date("2026-11-15T16:30:00Z"),
        "Asia/Shanghai",
      ),
    ).toBe("2026-11-16")
  })
})

describe("continue reading copy", () => {
  it("computes remaining pages from real page count", () => {
    expect(remainingReadingCopy(42, 200)).toEqual({
      pages: 116,
      label: "剩 116 页",
    })
    expect(remainingReadingCopy(100, 200).label).toBe("已读完")
  })

  it("falls back to percent without page count", () => {
    expect(remainingReadingCopy(42.4, null)).toEqual({
      pages: null,
      label: "剩 58%",
    })
  })

  it("formats relative time without inventing values", () => {
    const now = Date.parse("2026-11-16T12:00:00Z")
    expect(
      formatReadingRelativeTime("2026-11-16T11:30:00Z", now),
    ).toBe("30 分钟前")
    expect(formatReadingRelativeTime("2026-11-15T12:00:00Z", now)).toBe(
      "1 天前",
    )
    expect(formatReadingRelativeTime("not-a-date", now)).toBeNull()
  })
})

it("includes today and leap day in a rolling 365-day calendar, independently of the calendar year", () => {
  const dates = recentReadingDates("2025-01-01", 365)
  expect(dates).toHaveLength(365)
  expect(dates[0]).toBe("2024-01-03")
  expect(dates).toContain("2024-02-29")
  expect(dates[364]).toBe("2025-01-01")
  const recent = ["2024-02-29", "2025-01-01"]
  const recentDays = [
    { date: "2024-02-29", seconds: 120 },
    { date: "2025-01-01", seconds: 60 },
  ]
  const parsed = parseReadingStats({
    ...STATS_PAYLOAD,
    range: "year",
    recentReadingDates: recent,
    recentReadingDays: recentDays,
  })
  expect(parsed.recentReadingDates).toEqual(recent)
  expect(parsed.recentReadingDays).toEqual(recentDays)
  expect(parseReadingStats(STATS_PAYLOAD).recentReadingDates).toBeUndefined()
  expect(parseReadingStats(STATS_PAYLOAD).recentReadingDays).toBeUndefined()
  expect(() => parseReadingStats({ ...STATS_PAYLOAD, recentReadingDates: [null] })).toThrow()
  expect(() => parseReadingStats({ ...STATS_PAYLOAD, recentReadingDays: "nope" })).toThrow()
  expect(() =>
    parseReadingStats({
      ...STATS_PAYLOAD,
      recentReadingDays: [{ date: "2025-01-01", seconds: 0 }],
    }),
  ).toThrow()
})

it("lays out the latest thirty days across a year boundary in up to six weeks", () => {
  const dates = recentReadingDates("2026-01-05", 30)
  expect(dates).toHaveLength(30)
  expect(dates[0]).toBe("2025-12-07")
  expect(dates.at(-1)).toBe("2026-01-05")
  expect(readingWeekDates(dates[0]).indexOf(dates[0])).toBe(6)
  expect(readingCalendarWeekCount(dates)).toBe(6)
})

it("lays out every rolling 365-day window as 53 natural weeks", () => {
  for (let index = 0; index < 7; index += 1) {
    const dates = recentReadingDates(shiftReadingDate("2026-11-16", index), 365)
    expect(dates).toHaveLength(365)
    expect(readingCalendarWeekCount(dates)).toBe(53)
  }
})

describe("reading heat levels", () => {
  it("maps positive durations to four relative levels and keeps zero gray", () => {
    expect(readingHeatLevel(0, 100)).toBe(0)
    expect(readingHeatLevel(-1, 100)).toBe(0)
    expect(readingHeatLevel(25, 100)).toBe(1)
    expect(readingHeatLevel(26, 100)).toBe(2)
    expect(readingHeatLevel(50, 100)).toBe(2)
    expect(readingHeatLevel(51, 100)).toBe(3)
    expect(readingHeatLevel(75, 100)).toBe(3)
    expect(readingHeatLevel(76, 100)).toBe(4)
    expect(readingHeatLevel(100, 100)).toBe(4)
    expect(readingHeatLevel(10, 0)).toBe(1)
  })

  it("uses recentReadingDays relative to the visible window", () => {
    const dates = recentReadingDates("2026-11-16", 30)
    const stats = parseReadingStats({
      ...STATS_PAYLOAD,
      range: "year",
      recentReadingDays: [
        { date: "2025-01-01", seconds: 3600 },
        { date: dates[0], seconds: 100 },
        { date: dates[dates.length - 1], seconds: 1000 },
      ],
    })
    const days = readingCalendarDays(dates, stats, "2026-11-16")
    expect(days[0]).toMatchObject({
      date: dates[0],
      seconds: 100,
      state: "true",
      hasSeconds: true,
      level: 1,
    })
    expect(days[1]).toMatchObject({
      state: "false",
      seconds: 0,
      level: 0,
    })
    expect(days.at(-1)).toMatchObject({
      date: dates[dates.length - 1],
      seconds: 1000,
      state: "true",
      level: 4,
    })
  })

  it("falls back to recentReadingDates and byDay for older servers", () => {
    const dates = recentReadingDates("2026-01-03", 30)
    const stats = parseReadingStats({
      ...STATS_PAYLOAD,
      range: "year",
      recentReadingDates: ["2025-12-31", "2026-01-03"],
      byDay: [
        { date: "2026-01-03", seconds: 600 },
        { date: "2026-01-02", seconds: 300 },
      ],
    })
    const days = readingCalendarDays(dates, stats, "2026-01-03")
    expect(days.find((day) => day.date === "2025-12-31")).toMatchObject({
      state: "true",
      hasSeconds: false,
      level: 1,
    })
    expect(days.find((day) => day.date === "2026-01-03")).toMatchObject({
      state: "true",
      hasSeconds: true,
      seconds: 600,
      level: 4,
    })
    expect(days.find((day) => day.date === "2025-12-30")).toMatchObject({
      state: "false",
      level: 0,
    })
  })

  it("keeps old-year dates unknown when only natural-year byDay is available", () => {
    const dates = recentReadingDates("2026-01-03", 30)
    const stats = parseReadingStats({ ...STATS_PAYLOAD, range: "year" })
    const days = readingCalendarDays(dates, stats, "2026-01-03")
    expect(days.find((day) => day.date === "2025-12-31")).toMatchObject({
      state: "unknown",
      level: 0,
    })
    expect(days.find((day) => day.date === "2026-01-01")).toMatchObject({
      state: "false",
      level: 0,
    })
  })
})
