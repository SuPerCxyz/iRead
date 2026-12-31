import { Fragment, useMemo, useRef, useState, type KeyboardEvent } from "react"

import {
  formatReadingDuration,
  readingCalendarDays,
  readingWeekDates,
  shiftReadingDate,
  type ReadingCalendarDay,
  type ReadingStats,
} from "../types"

const COLUMN_WEEKDAYS = ["一", "", "三", "", "五", "", "日"]
const CALENDAR_WEEKS = 13

type CalendarSlot = { day: ReadingCalendarDay; index: number }
type MonthLabel = { label: string; align?: "end" }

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

/** 最近 13 个自然周（含今天所在周），从周一开始到今天，不补齐未来日期。 */
function calendarDates(today: string): string[] {
  const monday = readingWeekDates(today)[0]
  const start = shiftReadingDate(monday, -(CALENDAR_WEEKS - 1) * 7)
  const dates: string[] = []
  for (let date = start; date <= today; date = shiftReadingDate(date, 1)) {
    dates.push(date)
  }
  return dates
}

function buildMonthLabels(
  weeks: (CalendarSlot | null)[][],
  firstDate: string,
): Map<number, MonthLabel> {
  const labels = new Map<number, MonthLabel>()
  for (const [weekIndex, week] of weeks.entries()) {
    const firstOfMonth = week.find(
      (slot) => slot !== null && slot.day.date.endsWith("-01"),
    )
    const date =
      firstOfMonth?.day.date ?? (weekIndex === 0 ? firstDate : undefined)
    if (date === undefined) {
      continue
    }
    labels.set(weekIndex, {
      label: `${Number(date.slice(5, 7))}月`,
      ...(weeks.length - weekIndex <= 2 ? { align: "end" as const } : {}),
    })
  }
  return labels
}

export function ReadingCalendar({
  today,
  year,
}: {
  today: string
  year?: ReadingStats
}) {
  const calendar = useRef<HTMLDivElement>(null)
  const dates = useMemo(() => calendarDates(today), [today])
  const [selected, setSelected] = useState(dates.length - 1)
  const dayData = useMemo(
    () => readingCalendarDays(dates, year, today),
    [dates, year, today],
  )
  const selectedIndex = Math.max(0, Math.min(dayData.length - 1, selected))

  const slots: (CalendarSlot | null)[] = Array.from(
    { length: CALENDAR_WEEKS * 7 },
    () => null,
  )
  dayData.forEach((day, index) => {
    slots[index] = { day, index }
  })
  const weeks: (CalendarSlot | null)[][] = []
  for (let index = 0; index < slots.length; index += 7) {
    weeks.push(slots.slice(index, index + 7))
  }
  const monthLabels = buildMonthLabels(weeks, dates[0])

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
    } else if (event.key === "ArrowLeft") {
      target = index - 7
    } else if (event.key === "ArrowRight") {
      target = index + 7
    } else if (event.key === "ArrowUp") {
      target = index - 1
    } else if (event.key === "ArrowDown") {
      target = index + 1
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
    <div className="iread-home-streak" data-weeks={CALENDAR_WEEKS}>
      <div
        ref={calendar}
        className="iread-home-streak__calendar iread-home-streak__calendar--columns"
        role="group"
        aria-label="最近 3 个月阅读情况"
      >
        <span
          className="iread-home-streak__month-spacer"
          aria-hidden="true"
        />
        {COLUMN_WEEKDAYS.map((label, index) => (
          <span
            key={index}
            className="iread-home-streak__weekday"
            aria-hidden="true"
          >
            {label}
          </span>
        ))}
        {weeks.map((week, weekIndex) => {
          const month = monthLabels.get(weekIndex)
          return (
            <Fragment key={weekIndex}>
              <span
                className="iread-home-streak__month"
                data-align={month?.align}
                aria-hidden="true"
              >
                {month?.label ?? ""}
              </span>
              {week.map((slot, dayIndex) =>
                slot === null
                  ? renderPlaceholder(`column-placeholder-${weekIndex}-${dayIndex}`)
                  : renderDay(slot),
              )}
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}
