package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

// readingTestBook 插入书籍、原件与元数据，供书架/统计用例构造真实联表数据。
type readingTestBook struct {
	ID          string
	Title       string
	Authors     string
	Series      sql.NullString
	SeriesIndex sql.NullFloat64
	PageCount   sql.NullInt64
	ByteSize    int64
	CreatedAt   string
	CoverID     sql.NullString
}

func insertReadingTestBook(t *testing.T, db *sql.DB, book readingTestBook) {
	t.Helper()
	insertBook(t, db, book.ID)
	mustExec(t, db, `UPDATE books SET display_title = ?, created_at = ? WHERE id = ?`,
		book.Title, book.CreatedAt, book.ID)
	mustExec(t, db, `
		INSERT INTO book_files (
			book_id, original_file_name, extension, media_type, sha256, byte_size,
			storage_rel_path, created_at
		) VALUES (?, ?, 'epub', 'application/epub+zip', ?, ?, ?, ?)`,
		book.ID, book.Title+".epub", strings.Repeat("a", 63)+book.ID[:1], book.ByteSize,
		"books/"+book.ID+".epub", book.CreatedAt)
	authors := book.Authors
	if authors == "" {
		authors = "[]"
	}
	mustExec(t, db, `
		INSERT INTO book_metadata (
			book_id, title, authors_json, series, series_index, page_count,
			cover_resource_id, extraction_status, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?)`,
		book.ID, book.Title, authors, book.Series, book.SeriesIndex, book.PageCount,
		book.CoverID, book.CreatedAt)
}

func putTestProgress(t *testing.T, database *Store, bookID string, percent float64, updatedAt time.Time) {
	t.Helper()
	previousClock := database.now
	database.now = func() time.Time { return updatedAt }
	defer func() { database.now = previousClock }()
	_, _, err := database.PutReadingProgress(context.Background(), PutReadingProgressParams{
		BookID:           bookID,
		FileVersion:      strings.Repeat("a", 63) + bookID[:1],
		Format:           ReaderFormatEPUB,
		LocatorType:      "epub-cfi",
		LocatorPayload:   json.RawMessage(`{"spineIndex":1}`),
		ProgressPercent:  percent,
		BaseRevision:     0,
		ClientMutationID: "mutation-" + bookID,
	})
	if err != nil {
		t.Fatalf("写入进度失败: %v", err)
	}
}

func TestReadingSessionValidationAndPersistence(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	bookID := strings.Repeat("1", 32)
	insertBook(t, database.db, bookID)

	started := time.Date(2026, 11, 10, 9, 0, 0, 0, time.UTC)
	params := CreateReadingSessionParams{
		SessionID:       strings.Repeat("a", 32),
		BookID:          bookID,
		Profile:         ReadingProfileWeb,
		StartedAt:       started,
		EndedAt:         started.Add(10 * time.Minute),
		DurationSeconds: 600,
		PagesDelta:      5,
		Now:             started.Add(10 * time.Minute),
	}
	session, err := database.CreateReadingSession(ctx, params)
	if err != nil {
		t.Fatalf("CreateReadingSession() error = %v", err)
	}
	if session.DurationSeconds != 600 || session.Profile != ReadingProfileWeb || session.PagesDelta != 5 {
		t.Fatalf("session = %+v", session)
	}

	// 未知书籍
	unknown := params
	unknown.SessionID = strings.Repeat("b", 32)
	unknown.BookID = strings.Repeat("9", 32)
	if _, err := database.CreateReadingSession(ctx, unknown); !errors.Is(err, ErrBookNotFound) {
		t.Fatalf("未知书籍 error = %v，期望 ErrBookNotFound", err)
	}
	// 时长边界
	bad := params
	bad.SessionID = strings.Repeat("c", 32)
	bad.DurationSeconds = MaxReadingSessionSeconds + 1
	if _, err := database.CreateReadingSession(ctx, bad); !errors.Is(err, ErrReadingSessionInvalid) {
		t.Fatalf("超长时长 error = %v", err)
	}
	bad.DurationSeconds = -1
	if _, err := database.CreateReadingSession(ctx, bad); !errors.Is(err, ErrReadingSessionInvalid) {
		t.Fatalf("负数时长 error = %v", err)
	}
	// ended <= started
	bad = params
	bad.SessionID = strings.Repeat("d", 32)
	bad.EndedAt = bad.StartedAt
	if _, err := database.CreateReadingSession(ctx, bad); !errors.Is(err, ErrReadingSessionInvalid) {
		t.Fatalf("ended==started error = %v", err)
	}
	// profile 白名单
	bad = params
	bad.SessionID = strings.Repeat("e", 32)
	bad.Profile = "tablet"
	if _, err := database.CreateReadingSession(ctx, bad); !errors.Is(err, ErrReadingSessionInvalid) {
		t.Fatalf("非法 profile error = %v", err)
	}
	// ID 必须是 32 位 hex
	bad = params
	bad.SessionID = "not-a-session-id"
	if _, err := database.CreateReadingSession(ctx, bad); !errors.Is(err, ErrReadingSessionInvalid) {
		t.Fatalf("非法 ID error = %v", err)
	}

	sessions, err := database.ListReadingSessions(ctx, started.Add(-time.Hour), started.Add(time.Hour))
	if err != nil || len(sessions) != 1 {
		t.Fatalf("ListReadingSessions() = %d, %v", len(sessions), err)
	}
}

func TestReadingStatsAggregationStreakAndRange(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	books := []string{strings.Repeat("1", 32), strings.Repeat("2", 32)}
	for index, bookID := range books {
		insertReadingTestBook(t, database.db, readingTestBook{
			ID:        bookID,
			Title:     fmt.Sprintf("书 %d", index+1),
			Authors:   `["作者"]`,
			ByteSize:  100,
			CreatedAt: formatStoreTime(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)),
		})
	}
	// 本地 2026-11-10、11-11、11-12 有阅读，11-14（今天）也读；11-13 缺失。
	nowLocal := time.Date(2026, 11, 14, 20, 0, 0, 0, loc)
	sessions := []struct {
		id     string
		bookID string
		start  time.Time
		secs   int64
	}{
		{strings.Repeat("a", 32), books[0], time.Date(2026, 11, 10, 9, 0, 0, 0, loc), 600},
		{strings.Repeat("b", 32), books[0], time.Date(2026, 11, 11, 9, 0, 0, 0, loc), 300},
		{strings.Repeat("c", 32), books[1], time.Date(2026, 11, 12, 9, 0, 0, 0, loc), 900},
		{strings.Repeat("d", 32), books[1], time.Date(2026, 11, 14, 9, 0, 0, 0, loc), 1200},
	}
	for _, item := range sessions {
		if _, err := database.CreateReadingSession(ctx, CreateReadingSessionParams{
			SessionID:       item.id,
			BookID:          item.bookID,
			Profile:         ReadingProfileMobile,
			StartedAt:       item.start.UTC(),
			EndedAt:         item.start.Add(20 * time.Minute).UTC(),
			DurationSeconds: item.secs,
			Now:             item.start.UTC(),
		}); err != nil {
			t.Fatalf("写入会话失败: %v", err)
		}
	}

	// 本周（周一起点）只有 11-14 的会话；连续天数跨区间。
	weekStart := readingWeekStart(nowLocal)
	stats, err := database.ReadingStats(ctx, weekStart.UTC(), nowLocal.UTC(), nowLocal, loc)
	if err != nil {
		t.Fatalf("ReadingStats() error = %v", err)
	}
	// 本周从周一 11-09 开始，包含 11-10/11/12/14 四天会话。
	if stats.TotalSeconds != 3000 {
		t.Fatalf("totalSeconds = %d，期望 3000", stats.TotalSeconds)
	}
	if stats.ReadingDays != 4 || len(stats.ByDay) != 4 || stats.ByDay[3].Date != "2026-11-14" {
		t.Fatalf("byDay = %+v readingDays=%d", stats.ByDay, stats.ReadingDays)
	}
	if len(stats.RecentReadingDays) != 4 ||
		stats.RecentReadingDays[0] != (ReadingDayTotal{Date: "2026-11-10", Seconds: 600}) ||
		stats.RecentReadingDays[1] != (ReadingDayTotal{Date: "2026-11-11", Seconds: 300}) ||
		stats.RecentReadingDays[2] != (ReadingDayTotal{Date: "2026-11-12", Seconds: 900}) ||
		stats.RecentReadingDays[3] != (ReadingDayTotal{Date: "2026-11-14", Seconds: 1200}) {
		t.Fatalf("recentReadingDays = %+v", stats.RecentReadingDays)
	}
	// 记录 11/10,11,12,14：当前连续 1 天（今天），最长 3 天。
	if stats.CurrentStreak != 1 || stats.LongestStreak != 3 {
		t.Fatalf("streak = %d/%d，期望 1/3", stats.CurrentStreak, stats.LongestStreak)
	}
	if len(stats.ByBook) != 2 || stats.ByBook[0].BookID != books[1] || stats.ByBook[0].Seconds != 2100 {
		t.Fatalf("byBook = %+v", stats.ByBook)
	}

	// 年度区间应包含全部会话。
	yearStart := time.Date(2026, 1, 1, 0, 0, 0, 0, loc)
	stats, err = database.ReadingStats(ctx, yearStart.UTC(), nowLocal.UTC(), nowLocal, loc)
	if err != nil {
		t.Fatal(err)
	}
	if stats.TotalSeconds != 3000 || stats.ReadingDays != 4 {
		t.Fatalf("year total/days = %d/%d，期望 3000/4", stats.TotalSeconds, stats.ReadingDays)
	}
	if len(stats.ByDay) != 4 {
		t.Fatalf("year byDay = %+v", stats.ByDay)
	}
	if len(stats.ByBook) != 2 || stats.ByBook[0].Seconds != 2100 {
		t.Fatalf("year byBook = %+v", stats.ByBook)
	}
}

// readingWeekStart 与 HTTP 层一致：周一 00:00。
func readingWeekStart(now time.Time) time.Time {
	year, month, day := now.Date()
	weekday := int(now.Weekday())
	if weekday == 0 {
		weekday = 7
	}
	return time.Date(year, month, day, 0, 0, 0, 0, now.Location()).AddDate(0, 0, -(weekday - 1))
}

func TestReadingStatsStreakKeepsYesterday(t *testing.T) {
	loc := time.UTC
	now := time.Date(2026, 11, 14, 8, 0, 0, 0, loc)
	// 今天尚未阅读但昨天读过：当前连续不应清零。
	current, longest := streakCounts([]string{"2026-11-12", "2026-11-13"}, now)
	if current != 2 || longest != 2 {
		t.Fatalf("streak = %d/%d，期望 2/2", current, longest)
	}
	// 断档两天后当前为 0，最长保持历史值。
	current, longest = streakCounts([]string{"2026-11-01", "2026-11-02", "2026-11-03"}, now)
	if current != 0 || longest != 3 {
		t.Fatalf("streak = %d/%d，期望 0/3", current, longest)
	}
	if current, longest := streakCounts(nil, now); current != 0 || longest != 0 {
		t.Fatalf("空记录 streak = %d/%d", current, longest)
	}
}

func TestReadingGoalLifecycle(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	now := time.Date(2026, 11, 14, 8, 0, 0, 0, time.UTC)

	if _, found, err := database.GetReadingGoal(ctx, 2026); err != nil || found {
		t.Fatalf("初始目标 found=%v err=%v", found, err)
	}
	goal, found, err := database.PutReadingGoal(ctx, 2026, 24, now)
	if err != nil || !found {
		t.Fatalf("PutReadingGoal() found=%v err=%v", found, err)
	}
	if goal.TargetBooks != 24 {
		t.Fatalf("target = %d", goal.TargetBooks)
	}
	goal, found, err = database.PutReadingGoal(ctx, 2026, 30, now.Add(time.Hour))
	if err != nil || !found || goal.TargetBooks != 30 {
		t.Fatalf("更新目标 = %+v found=%v err=%v", goal, found, err)
	}
	if _, found, err := database.PutReadingGoal(ctx, 2026, 0, now); err != nil || found {
		t.Fatalf("清除目标 found=%v err=%v", found, err)
	}
	if _, found, _ := database.GetReadingGoal(ctx, 2026); found {
		t.Fatal("清除后仍读到目标")
	}
}

func TestReadingSeriesColumnsAndMigration(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	bookID := strings.Repeat("7", 32)
	insertBook(t, database.db, bookID)
	mustExec(t, database.db, `
		INSERT INTO book_metadata (book_id, series, series_index, extraction_status, updated_at)
		VALUES (?, '银河帝国', 2.5, 'ok', ?)`, bookID, testTimestamp)
	var series string
	var index float64
	if err := database.db.QueryRow(`SELECT series, series_index FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&series, &index); err != nil {
		t.Fatal(err)
	}
	if series != "银河帝国" || index != 2.5 {
		t.Fatalf("series = %q/%v", series, index)
	}
	expectExecError(t, database.db, `
		UPDATE book_metadata SET series_index = -1 WHERE book_id = ?`, bookID)
}

func TestShelfCountsAndScopes(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	now := time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)
	recent := formatStoreTime(now.AddDate(0, 0, -5))
	old := formatStoreTime(now.AddDate(0, 0, -90))

	// 在读：有进度、未完成；有封面、作者和系列。
	readingID := strings.Repeat("1", 32)
	insertReadingTestBook(t, database.db, readingTestBook{
		ID: readingID, Title: "在读", Authors: `["A"]`, ByteSize: 100 << 10,
		Series:    sql.NullString{String: "系列 A", Valid: true},
		CreatedAt: recent, CoverID: sql.NullString{String: "cover:1", Valid: true},
	})
	putTestProgress(t, database, readingID, 40, now)
	// 已读完：进度 100%。
	finishedID := strings.Repeat("2", 32)
	insertReadingTestBook(t, database.db, readingTestBook{
		ID: finishedID, Title: "读完", Authors: `["B"]`, ByteSize: 100 << 10,
		Series:    sql.NullString{String: "系列 A", Valid: true},
		CreatedAt: recent, CoverID: sql.NullString{String: "cover:1", Valid: true},
	})
	putTestProgress(t, database, finishedID, 100, now)
	// 未读 + 元数据缺失：无封面、无作者、无系列；页数未知但文件很小 → quick。
	unreadID := strings.Repeat("3", 32)
	insertReadingTestBook(t, database.db, readingTestBook{
		ID: unreadID, Title: "未读", Authors: "[]", ByteSize: 1 << 20, CreatedAt: old,
	})
	// 未读、页数 250 → quick；也有进度 0%。
	quickID := strings.Repeat("4", 32)
	insertReadingTestBook(t, database.db, readingTestBook{
		ID: quickID, Title: "快速", Authors: `["C"]`, ByteSize: 20 << 20,
		Series:    sql.NullString{String: "系列 B", Valid: true},
		PageCount: sql.NullInt64{Int64: 250, Valid: true},
		CreatedAt: old, CoverID: sql.NullString{String: "cover:1", Valid: true},
	})
	putTestProgress(t, database, quickID, 0, now)

	counts, err := database.ShelfCounts(ctx, now)
	if err != nil {
		t.Fatalf("ShelfCounts() error = %v", err)
	}
	want := ShelfCounts{Reading: 1, Unread: 2, Finished: 1, Recent: 2, Quick: 4, MetadataMissing: 1}
	if counts != want {
		t.Fatalf("ShelfCounts = %+v，期望 %+v", counts, want)
	}

	// 列表过滤与分页组合：scope=reading + q + sort=title。
	result, err := database.ListBooks(ctx, BookListQuery{
		Scope: ScopeReading, Query: "在读", Sort: "title", Limit: 10, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Books) != 1 || result.Books[0].BookID != readingID {
		t.Fatalf("scope=reading 结果 = %+v", result.Books)
	}
	result, err = database.ListBooks(ctx, BookListQuery{Scope: ScopeQuick, Limit: 10, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	// 页数 <=300 或页数未知且文件 <5MB 都属于快速读完；本例 4 本都满足。
	if len(result.Books) != 4 || result.Total != 4 {
		t.Fatalf("scope=quick 结果 = %+v total=%d", result.Books, result.Total)
	}
	result, err = database.ListBooks(ctx, BookListQuery{Scope: ScopeMetadataMissing, Limit: 10, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Books) != 1 || result.Books[0].BookID != unreadID {
		t.Fatalf("scope=metadata_missing 结果 = %+v", result.Books)
	}
	result, err = database.ListBooks(ctx, BookListQuery{Scope: ScopeRecent, Limit: 1, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 2 || !result.HasMore {
		t.Fatalf("scope=recent total=%d hasMore=%v", result.Total, result.HasMore)
	}
}

func TestCollectionsCRUDOrderAndIdempotency(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	now := time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)
	books := []string{strings.Repeat("1", 32), strings.Repeat("2", 32), strings.Repeat("3", 32)}
	for index, bookID := range books {
		insertReadingTestBook(t, database.db, readingTestBook{
			ID: bookID, Title: fmt.Sprintf("书 %d", index), Authors: `["A"]`,
			ByteSize: 100, CreatedAt: formatStoreTime(now),
		})
	}

	first, err := database.CreateCollection(ctx, CreateCollectionParams{
		CollectionID: strings.Repeat("c", 32), Name: " 科幻 ", SortOrder: 2, Now: now,
	})
	if err != nil {
		t.Fatalf("创建收藏失败: %v", err)
	}
	if first.Name != "科幻" || first.SortOrder != 2 || first.BookCount != 0 {
		t.Fatalf("collection = %+v", first)
	}
	second, err := database.CreateCollection(ctx, CreateCollectionParams{
		CollectionID: strings.Repeat("d", 32), Name: "待读", SortOrder: 1, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	list, err := database.ListCollections(ctx)
	if err != nil || len(list) != 2 {
		t.Fatalf("ListCollections() = %d, %v", len(list), err)
	}
	if list[0].CollectionID != second.CollectionID || list[1].CollectionID != first.CollectionID {
		t.Fatalf("收藏排序 = %+v", list)
	}

	// 批量 add 幂等：重复 add 不改变顺序。
	if _, err := database.UpdateCollectionBooks(ctx, first.CollectionID, CollectionBooksParams{
		Add: books[:2], Now: now,
	}); err != nil {
		t.Fatal(err)
	}
	ids, err := database.UpdateCollectionBooks(ctx, first.CollectionID, CollectionBooksParams{
		Add: books[:2], Now: now.Add(time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(ids, ",") != strings.Join(books[:2], ",") {
		t.Fatalf("重复 add 后 = %v", ids)
	}
	// order 调整 + remove。
	ids, err = database.UpdateCollectionBooks(ctx, first.CollectionID, CollectionBooksParams{
		Remove: []string{books[0]}, Order: []string{books[1]}, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 1 || ids[0] != books[1] {
		t.Fatalf("remove 后 = %v", ids)
	}
	// 书籍侧多对多：同一本书进两个收藏。
	if _, err := database.UpdateCollectionBooks(ctx, second.CollectionID, CollectionBooksParams{
		Add: []string{books[1]}, Now: now,
	}); err != nil {
		t.Fatal(err)
	}
	collections, err := database.BookCollections(ctx, books[1])
	if err != nil || len(collections) != 2 {
		t.Fatalf("BookCollections = %d, %v", len(collections), err)
	}
	// ReplaceBookCollections 幂等替换。
	if _, err := database.ReplaceBookCollections(ctx, books[1], []string{first.CollectionID}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ReplaceBookCollections(ctx, books[1], []string{first.CollectionID}, now); err != nil {
		t.Fatal(err)
	}
	collections, err = database.BookCollections(ctx, books[1])
	if err != nil || len(collections) != 1 {
		t.Fatalf("替换后 BookCollections = %d, %v", len(collections), err)
	}

	// 书籍过滤：collection + q + 分页。
	page, err := database.ListBooks(ctx, BookListQuery{
		CollectionID: first.CollectionID, Query: "书", Sort: "title", Limit: 10, Now: now,
	})
	if err != nil || len(page.Books) != 1 || page.Books[0].BookID != books[1] {
		t.Fatalf("collection 过滤 = %+v err=%v", page.Books, err)
	}

	// 未知书籍/收藏整体回滚。
	if _, err := database.UpdateCollectionBooks(ctx, first.CollectionID, CollectionBooksParams{
		Add: []string{strings.Repeat("f", 32)}, Now: now,
	}); !errors.Is(err, ErrBookNotFound) {
		t.Fatalf("未知书籍 error = %v", err)
	}
	if _, err := database.UpdateCollectionBooks(ctx, strings.Repeat("e", 32), CollectionBooksParams{
		Add: books[:1], Now: now,
	}); !errors.Is(err, ErrCollectionNotFound) {
		t.Fatalf("未知收藏 error = %v", err)
	}

	// 更新与删除。
	name := "新名字"
	updated, err := database.UpdateCollection(ctx, UpdateCollectionParams{
		CollectionID: first.CollectionID, Name: &name, SortOrder: int64PtrValue(0), Now: now,
	})
	if err != nil || updated.Name != "新名字" || updated.SortOrder != 0 {
		t.Fatalf("UpdateCollection = %+v err=%v", updated, err)
	}
	if err := database.DeleteCollection(ctx, first.CollectionID); err != nil {
		t.Fatal(err)
	}
	if _, err := database.GetCollection(ctx, first.CollectionID); !errors.Is(err, ErrCollectionNotFound) {
		t.Fatalf("删除后 error = %v", err)
	}
	// 书籍侧替换已把 books[1] 从第二收藏移出，删除第一收藏后不再有归属行。
	if got := countRows(t, database.db, "collection_books"); got != 0 {
		t.Fatalf("级联后 collection_books = %d，期望 0", got)
	}
	// 删除收藏不影响书籍本身。
	if got := countRows(t, database.db, "books"); got != 3 {
		t.Fatalf("删除收藏后 books = %d", got)
	}
}

func int64PtrValue(value int64) *int64 { return &value }

func TestCollectionNameValidation(t *testing.T) {
	for _, name := range []string{"", "   ", strings.Repeat("名", 101), "bad\x00name"} {
		if _, err := ValidateCollectionName(name); !errors.Is(err, ErrCollectionInvalid) {
			t.Fatalf("name %q 应被拒绝", name)
		}
	}
	if name, err := ValidateCollectionName(" 正常 "); err != nil || name != "正常" {
		t.Fatalf("合法名称 = %q err=%v", name, err)
	}
}

func TestSeriesAndAuthorsAggregation(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	now := formatStoreTime(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))
	entries := []struct {
		id      string
		authors string
		series  sql.NullString
	}{
		{strings.Repeat("1", 32), `["Alice","Bob"]`, sql.NullString{String: "银河帝国", Valid: true}},
		{strings.Repeat("2", 32), `["Alice"]`, sql.NullString{String: "银河帝国", Valid: true}},
		{strings.Repeat("3", 32), `[]`, sql.NullString{String: "  ", Valid: true}},
	}
	for index, entry := range entries {
		insertReadingTestBook(t, database.db, readingTestBook{
			ID: entry.id, Title: fmt.Sprintf("书 %d", index), Authors: entry.authors,
			Series: entry.series, ByteSize: 100, CreatedAt: now,
		})
	}
	series, err := database.ListSeries(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(series) != 1 || series[0].Name != "银河帝国" || series[0].Count != 2 {
		t.Fatalf("series = %+v", series)
	}
	authors, err := database.ListAuthors(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(authors) != 2 || authors[0].Name != "Alice" || authors[0].Count != 2 || authors[1].Count != 1 {
		t.Fatalf("authors = %+v", authors)
	}
	result, err := database.ListBooks(ctx, BookListQuery{Series: "银河帝国", Limit: 10, Now: time.Now()})
	if err != nil || len(result.Books) != 2 {
		t.Fatalf("series 过滤 = %+v err=%v", result.Books, err)
	}
}

func TestFinishedBooksBetweenUsesCompletionTime(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	bookID := strings.Repeat("1", 32)
	insertReadingTestBook(t, database.db, readingTestBook{
		ID: bookID, Title: "读完", Authors: `["A"]`, ByteSize: 100, CreatedAt: testTimestamp,
	})
	finishedAt := time.Date(2026, 3, 5, 10, 0, 0, 0, time.UTC)
	putTestProgress(t, database, bookID, 100, finishedAt)
	count, err := database.FinishedBooksBetween(ctx,
		time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || count != 1 {
		t.Fatalf("FinishedBooksBetween = %d err=%v", count, err)
	}
	count, err = database.FinishedBooksBetween(ctx,
		time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || count != 0 {
		t.Fatalf("区间外 FinishedBooksBetween = %d err=%v", count, err)
	}
}
