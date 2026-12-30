package store

import (
	"context"
	"slices"
	"strings"
	"time"
)

type LogOptions struct {
	Start, End time.Time
	Timezone   *time.Location
	Order      string
}
type ReadingLogCursor struct {
	EndedAt   time.Time
	SessionID string
	Duration  int64
}
type LogDay struct {
	Date         string `json:"date"`
	TotalSeconds int64  `json:"totalSeconds"`
	Sessions     int    `json:"sessions"`
}
type LogSummary struct {
	TotalSeconds   int64      `json:"totalSeconds"`
	TotalSessions  int        `json:"totalSessions"`
	TotalPages     int64      `json:"totalPages"`
	ActiveDays     int        `json:"activeDays"`
	FirstAt        *time.Time `json:"firstAt"`
	LastAt         *time.Time `json:"lastAt"`
	LongestSeconds int64      `json:"longestSeconds"`
	AverageSeconds int64      `json:"averageSeconds"`
}
type LogResult struct {
	Sessions []ReadingSession
	Summary  LogSummary
	Trend    []LogDay
}

func (s *LogSummary) add(item ReadingSession) {
	s.TotalSessions++
	s.TotalSeconds += item.DurationSeconds
	s.TotalPages += item.PagesDelta
	s.LongestSeconds = max(s.LongestSeconds, item.DurationSeconds)
	if s.FirstAt == nil || s.FirstAt.After(item.StartedAt) {
		s.FirstAt = &item.StartedAt
	}
	if s.LastAt == nil || s.LastAt.Before(item.EndedAt) {
		s.LastAt = &item.EndedAt
	}
}

// 仅在本书范围内归并。历史段没有 run_id，前段至少达到一分钟心跳，
// 首尾时间戳需精确相接，前后均不得有同配置的重叠区间。所有推断只用于展示。
// 先确定每组首尾片段，再筛日期与游标；逆向阅读不能按页码大小取首尾。
// formatStoreTime 写入定长 UTC 时间，0006 约束 session_id 恰为 32 位十六进制。
// 用相反顺序的时间键确定首尾（时间相同时用主键消歧），再按主键取原值，
// 避免在整本书的所有心跳上分别执行两次 row_number 排序。
const mergedReadingLog = `
WITH segments AS (
 SELECT * FROM reading_sessions WHERE book_id=?
), legacy AS (
 SELECT *,
    lag(started_at) OVER w AS prev_start,
    lag(ended_at) OVER w AS prev_end,
    lag(duration_seconds) OVER w AS prev_seconds,
    max(ended_at) OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 2 PRECEDING) AS earlier_end,
    lead(started_at) OVER w AS next_start
 FROM segments WHERE run_id IS NULL
 WINDOW w AS (PARTITION BY profile ORDER BY started_at, session_id)
), identified AS (
 SELECT session_id, started_at, ended_at, duration_seconds, pages_delta, created_at, run_id AS group_id
 FROM segments WHERE run_id IS NOT NULL
 UNION ALL
 SELECT session_id, started_at, ended_at, duration_seconds, pages_delta, created_at,
    profile || ':' || sum(CASE
    WHEN started_at=prev_end AND prev_seconds>=60
      AND (earlier_end IS NULL OR earlier_end<=prev_start)
      AND (next_start IS NULL OR next_start>=ended_at) THEN 0
    ELSE 1 END) OVER (PARTITION BY profile ORDER BY started_at, session_id) AS group_id
 FROM legacy
), totals AS (
 SELECT substr(min(started_at || ended_at || session_id), -32) AS first_id,
        substr(max(ended_at || started_at || session_id), -32) AS last_id,
        sum(duration_seconds) AS duration_seconds, sum(pages_delta) AS pages_delta,
        min(created_at) AS created_at
 FROM identified GROUP BY group_id
), merged AS (
 SELECT a.session_id, a.book_id, a.profile, a.started_at, b.ended_at,
        t.duration_seconds, t.pages_delta, t.created_at, a.run_id, a.start_page, b.end_page
 FROM totals t
 JOIN reading_sessions a ON a.session_id=t.first_id
 JOIN reading_sessions b ON b.session_id=t.last_id
)
SELECT ` + readingSessionColumns + ` FROM merged WHERE 1=1`

func (f LogOptions) query(bookID string, after *ReadingLogCursor, limit int) (string, []any) {
	fields := "ended_at, session_id"
	cmp, direction := "<", " DESC"
	if f.Order == "duration" {
		fields = "duration_seconds, " + fields
	}
	if f.Order == "oldest" {
		cmp, direction = ">", " ASC"
	}
	query := mergedReadingLog
	args := []any{bookID}
	if !f.Start.IsZero() {
		query += " AND ended_at>=?"
		args = append(args, formatStoreTime(f.Start))
	}
	if !f.End.IsZero() {
		query += " AND ended_at<?"
		args = append(args, formatStoreTime(f.End))
	}
	if after != nil {
		params := "?,?"
		if f.Order == "duration" {
			params = "?,?,?"
			args = append(args, after.Duration)
		}
		query += " AND (" + fields + ") " + cmp + " (" + params + ")"
		args = append(args, formatStoreTime(after.EndedAt), after.SessionID)
	}
	query += " ORDER BY " + strings.ReplaceAll(fields, ",", direction+",") + direction
	if after != nil {
		query += " LIMIT ?"
		args = append(args, limit)
	}
	return query, args
}

// 首页同一结果流计算统计，仅保留一页会话和每天的汇总。后续游标页只读一页。
func (s *Store) ListBookReadingLog(ctx context.Context, bookID string, f LogOptions, after *ReadingLogCursor, limit int) (LogResult, error) {
	var out LogResult
	q, args := f.query(bookID, after, limit)
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	days := map[string]int{}
	out.Trend = []LogDay{}
	for rows.Next() {
		item, err := scanReadingSession(rows)
		if err != nil {
			return out, err
		}
		if len(out.Sessions) < limit {
			out.Sessions = append(out.Sessions, item)
		}
		if after != nil {
			continue
		}
		out.Summary.add(item)
		day := item.EndedAt.In(f.Timezone).Format(time.DateOnly)
		i, ok := days[day]
		if !ok {
			i = len(out.Trend)
			days[day] = i
			out.Trend = append(out.Trend, LogDay{Date: day})
		}
		out.Trend[i].TotalSeconds += item.DurationSeconds
		out.Trend[i].Sessions++
	}
	if n := int64(out.Summary.TotalSessions); n > 0 {
		out.Summary.AverageSeconds = (out.Summary.TotalSeconds + n/2) / n
		out.Summary.ActiveDays = len(days)
		slices.SortFunc(out.Trend, func(a, b LogDay) int { return strings.Compare(a.Date, b.Date) })
	}
	return out, rows.Err()
}
