import { useMemo, useRef, useState, type KeyboardEvent } from "react"

import {
  formatReadingDuration,
  readingCalendarWeekCount,
  readingCalendarDays,
  readingWeekDates,
  recentReadingDates,
  type ReadingCalendarDay,
  type ReadingStats,
} from "../types"

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"]
const CALENDAR_DAYS = 30

type CalendarSlot = { day: ReadingCalendarDay; index: number }

function describeDay(day: ReadingCalendarDay): string {
  if (day.state === "unknown") {
    return `${day.date} · 数据未知`
  }
  if (day.state === "false") {
    return `${day.date} · 无阅读`
  }
  if (day.hasSeconds && day.seconds > 0) {
    return `${day.date} · 阅读 ${formatReadingDuration(day.seconds)}`
  }
  return `${day.date} · 有阅读`
}

function formatMonthRange(dates: string[]): string {
  const months: { year: string; month: string }[] = []
  for (const date of dates) {
    const year = date.slice(0, 4)
    const month = String(Number(date.slice(5, 7)))
    const previous = months[months.length - 1]
    if (
      previous === undefined ||
      previous.year !== year ||
      previous.month !== month
    ) {
      months.push({ year, month })
    }
  }
  const firstYear = months[0]?.year
  const crossYear =
    firstYear !== undefined && months.some((item) => item.year !== firstYear)
  return months
    .map(({ year, month }) =>
      crossYear ? `${year}年${month}月` : `${month}月`,
    )
    .join(" · ")
}

export function ReadingCalendar({
  today,
  year,
}: {
  today: string
  year?: ReadingStats
}) {
  const calendar = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState(CALENDAR_DAYS - 1)
  const dates = useMemo(
    () => recentReadingDates(today, CALENDAR_DAYS),
    [today],
  )
  const dayData = useMemo(
    () => readingCalendarDays(dates, year, today),
    [dates, year, today],
  )
  const selectedIndex = Math.max(0, Math.min(dayData.length - 1, selected))

  const offset = readingWeekDates(dates[0]).indexOf(dates[0])
  const totalSlots = readingCalendarWeekCount(dates) * 7
  const slots: (CalendarSlot | null)[] = Array.from(
    { length: totalSlots },
    () => null,
  )
  dayData.forEach((day, index) => {
    slots[offset + index] = { day, index }
  })

  const focusDay = (target: number) => {
    const clamped = Math.max(0, Math.min(dates.length - 1, target))
    setSelected(clamped)
    const button = calendar.current?.querySelectorAll<HTMLButtonElement>("button")[clamped]
    button?.focus()
  }

  const handleKeyDown = (
    index: number,
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return
    }
    let target: number | undefined
    if (event.key === "Home") {
      target = 0
    } else if (event.key === "End") {
      target = dates.length - 1
    } else {
      if (event.key === "ArrowLeft") target = index - 1
      else if (event.key === "ArrowRight") target = index + 1
      else if (event.key === "ArrowUp") target = index - 7
      else if (event.key === "ArrowDown") target = index + 7
    }
    if (target === undefined) {
      return
    }
    event.preventDefault()
    focusDay(target)
  }

  const renderDay = (slot: CalendarSlot) => {
    const { day, index } = slot
    const label = describeDay(day)
    return (
      <button
        key={day.date}
        type="button"
        className="iread-home-streak__day"
        data-home-streak-day={day.date}
        data-active={day.state}
        data-level={day.level}
        aria-label={label}
        title={label}
        aria-pressed={index === selectedIndex}
        tabIndex={index === selectedIndex ? 0 : -1}
        onClick={() => setSelected(index)}
        onFocus={() => setSelected(index)}
        onKeyDown={(event) => handleKeyDown(index, event)}
      />
    )
  }

  const renderPlaceholder = (key: string) => (
    <span
      key={key}
      className="iread-home-streak__placeholder"
      aria-hidden="true"
    />
  )

  return (
    <div className="iread-home-streak" data-days={CALENDAR_DAYS}>
      <p className="iread-home-streak__month-range">{formatMonthRange(dates)}</p>
      <div
        ref={calendar}
        className="iread-home-streak__calendar iread-home-streak__calendar--rows"
        role="group"
        aria-label={`最近 ${CALENDAR_DAYS} 天阅读情况`}
      >
        <div className="iread-home-streak__row-weekdays" aria-hidden="true">
          {WEEKDAYS.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
        <div className="iread-home-streak__rows">
          {slots.map((slot, slotIndex) =>
            slot === null
              ? renderPlaceholder(`row-placeholder-${slotIndex}`)
              : renderDay(slot),
          )}
        </div>
      </div>
    </div>
  )
}
