import { BookMarked, Clock, Flame, Target } from "lucide-react"
import { useState, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { ApiError } from "@/lib/api"

import { fetchReadingGoal, putReadingGoal } from "../api"
import { readingQueryKeys } from "../query-keys"
import {
  formatReadingDuration,
  readingBarLevel,
  readingDaySeries,
  readingWeekDates,
  recentReadingDates,
  validateGoalTarget,
  type ReadingStats,
  type ReadingYearGoal,
} from "../types"

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"]

function StatsUnavailable() {
  return (
    <p className="iread-home-widget__muted" role="status">
      统计暂不可用
    </p>
  )
}

function WidgetFrame({
  icon: Icon,
  label,
  children,
  footer,
}: {
  icon: typeof Flame
  label: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="iread-home-widget">
      <div className="iread-home-widget__header">
        <Icon aria-hidden="true" className="iread-home-widget__icon" />
        <span className="iread-home-widget__label">{label}</span>
      </div>
      {children}
      {footer !== undefined ? (
        <div className="iread-home-widget__footer">{footer}</div>
      ) : null}
    </div>
  )
}

export function StreakWidget({
  stats,
  byDay,
  isPending,
  isError,
  today,
}: {
  stats: ReadingStats | undefined
  /** 最近 7 天可能跨统计区间，日粒度数据由年区间提供。 */
  byDay: ReadingStats["byDay"] | undefined
  isPending: boolean
  isError: boolean
  today: string
}) {
  if (isPending) {
    return (
      <div className="iread-home-widget" aria-busy="true">
        <Skeleton className="iread-home-widget__skeleton-label" />
        <Skeleton className="iread-home-widget__skeleton-value" />
        <Skeleton className="iread-home-widget__skeleton-dots" />
      </div>
    )
  }
  if (isError || stats === undefined) {
    return (
      <WidgetFrame icon={Flame} label="连续阅读">
        <StatsUnavailable />
      </WidgetFrame>
    )
  }
  const series = readingDaySeries(byDay ?? [], recentReadingDates(today))
  return (
    <WidgetFrame
      icon={Flame}
      label="连续阅读"
      footer={
        <span
          title={`历史最长连续 ${stats.longestStreak} 天`}
          className="iread-home-widget__hint"
        >
          最长 {stats.longestStreak} 天
        </span>
      }
    >
      <p className="iread-home-widget__value">
        <span data-home-streak={stats.currentStreak}>
          {stats.currentStreak}
        </span>
        <span className="iread-home-widget__unit">天</span>
      </p>
      <ol className="iread-home-streak" aria-label="最近 7 天阅读情况">
        {series.map((day) => (
          <li
            key={day.date}
            className="iread-home-streak__day"
            data-active={day.active ? "true" : "false"}
            data-home-streak-day={day.date}
          >
            <span className="iread-sr-only">
              {day.date}
              {day.active ? " 有阅读" : " 无阅读"}
            </span>
            <span className="iread-home-streak__dot" aria-hidden="true" />
          </li>
        ))}
      </ol>
    </WidgetFrame>
  )
}

export function WeeklyReadingWidget({
  stats,
  isPending,
  isError,
  today,
}: {
  stats: ReadingStats | undefined
  isPending: boolean
  isError: boolean
  today: string
}) {
  if (isPending) {
    return (
      <div className="iread-home-widget" aria-busy="true">
        <Skeleton className="iread-home-widget__skeleton-label" />
        <Skeleton className="iread-home-widget__skeleton-value" />
        <Skeleton className="iread-home-widget__skeleton-dots" />
      </div>
    )
  }
  if (isError || stats === undefined) {
    return (
      <WidgetFrame icon={Clock} label="本周阅读">
        <StatsUnavailable />
      </WidgetFrame>
    )
  }
  const dates = readingWeekDates(today)
  const series = readingDaySeries(stats.byDay, dates)
  const maxSeconds = series.reduce(
    (max, day) => (day.seconds > max ? day.seconds : max),
    0,
  )
  return (
    <WidgetFrame
      icon={Clock}
      label="本周阅读"
      footer={
        <span className="iread-home-widget__hint">
          {stats.readingDays === 0
            ? "本周还没有记录"
            : `本周阅读 ${stats.readingDays} 天`}
        </span>
      }
    >
      <p className="iread-home-widget__value" data-home-weekly-seconds={stats.totalSeconds}>
        {formatReadingDuration(stats.totalSeconds).split(/(\d+)/).map((part, index) => !part ? null
          : <span key={index} className={index % 2 ? undefined : "iread-home-widget__unit"}>{part}</span>)}
      </p>
      <ol className="iread-home-bars" aria-label="本周每日阅读时长">
        {series.map((day, index) => (
          <li
            key={day.date}
            className="iread-home-bars__day"
            data-active={day.active ? "true" : "false"}
            data-level={readingBarLevel(day.seconds, maxSeconds)}
            title={`${day.date} ${formatReadingDuration(day.seconds)}`}
          >
            <span className="iread-sr-only">
              {WEEKDAY_LABELS[index]} {formatReadingDuration(day.seconds)}
            </span>
            <span className="iread-home-bars__bar" aria-hidden="true" />
          </li>
        ))}
      </ol>
    </WidgetFrame>
  )
}

function GoalRing({ goal }: { goal: ReadingYearGoal }) {
  const percent = Math.max(
    0,
    Math.min(100, Number.isFinite(goal.percent) ? goal.percent : 0),
  )
  const radius = 26
  const circumference = 2 * Math.PI * radius
  const filled = (percent / 100) * circumference
  return (
    <div
      className="iread-home-ring"
      role="img"
      aria-label={`年度目标已完成 ${Math.round(percent)}%`}
    >
      <svg className="iread-home-ring__svg" viewBox="0 0 64 64" aria-hidden="true">
        <circle className="iread-home-ring__track" cx="32" cy="32" r={radius} />
        <circle
          className="iread-home-ring__value"
          cx="32"
          cy="32"
          r={radius}
          strokeDasharray={`${filled} ${circumference - filled}`}
          transform="rotate(-90 32 32)"
        />
      </svg>
      <span className="iread-home-ring__text" aria-hidden="true">
        {Math.round(percent)}%
      </span>
    </div>
  )
}

function GoalDialog({
  open,
  onOpenChange,
  year,
  initialTarget,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  year: number
  initialTarget: number | null
}) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(
    initialTarget === null || initialTarget <= 0 ? "" : String(initialTarget),
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (target: number) => putReadingGoal(year, target),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: readingQueryKeys.statsRoot,
      })
      void queryClient.invalidateQueries({
        queryKey: readingQueryKeys.goalRoot,
      })
      onOpenChange(false)
    },
    onError: (caught) => {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "未能保存年度目标，请稍后重试。",
      )
    },
  })

  const submit = () => {
    const result = validateGoalTarget(value)
    if (!result.ok || result.value === null) {
      setError(result.message)
      return
    }
    setError(null)
    mutation.mutate(result.value)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="iread-goal-dialog">
        <DialogHeader>
          <DialogTitle>设置 {year} 年度目标</DialogTitle>
          <DialogDescription>
            目标只用于展示进度，不会修改任何书籍或阅读记录。
          </DialogDescription>
        </DialogHeader>
        <form
          className="iread-goal-dialog__form"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <label className="iread-goal-dialog__label" htmlFor="goal-target">
            计划读完的册数
          </label>
          <Input
            id="goal-target"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            value={value}
            aria-invalid={error !== null ? true : undefined}
            aria-describedby={
              error !== null ? "goal-target-hint goal-target-error" : "goal-target-hint"
            }
            onChange={(event) => {
              setValue(event.target.value)
              setError(null)
            }}
          />
          <p id="goal-target-hint" className="iread-goal-dialog__hint">
            请输入 1 到 100000 之间的整数。
          </p>
          {error !== null ? (
            <p id="goal-target-error" className="iread-goal-dialog__error" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? "保存中…" : "保存目标"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function YearGoalWidget({
  stats,
  isPending,
  isError,
  year,
}: {
  stats: ReadingStats | undefined
  isPending: boolean
  isError: boolean
  year: number
}) {
  const [open, setOpen] = useState(false)
  const goal = stats?.yearGoal ?? null
  const goalQuery = useQuery({
    queryKey: readingQueryKeys.goal(year),
    queryFn: ({ signal }) => fetchReadingGoal(year, signal),
  })

  if (isPending || goalQuery.isPending) {
    return (
      <div className="iread-home-widget" aria-busy="true">
        <Skeleton className="iread-home-widget__skeleton-label" />
        <Skeleton className="iread-home-widget__skeleton-value" />
        <Skeleton className="iread-home-widget__skeleton-dots" />
      </div>
    )
  }

  // 统计接口失败时仍可显示已设置的目标，但不冒充统计进度。
  const fallbackTarget =
    goalQuery.data !== null &&
    goalQuery.data !== undefined &&
    goalQuery.data.targetBooks > 0
      ? goalQuery.data.targetBooks
      : null

  if (isError || stats === undefined) {
    return (
      <WidgetFrame icon={Target} label="年度目标">
        <StatsUnavailable />
        {fallbackTarget !== null ? (
          <button
            type="button"
            className="iread-home-widget__button"
            onClick={() => setOpen(true)}
          >
            目标 {fallbackTarget} 本 · 修改
          </button>
        ) : null}
        <GoalDialog
          key={`goal-error-${fallbackTarget ?? "none"}`}
          open={open}
          onOpenChange={setOpen}
          year={year}
          initialTarget={fallbackTarget}
        />
      </WidgetFrame>
    )
  }

  if (goal === null) {
    return (
      <WidgetFrame icon={Target} label="年度目标">
        <div className="iread-home-goal__empty">
          <p className="iread-home-widget__value" aria-hidden="true">—</p>
          <p className="iread-home-widget__muted">
            还没有设置年度目标。
          </p>
          <button
            type="button"
            className="iread-home-widget__button"
            data-home-goal-setup
            onClick={() => setOpen(true)}
          >
            设置年度目标
          </button>
        </div>
        <GoalDialog
          key={`goal-empty-${fallbackTarget ?? "none"}`}
          open={open}
          onOpenChange={setOpen}
          year={year}
          initialTarget={fallbackTarget}
        />
      </WidgetFrame>
    )
  }

  return (
    <WidgetFrame icon={Target} label="年度目标">
      <div className="iread-home-goal">
        <GoalRing goal={goal} />
        <div className="iread-home-goal__body">
          <p className="iread-home-goal__count" data-home-goal-count>
            已读完 {goal.finished} / {goal.target} 本
          </p>
          <button
            type="button"
            className="iread-home-widget__button"
            onClick={() => setOpen(true)}
          >
            修改目标
          </button>
        </div>
      </div>
      <GoalDialog
        key={`goal-${fallbackTarget ?? goal.target}`}
        open={open}
        onOpenChange={setOpen}
        year={year}
        initialTarget={fallbackTarget ?? goal.target}
      />
    </WidgetFrame>
  )
}

export function ShelfCountsWidget({
  stats,
  isPending,
  isError,
}: {
  stats: ReadingStats | undefined
  isPending: boolean
  isError: boolean
}) {
  if (isPending) {
    return (
      <div className="iread-home-widget" aria-busy="true">
        <Skeleton className="iread-home-widget__skeleton-label" />
        <Skeleton className="iread-home-widget__skeleton-value" />
      </div>
    )
  }
  if (isError || stats === undefined) {
    return (
      <WidgetFrame icon={BookMarked} label="书架">
        <StatsUnavailable />
      </WidgetFrame>
    )
  }
  return (
    <div className="iread-home-widget">
      <div className="iread-home-widget__header">
        <BookMarked aria-hidden="true" className="iread-home-widget__icon" />
        <span className="iread-home-widget__label">书架</span>
      </div>
      <div className="iread-home-shelves">
        <Link
          className="iread-home-shelves__item"
          to="/library?scope=reading"
          aria-label={`在读 ${stats.inProgressBooks} 本，打开书库`}
        >
          <span className="iread-home-shelves__value">
            {stats.inProgressBooks}
          </span>
          <span className="iread-home-shelves__label">在读</span>
        </Link>
        <Link
          className="iread-home-shelves__item"
          to="/library?scope=finished"
          aria-label={`已读完 ${stats.finishedBooks} 本，打开书库`}
        >
          <span className="iread-home-shelves__value">
            {stats.finishedBooks}
          </span>
          <span className="iread-home-shelves__label">已读完</span>
        </Link>
      </div>
    </div>
  )
}
