package store

// 阶段9阅读统计：仅持久化升级后由客户端上报的阅读会话，不做历史回填。
// 会话时间为 UTC RFC3339Nano 文本；按本地日期聚合时在 Go 中转换时区，
// 避免 SQLite 固定偏移在大范围时区或夏令时下产生错误日期。

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"time"
)

const (
	// ReadingProfileWeb 与 ReadingProfileMobile 必须与迁移 CHECK 一致。
	ReadingProfileWeb    = "web"
	ReadingProfileMobile = "mobile"

	// MaxReadingSessionSeconds 是单条会话时长上限（30 分钟）。
	MaxReadingSessionSeconds int64 = 1800

	// 统计 byBook 只返回阅读时长最高的若干本，供首页 widget/详情展开。
	ReadingStatsTopBooks = 10
)

var (
	// ErrReadingSessionInvalid 表示会话字段未通过数据层校验。
	ErrReadingSessionInvalid = errors.New("store: invalid reading session")
)

// ReadingSession 是 reading_sessions 的持久化投影。
type ReadingSession struct {
	SessionID       string
	RunID           *string
	StartPage       *int64
	EndPage         *int64
	BookID          string
	Profile         string
	StartedAt       time.Time
	EndedAt         time.Time
	DurationSeconds int64
	PagesDelta      int64
	CreatedAt       time.Time
}

// CreateReadingSessionParams 是新建会话的输入；SessionID/Now 由服务端生成。
type CreateReadingSessionParams struct {
	SessionID       string
	RunID           *string
	StartPage       *int64
	EndPage         *int64
	BookID          string
	Profile         string
	StartedAt       time.Time
	EndedAt         time.Time
	DurationSeconds int64
	PagesDelta      int64
	Now             time.Time
}

// ReadingDayTotal 是某本地日期的阅读秒数。
type ReadingDayTotal struct {
	Date    string
	Seconds int64
}

// ReadingBookTotal 是某本书在统计区间内的阅读秒数。
type ReadingBookTotal struct {
	BookID  string
	Title   string
	Seconds int64
}

// ReadingStatsData 是阅读统计聚合结果；时区换算已由调用方完成。
type ReadingStatsData struct {
	RecentReadingDates []string
	RecentReadingDays  []ReadingDayTotal
	ReadingDays        int64
	TotalSeconds       int64
	CurrentStreak      int
	LongestStreak      int
	FinishedBooks      int64
	InProgressBooks    int64
	ByDay              []ReadingDayTotal
	ByBook             []ReadingBookTotal
}

// ReadingGoal 是 reading_goals 的持久化投影。
type ReadingGoal struct {
	Year        int
	TargetBooks int64
	UpdatedAt   time.Time
}

const readingSessionColumns = `session_id, book_id, profile, started_at, ended_at,
	duration_seconds, pages_delta, created_at, run_id, start_page, end_page`

func scanReadingSession(row rowScanner) (ReadingSession, error) {
	var session ReadingSession
	var startedAt, endedAt, createdAt string
	if err := row.Scan(
		&session.SessionID, &session.BookID, &session.Profile, &startedAt, &endedAt,
		&session.DurationSeconds, &session.PagesDelta, &createdAt, &session.RunID, &session.StartPage, &session.EndPage,
	); err != nil {
		return ReadingSession{}, err
	}
	var err error
	if session.StartedAt, err = parseStoreTime(startedAt); err != nil {
		return ReadingSession{}, fmt.Errorf("store: 阅读会话 started_at 无效: %w", err)
	}
	if session.EndedAt, err = parseStoreTime(endedAt); err != nil {
		return ReadingSession{}, fmt.Errorf("store: 阅读会话 ended_at 无效: %w", err)
	}
	if session.CreatedAt, err = parseStoreTime(createdAt); err != nil {
		return ReadingSession{}, fmt.Errorf("store: 阅读会话 created_at 无效: %w", err)
	}
	return session, nil
}

// BookExists 返回书籍记录是否存在；用于 404 映射，不读取详情。
func (s *Store) BookExists(ctx context.Context, bookID string) (bool, error) {
	if !validStoreID(bookID) {
		return false, nil
	}
	var one int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("store: 检查书籍失败: %w", err)
	}
	return true, nil
}

var readingRunID = regexp.MustCompile("^[A-Za-z0-9_-]{1,64}$")

func validReadingPage(page *int64) bool {
	return page == nil || (*page >= 1 && *page <= 2147483647)
}

// CreateReadingSession 在单事务内校验书籍存在并写入会话；书籍不存在返回 ErrBookNotFound。
func (s *Store) CreateReadingSession(ctx context.Context, p CreateReadingSessionParams) (ReadingSession, error) {
	if !validStoreID(p.SessionID) || !validStoreID(p.BookID) {
		return ReadingSession{}, ErrReadingSessionInvalid
	}
	if p.Profile != ReadingProfileWeb && p.Profile != ReadingProfileMobile {
		return ReadingSession{}, ErrReadingSessionInvalid
	}
	if p.DurationSeconds < 0 || p.DurationSeconds > MaxReadingSessionSeconds {
		return ReadingSession{}, ErrReadingSessionInvalid
	}
	if !p.EndedAt.After(p.StartedAt) || !validReadingPage(p.StartPage) || !validReadingPage(p.EndPage) ||
		(p.RunID != nil && !readingRunID.MatchString(*p.RunID)) {
		return ReadingSession{}, ErrReadingSessionInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReadingSession{}, fmt.Errorf("store: 开始阅读会话事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var one int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, p.BookID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ReadingSession{}, ErrBookNotFound
	}
	if err != nil {
		return ReadingSession{}, fmt.Errorf("store: 检查阅读会话书籍失败: %w", err)
	}
	now := p.Now.UTC()
	// 断线后重传可能来自另一个标签页。只对已声明身份且起止时间相同的片段去重。
	start, end := formatStoreTime(p.StartedAt), formatStoreTime(p.EndedAt)
	result, err := tx.ExecContext(ctx, `INSERT INTO reading_sessions (`+readingSessionColumns+`)
 VALUES (?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(book_id,run_id,started_at,ended_at) WHERE run_id IS NOT NULL DO NOTHING`,
		p.SessionID, p.BookID, p.Profile, start, end, p.DurationSeconds, p.PagesDelta, formatStoreTime(now), p.RunID, p.StartPage, p.EndPage)
	if err != nil {
		return ReadingSession{}, fmt.Errorf("store: 写入阅读会话失败: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return ReadingSession{}, err
	}
	q := `SELECT ` + readingSessionColumns + ` FROM reading_sessions WHERE session_id=?`
	args := []any{p.SessionID}
	if affected == 0 {
		q = `SELECT ` + readingSessionColumns + ` FROM reading_sessions WHERE book_id=? AND run_id=? AND started_at=? AND ended_at=?`
		args = []any{p.BookID, p.RunID, start, end}
	}
	session, err := scanReadingSession(tx.QueryRowContext(ctx, q, args...))
	if err != nil {
		return ReadingSession{}, fmt.Errorf("store: 读取阅读会话失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return ReadingSession{}, fmt.Errorf("store: 提交阅读会话事务失败: %w", err)
	}
	return session, nil
}

// ListReadingSessions 返回区间内的会话，供测试与诊断使用；区间左闭右开。
func (s *Store) ListReadingSessions(ctx context.Context, start, end time.Time) ([]ReadingSession, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT `+readingSessionColumns+` FROM reading_sessions
		WHERE started_at >= ? AND started_at < ?
		ORDER BY started_at, session_id`,
		formatStoreTime(start), formatStoreTime(end))
	if err != nil {
		return nil, fmt.Errorf("store: 查询阅读会话失败: %w", err)
	}
	defer rows.Close()
	sessions := make([]ReadingSession, 0)
	for rows.Next() {
		session, scanErr := scanReadingSession(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		sessions = append(sessions, session)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历阅读会话失败: %w", err)
	}
	return sessions, nil
}

// ReadingStats 聚合区间内阅读数据，并计算全量连续天数。
// start/end 使用 UTC，表示统计区间 [start,end)；now 用于判定“今天”。
// 0 秒会话仍会保存（用于页数变化审计），但不计入阅读天数/时长/连续天数。
func (s *Store) ReadingStats(ctx context.Context, start, end, now time.Time, loc *time.Location) (ReadingStatsData, error) {
	if loc == nil {
		loc = time.UTC
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT started_at, duration_seconds FROM reading_sessions
		WHERE started_at >= ? AND started_at < ? AND duration_seconds > 0
		ORDER BY started_at`, formatStoreTime(start), formatStoreTime(end))
	if err != nil {
		return ReadingStatsData{}, fmt.Errorf("store: 聚合阅读会话失败: %w", err)
	}
	daySeconds := make(map[string]int64)
	var total int64
	for rows.Next() {
		var startedAt string
		var seconds int64
		if err := rows.Scan(&startedAt, &seconds); err != nil {
			_ = rows.Close()
			return ReadingStatsData{}, fmt.Errorf("store: 读取阅读会话行失败: %w", err)
		}
		parsed, err := parseStoreTime(startedAt)
		if err != nil {
			_ = rows.Close()
			return ReadingStatsData{}, err
		}
		daySeconds[parsed.In(loc).Format("2006-01-02")] += seconds
		total += seconds
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return ReadingStatsData{}, fmt.Errorf("store: 遍历阅读会话失败: %w", err)
	}
	if err := rows.Close(); err != nil {
		return ReadingStatsData{}, fmt.Errorf("store: 关闭阅读会话查询失败: %w", err)
	}

	days := make([]ReadingDayTotal, 0, len(daySeconds))
	for date, seconds := range daySeconds {
		days = append(days, ReadingDayTotal{Date: date, Seconds: seconds})
	}
	sort.Slice(days, func(i, j int) bool { return days[i].Date < days[j].Date })

	byBook, err := s.readingStatsByBook(ctx, start, end)
	if err != nil {
		return ReadingStatsData{}, err
	}
	allDays, err := s.readingDayTotalsAll(ctx, loc)
	if err != nil {
		return ReadingStatsData{}, err
	}
	allDates := make([]string, len(allDays))
	for index, day := range allDays {
		allDates[index] = day.Date
	}
	today := now.In(loc)
	current, longest := streakCounts(allDates, today)
	// 连续天数仍取完整历史。日历按本地日截取，跨年和夏令时不按小时倒推。
	firstDate := today.AddDate(0, 0, -364).Format(time.DateOnly)
	todayDate := today.Format(time.DateOnly)
	first := sort.Search(len(allDays), func(index int) bool { return allDays[index].Date >= firstDate })
	after := sort.Search(len(allDays), func(index int) bool { return allDays[index].Date > todayDate })
	recentDays := make([]ReadingDayTotal, 0, after-first)
	recentDates := make([]string, 0, after-first)
	for _, day := range allDays[first:after] {
		recentDays = append(recentDays, day)
		recentDates = append(recentDates, day.Date)
	}
	finished, err := s.CountScope(ctx, ScopeFinished, now)
	if err != nil {
		return ReadingStatsData{}, err
	}
	inProgress, err := s.CountScope(ctx, ScopeReading, now)
	if err != nil {
		return ReadingStatsData{}, err
	}
	return ReadingStatsData{
		RecentReadingDates: recentDates,
		RecentReadingDays:  recentDays,
		ReadingDays:        int64(len(days)),
		TotalSeconds:       total,
		CurrentStreak:      current,
		LongestStreak:      longest,
		FinishedBooks:      finished,
		InProgressBooks:    inProgress,
		ByDay:              days,
		ByBook:             byBook,
	}, nil
}

func (s *Store) readingStatsByBook(ctx context.Context, start, end time.Time) ([]ReadingBookTotal, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT rs.book_id, b.display_title, SUM(rs.duration_seconds)
		FROM reading_sessions rs
		JOIN books b ON b.id = rs.book_id
		WHERE rs.started_at >= ? AND rs.started_at < ?
		GROUP BY rs.book_id, b.display_title
		ORDER BY SUM(rs.duration_seconds) DESC, b.display_title COLLATE NOCASE ASC, rs.book_id ASC
		LIMIT ?`, formatStoreTime(start), formatStoreTime(end), ReadingStatsTopBooks)
	if err != nil {
		return nil, fmt.Errorf("store: 聚合分书阅读时长失败: %w", err)
	}
	defer rows.Close()
	books := make([]ReadingBookTotal, 0)
	for rows.Next() {
		var item ReadingBookTotal
		if err := rows.Scan(&item.BookID, &item.Title, &item.Seconds); err != nil {
			return nil, fmt.Errorf("store: 读取分书阅读时长失败: %w", err)
		}
		books = append(books, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历分书阅读时长失败: %w", err)
	}
	return books, nil
}

// readingDayTotalsAll 返回全部会话的本地日时长，用于连续天数和滚动日历。
func (s *Store) readingDayTotalsAll(ctx context.Context, loc *time.Location) ([]ReadingDayTotal, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT started_at, duration_seconds FROM reading_sessions
		WHERE duration_seconds > 0
		ORDER BY started_at`)
	if err != nil {
		return nil, fmt.Errorf("store: 查询连续阅读日期与时长失败: %w", err)
	}
	defer rows.Close()
	daySeconds := make(map[string]int64)
	for rows.Next() {
		var startedAt string
		var seconds int64
		if err := rows.Scan(&startedAt, &seconds); err != nil {
			return nil, fmt.Errorf("store: 读取连续阅读日期与时长失败: %w", err)
		}
		parsed, err := parseStoreTime(startedAt)
		if err != nil {
			return nil, err
		}
		daySeconds[parsed.In(loc).Format("2006-01-02")] += seconds
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: 遍历连续阅读日期与时长失败: %w", err)
	}
	days := make([]ReadingDayTotal, 0, len(daySeconds))
	for date, seconds := range daySeconds {
		days = append(days, ReadingDayTotal{Date: date, Seconds: seconds})
	}
	sort.Slice(days, func(i, j int) bool { return days[i].Date < days[j].Date })
	return days, nil
}

// streakCounts 从本地日期列表计算当前与最长连续天数。若今天尚未阅读但昨天
// 有记录，当前连续天数仍保留（当天结束前不算中断）。
func streakCounts(dates []string, now time.Time) (current, longest int) {
	if len(dates) == 0 {
		return 0, 0
	}
	set := make(map[string]struct{}, len(dates))
	for _, date := range dates {
		set[date] = struct{}{}
	}
	anchor := now
	if _, ok := set[anchor.Format("2006-01-02")]; !ok {
		anchor = anchor.AddDate(0, 0, -1)
	}
	for {
		if _, ok := set[anchor.Format("2006-01-02")]; !ok {
			break
		}
		current++
		anchor = anchor.AddDate(0, 0, -1)
	}

	previous := ""
	run := 0
	for _, date := range dates {
		parsed, err := time.ParseInLocation("2006-01-02", date, now.Location())
		if err != nil {
			continue
		}
		if previous != "" && parsed.Format("2006-01-02") == mustAddDay(previous, now.Location()) {
			run++
		} else {
			run = 1
		}
		if run > longest {
			longest = run
		}
		previous = date
	}
	return current, longest
}

func mustAddDay(date string, loc *time.Location) string {
	parsed, err := time.ParseInLocation("2006-01-02", date, loc)
	if err != nil {
		return ""
	}
	return parsed.AddDate(0, 0, 1).Format("2006-01-02")
}

// GetReadingGoal 返回指定年度目标；未设置时 found=false。
func (s *Store) GetReadingGoal(ctx context.Context, year int) (ReadingGoal, bool, error) {
	var goal ReadingGoal
	var updatedAt string
	err := s.db.QueryRowContext(ctx, `
		SELECT year, target_books, updated_at FROM reading_goals WHERE year = ?`, year).
		Scan(&goal.Year, &goal.TargetBooks, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ReadingGoal{}, false, nil
	}
	if err != nil {
		return ReadingGoal{}, false, fmt.Errorf("store: 读取年度目标失败: %w", err)
	}
	parsed, err := parseStoreTime(updatedAt)
	if err != nil {
		return ReadingGoal{}, false, err
	}
	goal.UpdatedAt = parsed
	return goal, true, nil
}

// PutReadingGoal 写入年度目标；targetBooks=0 表示清除目标（删除行）。
func (s *Store) PutReadingGoal(ctx context.Context, year int, targetBooks int64, now time.Time) (ReadingGoal, bool, error) {
	if targetBooks == 0 {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM reading_goals WHERE year = ?`, year); err != nil {
			return ReadingGoal{}, false, fmt.Errorf("store: 清除年度目标失败: %w", err)
		}
		return ReadingGoal{Year: year, TargetBooks: 0}, false, nil
	}
	nowValue := formatStoreTime(now)
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO reading_goals (year, target_books, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(year) DO UPDATE SET
			target_books = excluded.target_books,
			updated_at = excluded.updated_at`,
		year, targetBooks, nowValue); err != nil {
		return ReadingGoal{}, false, fmt.Errorf("store: 写入年度目标失败: %w", err)
	}
	goal, found, err := s.GetReadingGoal(ctx, year)
	if err != nil {
		return ReadingGoal{}, false, err
	}
	if !found {
		return ReadingGoal{}, false, errors.New("store: 年度目标写入后不可读")
	}
	return goal, true, nil
}

// FinishedBooksBetween 统计区间内有完成证据的不同书籍，独立于当前续读位置。
func (s *Store) FinishedBooksBetween(ctx context.Context, start, end time.Time) (int64, error) {
	var count int64
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT book_id) FROM reading_completions
		WHERE julianday(completed_at) >= julianday(?) AND julianday(completed_at) < julianday(?)`,
		formatStoreTime(start), formatStoreTime(end)).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("store: 统计年度完成书籍失败: %w", err)
	}
	return count, nil
}

// ReadingSessionProfileValid 供 HTTP 层复用 profile 白名单判断。
func ReadingSessionProfileValid(profile string) bool {
	return profile == ReadingProfileWeb || profile == ReadingProfileMobile
}
