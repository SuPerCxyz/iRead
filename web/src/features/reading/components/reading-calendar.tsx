import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { readingWeekDates, recentReadingDates, type ReadingStats } from "../types"

const days = 365
const weekdays = ["一", "二", "三", "四", "五", "六", "日"]

export function ReadingCalendar({ today, year }: { today: string; year?: ReadingStats }) {
  const scroll = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState(days - 1)
  const { dates, offset } = useMemo(() => {
    const dates = recentReadingDates(today, days)
    return { dates, offset: readingWeekDates(dates[0]).indexOf(dates[0]) }
  }, [today])
  const recent = year?.recentReadingDates
  const active = new Set(recent ?? year?.byDay.filter((day) => day.seconds > 0).map((day) => day.date))
  const state = (date: string) => !recent && (!year || date.slice(0, 4) !== today.slice(0, 4))
    ? "unknown" : active.has(date) ? "true" : "false"
  const describe = (date: string) => date + " · " + ({ true: "有阅读", false: "无阅读", unknown: "数据未知" })[state(date)]

  useLayoutEffect(() => {
    const area = scroll.current
    if (area) area.scrollLeft = area.scrollWidth
  }, [])

  return (
    <div className="iread-home-streak">
      <div className="iread-home-streak__summary">
        <span>最近 365 天</span>
        <span className="iread-home-streak__status" role="status">{describe(dates[selected])}</span>
      </div>
      <div className="iread-home-streak__calendar">
        <div className="iread-home-streak__week" aria-hidden="true">
          <span />{weekdays.map((label) => <span key={label}>{label}</span>)}
        </div>
        <div ref={scroll} className="iread-home-streak__scroll" role="group" aria-label="最近 365 天阅读情况">
          {Array.from({ length: Math.ceil((days + offset) / 7) }, (_, week) => {
            const start = week * 7 - offset
            const first = dates.slice(Math.max(0, start), start + 7).find((date) => date.endsWith("-01"))
            return (
              <div key={week} className="iread-home-streak__week">
                <span aria-hidden="true">{first && Number(first.slice(5, 7)) + "月"}</span>
                {weekdays.map((label, day) => {
                  const index = start + day
                  const date = dates[index]
                  if (!date) return <span key={label} />
                  return (
                    <button key={date} type="button" className="iread-home-streak__day"
                      data-home-streak-day={date} data-active={state(date)}
                      aria-label={describe(date)} title={describe(date)}
                      aria-pressed={index === selected} tabIndex={index === selected ? 0 : -1}
                      onClick={() => setSelected(index)} onFocus={() => setSelected(index)}
                      onKeyDown={(event) => {
                        const next: Record<string, number> = {
                          ArrowLeft: index - 7, ArrowRight: index + 7,
                          ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: days - 1,
                        }
                        const target = next[event.key]
                        if (target === undefined) return
                        event.preventDefault()
                        scroll.current?.querySelectorAll("button")[Math.min(days - 1, Math.max(0, target))]?.focus()
                      }}
                    />
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
