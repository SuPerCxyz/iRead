import type { ReadingLogFilter } from "../types"

export type DateRange = Pick<ReadingLogFilter, "from" | "to">

export function rangeLabel({ from, to }: DateRange) {
  if (from && to) return from === to ? from : `${from} 至 ${to}`
  return from ? `${from} 起` : to ? `截至 ${to}` : "全部日期"
}

// 纯公历运算不使用设备时区，避免夏令时边界跳日。
export function calendarMonth(month: string) {
  const first = new Date(month + "-01T00:00:00Z")
  const next = new Date(first)
  next.setUTCMonth(first.getUTCMonth() + 1)
  const days = Math.round((next.getTime() - first.getTime()) / 86400000)
  return {
    blanks: (first.getUTCDay() + 6) % 7,
    dates: Array.from({ length: days }, (_, i) => month + "-" + String(i + 1).padStart(2, "0")),
  }
}

export function shiftMonth(month: string, step: number) {
  const first = new Date(month + "-01T00:00:00Z")
  first.setUTCMonth(first.getUTCMonth() + step)
  const year = first.getUTCFullYear()
  return year < 1 || year > 9999 ? month : first.toISOString().slice(0, 7)
}
