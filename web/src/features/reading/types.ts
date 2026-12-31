import { ApiError, isRecord } from "@/lib/api"

export const READING_RANGES = ["week", "month", "year"] as const
export type ReadingRange = (typeof READING_RANGES)[number]

export const DEFAULT_READING_TIME_ZONE = "Asia/Shanghai"

export interface ReadingDay {
  date: string
  seconds: number
}

export interface ReadingBookStat {
  bookId: string
  title: string
  seconds: number
}

export interface ReadingYearGoal {
  target: number
  finished: number
  percent: number
}

export interface ReadingStats {
  readingDays: number
  totalSeconds: number
  currentStreak: number
  longestStreak: number
  finishedBooks: number
  inProgressBooks: number
  byDay: ReadingDay[]
  recentReadingDates?: string[]
  recentReadingDays?: ReadingDay[]
  byBook: ReadingBookStat[]
  yearGoal: ReadingYearGoal | null
  range: ReadingRange
  tz: string
}

export interface ReadingGoal {
  year: number
  targetBooks: number
  updatedAt: string | null
}

export const GOAL_MIN_TARGET = 1
export const GOAL_MAX_TARGET = 100_000

function protocolError(message: string): never {
  throw new ApiError(0, "protocol_error", message, "", {})
}

function readNumber(
  record: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = record[key]
  if (typeof value !== "number" || !Number.isFinite(value)) {
    protocolError(`服务器返回的${label}无效。`)
  }
  return value
}

function readCount(
  record: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = readNumber(record, key, label)
  if (!Number.isInteger(value) || value < 0) {
    protocolError(`服务器返回的${label}无效。`)
  }
  return value
}

const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/

function readDate(value: unknown, label: string): string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) {
    protocolError(`服务器返回的${label}无效。`)
  }
  return value
}

function parseYearGoal(value: unknown): ReadingYearGoal | null {
  if (value === null || value === undefined) {
    return null
  }
  if (!isRecord(value)) {
    protocolError("服务器返回的年度目标进度无效。")
  }
  const percent = readNumber(value, "percent", "年度目标百分比")
  if (percent < 0) {
    protocolError("服务器返回的年度目标百分比无效。")
  }
  return {
    target: readCount(value, "target", "年度目标册数"),
    finished: readCount(value, "finished", "年度已读完册数"),
    percent,
  }
}

export function parseReadingStats(value: unknown): ReadingStats {
  if (!isRecord(value)) {
    protocolError("服务器返回的阅读统计无效。")
  }
  const range = value.range
  if (
    typeof range !== "string" ||
    !(READING_RANGES as readonly string[]).includes(range)
  ) {
    protocolError("服务器返回的统计区间无效。")
  }
  const tz = value.tz
  if (typeof tz !== "string" || tz.length === 0) {
    protocolError("服务器返回的统计时区无效。")
  }
  const byDay = value.byDay
  if (!Array.isArray(byDay)) {
    protocolError("服务器返回的分日阅读统计无效。")
  }
  const recent = value.recentReadingDates
  if (recent !== undefined && !Array.isArray(recent)) {
    protocolError("服务器返回的最近阅读日期无效。")
  }
  const recentDays = value.recentReadingDays
  if (recentDays !== undefined && !Array.isArray(recentDays)) {
    protocolError("服务器返回的最近阅读时长无效。")
  }
  const byBook = value.byBook
  if (!Array.isArray(byBook)) {
    protocolError("服务器返回的分书阅读统计无效。")
  }
  return {
    readingDays: readCount(value, "readingDays", "阅读天数"),
    totalSeconds: readCount(value, "totalSeconds", "阅读总时长"),
    currentStreak: readCount(value, "currentStreak", "当前连续阅读天数"),
    longestStreak: readCount(value, "longestStreak", "最长连续阅读天数"),
    finishedBooks: readCount(value, "finishedBooks", "已读完册数"),
    inProgressBooks: readCount(value, "inProgressBooks", "在读册数"),
    ...(recent && { recentReadingDates: recent.map((date) => readDate(date, "最近阅读日期")) }),
    ...(recentDays && {
      recentReadingDays: recentDays.map((day) => {
        if (!isRecord(day)) {
          protocolError("服务器返回的最近阅读时长无效。")
        }
        const seconds = readCount(day, "seconds", "最近阅读时长")
        if (seconds <= 0) {
          protocolError("服务器返回的最近阅读时长无效。")
        }
        return {
          date: readDate(day.date, "最近阅读日期"),
          seconds,
        }
      }),
    }),
    byDay: byDay.map((day) => {
      if (!isRecord(day)) {
        protocolError("服务器返回的分日阅读统计无效。")
      }
      return {
        date: readDate(day.date, "统计日期"),
        seconds: readCount(day, "seconds", "单日阅读时长"),
      }
    }),
    byBook: byBook.map((book) => {
      if (!isRecord(book)) {
        protocolError("服务器返回的分书阅读统计无效。")
      }
      const bookId = book.bookId
      const title = book.title
      if (typeof bookId !== "string" || bookId.length === 0) {
        protocolError("服务器返回的统计书籍编号无效。")
      }
      if (typeof title !== "string") {
        protocolError("服务器返回的统计书名无效。")
      }
      return {
        bookId,
        title,
        seconds: readCount(book, "seconds", "单本阅读时长"),
      }
    }),
    yearGoal: parseYearGoal(value.yearGoal),
    range: range as ReadingRange,
    tz,
  }
}

/** GET /reading/goals 未设置时 data 为 null；这里严格解析已设置的目标。 */
export function parseReadingGoal(value: unknown): ReadingGoal | null {
  if (value === null || value === undefined) {
    return null
  }
  if (!isRecord(value)) {
    protocolError("服务器返回的年度目标无效。")
  }
  const year = readCount(value, "year", "年度目标年份")
  if (year < 1970 || year > 9999) {
    protocolError("服务器返回的年度目标年份无效。")
  }
  const targetBooks = readCount(value, "targetBooks", "年度目标册数")
  if (targetBooks > GOAL_MAX_TARGET) {
    protocolError("服务器返回的年度目标册数无效。")
  }
  const updatedAt = value.updatedAt
  if (
    updatedAt !== null &&
    updatedAt !== undefined &&
    typeof updatedAt !== "string"
  ) {
    protocolError("服务器返回的年度目标更新时间无效。")
  }
  return {
    year,
    targetBooks,
    updatedAt: typeof updatedAt === "string" ? updatedAt : null,
  }
}

export interface GoalTargetValidation {
  ok: boolean
  value: number | null
  message: string | null
}

/** 年度目标输入校验：只接受 1–100000 的整数册数。 */
export function validateGoalTarget(raw: string): GoalTargetValidation {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, value: null, message: "请输入年度目标册数。" }
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return { ok: false, value: null, message: "年度目标必须是整数。" }
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value)) {
    return { ok: false, value: null, message: "年度目标必须是整数。" }
  }
  if (value < GOAL_MIN_TARGET || value > GOAL_MAX_TARGET) {
    return {
      ok: false,
      value: null,
      message: `年度目标需在 ${GOAL_MIN_TARGET} 到 ${GOAL_MAX_TARGET} 之间。`,
    }
  }
  return { ok: true, value, message: null }
}

export interface ReadingDurationParts {
  hours: number
  minutes: number
}

export function readingDurationParts(seconds: number): ReadingDurationParts {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  const totalMinutes = Math.floor(safe / 60)
  return {
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
  }
}

/** 统计时长文案：`3 小时 20 分`、`45 分钟`、`不足 1 分钟`。 */
export function formatReadingDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  if (safe === 0) {
    return "0 分钟"
  }
  if (safe < 60) {
    return "不足 1 分钟"
  }
  const { hours, minutes } = readingDurationParts(safe)
  if (hours === 0) {
    return `${minutes} 分钟`
  }
  if (minutes === 0) {
    return `${hours} 小时`
  }
  return `${hours} 小时 ${minutes} 分`
}

function toUtcDay(date: string): number {
  const [year, month, day] = date.split("-").map(Number)
  return Date.UTC(year, month - 1, day)
}

function fromUtcDay(day: number): string {
  return new Date(day).toISOString().slice(0, 10)
}

export function shiftReadingDate(date: string, days: number): string {
  return fromUtcDay(toUtcDay(date) + days * 86_400_000)
}

/** 本地自然周（周一为第一天）的 7 个日期，按周一到周日排序。 */
export function readingWeekDates(today: string): string[] {
  const weekday = new Date(toUtcDay(today)).getUTCDay()
  const offset = weekday === 0 ? 6 : weekday - 1
  const monday = shiftReadingDate(today, -offset)
  return Array.from({ length: 7 }, (_, index) =>
    shiftReadingDate(monday, index),
  )
}

/** 把日期按周一首列排成自然周时占用的列数。 */
export function readingCalendarWeekCount(dates: string[]): number {
  if (dates.length === 0) {
    return 0
  }
  const offset = readingWeekDates(dates[0]).indexOf(dates[0])
  return Math.ceil((offset + dates.length) / 7)
}

/** 最近若干天（含今天），按时间升序。 */
export function recentReadingDates(today: string, count = 7): string[] {
  return Array.from({ length: count }, (_, index) =>
    shiftReadingDate(today, index + 1 - count),
  )
}

export interface ReadingDayPoint {
  date: string
  seconds: number
  active: boolean
}

export function readingDaySeries(
  byDay: ReadingDay[],
  dates: string[],
): ReadingDayPoint[] {
  const totals = new Map<string, number>()
  for (const day of byDay) {
    totals.set(day.date, (totals.get(day.date) ?? 0) + day.seconds)
  }
  return dates.map((date) => {
    const seconds = totals.get(date) ?? 0
    return { date, seconds, active: seconds > 0 }
  })
}

/** 迷你柱高度级别 0–4；0 级仍保留可见基线。 */
export function readingBarLevel(
  seconds: number,
  maxSeconds: number,
): number {
  return readingHeatLevel(seconds, maxSeconds)
}

/** 热力色阶 0–4；正时长按可见窗口最大单日时长相对分档。 */
export function readingHeatLevel(
  seconds: number,
  maxSeconds: number,
): number {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0
  }
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0) {
    return 1
  }
  const ratio = seconds / maxSeconds
  return Math.max(1, Math.min(4, Math.ceil(ratio * 4)))
}

export type ReadingCalendarState = "true" | "false" | "unknown"

export interface ReadingCalendarDay {
  date: string
  seconds: number
  hasSeconds: boolean
  state: ReadingCalendarState
  level: number
}

export function readingCalendarDays(
  dates: string[],
  stats: ReadingStats | undefined,
  today: string,
): ReadingCalendarDay[] {
  const recentDays = stats?.recentReadingDays
  const recentDates = stats?.recentReadingDates
  const byDay = stats?.byDay ?? []
  const secondsByDate = new Map<string, number>()
  const secondsSource = recentDays !== undefined ? recentDays : byDay
  for (const day of secondsSource) {
    if (!Number.isFinite(day.seconds) || day.seconds <= 0) {
      continue
    }
    secondsByDate.set(day.date, (secondsByDate.get(day.date) ?? 0) + day.seconds)
  }

  let windowActive: Set<string> | undefined
  if (recentDays !== undefined) {
    windowActive = new Set(
      recentDays.filter((day) => day.seconds > 0).map((day) => day.date),
    )
  } else if (recentDates !== undefined) {
    windowActive = new Set(recentDates)
  }
  const byDayActive = new Set(
    byDay.filter((day) => day.seconds > 0).map((day) => day.date),
  )
  const maxSeconds = dates.reduce(
    (max, date) => Math.max(max, secondsByDate.get(date) ?? 0),
    0,
  )

  return dates.map((date) => {
    let state: ReadingCalendarState
    if (windowActive !== undefined) {
      state = windowActive.has(date) ? "true" : "false"
    } else if (stats === undefined || date.slice(0, 4) !== today.slice(0, 4)) {
      state = "unknown"
    } else {
      state = byDayActive.has(date) ? "true" : "false"
    }

    const seconds = secondsByDate.get(date) ?? 0
    const hasSeconds =
      recentDays !== undefined ||
      (state !== "unknown" && (state === "false" || secondsByDate.has(date)))
    const level =
      state !== "true"
        ? 0
        : hasSeconds && seconds > 0
          ? readingHeatLevel(seconds, maxSeconds)
          : 1
    return { date, seconds, hasSeconds, state, level }
  })
}

const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>()

function dateTimeFormat(timeZone: string): Intl.DateTimeFormat {
  const cached = dateTimeFormatCache.get(timeZone)
  if (cached !== undefined) {
    return cached
  }
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  dateTimeFormatCache.set(timeZone, format)
  return format
}

/** 把时间戳格式化为指定时区的 `YYYY-MM-DD`，与统计接口的 byDay 口径一致。 */
export function readingDateInTimeZone(
  now: Date,
  timeZone: string = DEFAULT_READING_TIME_ZONE,
): string {
  const parts = dateTimeFormat(timeZone).formatToParts(now)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`
}

export function readingYearInTimeZone(
  now: Date,
  timeZone: string = DEFAULT_READING_TIME_ZONE,
): number {
  return Number(readingDateInTimeZone(now, timeZone).slice(0, 4))
}

const MINUTE_SECONDS = 60
const HOUR_SECONDS = 3_600
const DAY_SECONDS = 86_400
const MONTH_SECONDS = 2_592_000
const YEAR_SECONDS = 31_536_000

/** 相对时间（中文）；无法解析的时间返回 null，不显示猜测值。 */
export function formatReadingRelativeTime(
  iso: string,
  nowMs: number,
): string | null {
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) {
    return null
  }
  const deltaSeconds = Math.round((nowMs - parsed) / 1000)
  if (deltaSeconds < 0) {
    return "刚刚"
  }
  if (deltaSeconds < MINUTE_SECONDS) {
    return "刚刚"
  }
  if (deltaSeconds < HOUR_SECONDS) {
    return `${Math.floor(deltaSeconds / MINUTE_SECONDS)} 分钟前`
  }
  if (deltaSeconds < DAY_SECONDS) {
    return `${Math.floor(deltaSeconds / HOUR_SECONDS)} 小时前`
  }
  if (deltaSeconds < DAY_SECONDS * 30) {
    return `${Math.floor(deltaSeconds / DAY_SECONDS)} 天前`
  }
  if (deltaSeconds < YEAR_SECONDS) {
    return `${Math.floor(deltaSeconds / MONTH_SECONDS)} 个月前`
  }
  return `${Math.floor(deltaSeconds / YEAR_SECONDS)} 年前`
}

export interface RemainingReadingCopy {
  pages: number | null
  label: string
}

/**
 * 剩余量只使用真实数据：有页数时给剩余页数，否则回退为剩余百分比。
 * 统计接口不提供本次会话的页数增量，因此不估算“约 X 小时”。
 */
export function remainingReadingCopy(
  progressPercent: number,
  pageCount: number | null,
): RemainingReadingCopy {
  const percent = Math.min(100, Math.max(0, progressPercent))
  if (pageCount !== null && Number.isFinite(pageCount) && pageCount > 0) {
    const pages = Math.ceil((pageCount * (100 - percent)) / 100)
    return { pages, label: pages === 0 ? "已读完" : `剩 ${pages} 页` }
  }
  const remaining = Math.max(0, 100 - percent)
  return {
    pages: null,
    label:
      remaining === 0
        ? "已读完"
        : `剩 ${Math.round(remaining)}%`,
  }
}
