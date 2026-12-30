import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { readingDateInTimeZone } from "@/features/reading/types"

import { calendarMonth, rangeLabel, shiftMonth, type DateRange } from "./reading-log-calendar"

export function ReadingLogRange({ value, onApply }: { value: DateRange; onApply: (range: DateRange) => void }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const [target, setTarget] = useState<keyof DateRange>("from")
  const today = readingDateInTimeZone(new Date())
  const [month, setMonth] = useState(today.slice(0, 7))
  const { blanks, dates } = calendarMonth(month)
  const invalid = Boolean(draft.from && draft.to && draft.from > draft.to)
  const label = rangeLabel(value)

  function changeOpen(next: boolean) {
    if (next) {
      setDraft({ from: value.from, to: value.to })
      setTarget("from")
      setMonth((value.from || value.to || today).slice(0, 7))
    }
    setOpen(next)
  }

  return <Sheet open={open} onOpenChange={changeOpen}>
    <SheetTrigger asChild>
      <Button variant="outline" aria-label={`日期范围：${label}`}><CalendarDays aria-hidden="true" /><span>{label}</span></Button>
    </SheetTrigger>
    <SheetContent side="bottom" className="iread-log-calendar" showCloseButton={false}>
      <header>
        <Button variant="ghost" onClick={() => changeOpen(false)}>取消</Button>
        <SheetTitle>选择日期范围</SheetTitle>
        <Button variant="ghost" onClick={() => {
          setDraft({ from: "", to: "" })
          setTarget("from")
          setMonth(today.slice(0, 7))
        }}>重置</Button>
      </header>
      <div className="iread-log-calendar__body">
        <div className="iread-log-calendar__bounds">
          {(["from", "to"] as const).map(key =>
            <Button key={key} variant="outline" aria-pressed={target === key} onClick={() => {
              setTarget(key)
              if (draft[key]) setMonth(draft[key].slice(0, 7))
            }}>
              <span>{key === "from" ? "起始日期" : "结束日期"}</span>
              {draft[key] || "不限"}
            </Button>)}
        </div>
        <div className="iread-log-calendar__month">
          <Button variant="ghost" size="icon" aria-label="上个月" onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronLeft />
          </Button>
          <strong aria-live="polite">{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</strong>
          <Button variant="ghost" size="icon" aria-label="下个月" onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronRight />
          </Button>
        </div>
        <div className="iread-log-calendar__grid">
          {Array.from("一二三四五六日", day => <span key={day} aria-hidden="true">{day}</span>)}
          {Array.from({ length: blanks }, (_, i) => <span key={i} aria-hidden="true" />)}
          {dates.map((date, index) => <button key={date} type="button" aria-label={date}
            aria-pressed={draft.from === date || draft.to === date}
            aria-current={date === today ? "date" : undefined}
            data-between={draft.from < date && !!draft.from && draft.to > date || undefined}
            onClick={() => {
              setDraft({ ...draft, [target]: draft[target] === date ? "" : date })
              setTarget(target === "from" ? "to" : "from")
            }}>{index + 1}</button>)}
        </div>
      </div>
      <footer>
        <SheetDescription aria-live="polite">{invalid ? "起始日期不能晚于结束日期" : "按北京时间的结束日期筛选，再点已选日期可清除。"}</SheetDescription>
        <Button disabled={invalid} onClick={() => { onApply(draft); changeOpen(false) }}>确认</Button>
      </footer>
    </SheetContent>
  </Sheet>
}
