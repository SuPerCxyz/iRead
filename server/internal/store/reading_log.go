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
func (f LogOptions) query(bookID string, after *ReadingLogCursor, limit int) (string, []any) {
	fields := "ended_at, session_id"
	cmp, direction := "<", " DESC"
	if f.Order == "duration" {
		fields = "duration_seconds, " + fields
	}
	if f.Order == "oldest" {
		cmp, direction = ">", " ASC"
	}
	query := `SELECT ` + readingSessionColumns + ` FROM reading_sessions WHERE book_id=?`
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
