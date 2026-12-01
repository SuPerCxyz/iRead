package store

import (
	"context"
	"strings"
	"testing"
	"time"
)

// insertBookWithMetadata 登记书籍与元数据行；book_metadata 是补写目标表。
func insertBookWithMetadata(t *testing.T, database *Store, bookID string) {
	t.Helper()
	insertBook(t, database.db, bookID)
	mustExec(t, database.db, `
		INSERT INTO book_metadata (book_id, extraction_status, updated_at)
		VALUES (?, 'ok', ?)`, bookID, testTimestamp)
}

func TestFillBookMetadataOnlyFillsBlankFields(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	bookID := strings.Repeat("a", 32)
	insertBookWithMetadata(t, database, bookID)

	existingTitle := "已有标题"
	if _, err := database.db.Exec(`
		UPDATE book_metadata SET title = ?, authors_json = '["已有作者"]', updated_at = ? WHERE book_id = ?`,
		existingTitle, testTimestamp, bookID); err != nil {
		t.Fatal(err)
	}

	newTitle := "候选标题"
	newSubtitle := "候选副标题"
	newPublisher := "候选出版社"
	series := "候选系列"
	index := 2.0
	changed, err := database.FillBookMetadata(ctx, bookID, MetadataFields{
		Title:       &newTitle,
		Subtitle:    &newSubtitle,
		Publisher:   &newPublisher,
		Authors:     []string{"候选作者"},
		Series:      &series,
		SeriesIndex: &index,
	}, MetadataFillInfo{MetadataSource: "mock", FetchedAt: time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatalf("FillBookMetadata() error = %v", err)
	}
	if len(changed) == 0 {
		t.Fatal("应写入至少一个缺失字段")
	}

	var title, authorsJSON, subtitle, publisher, seriesValue, source string
	var seriesIndex float64
	var fetchedAt string
	if err := database.db.QueryRow(`
		SELECT title, COALESCE(authors_json,'[]'), subtitle, publisher, series, series_index,
			metadata_source, metadata_fetched_at
		FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&title, &authorsJSON, &subtitle, &publisher, &seriesValue, &seriesIndex, &source, &fetchedAt); err != nil {
		t.Fatal(err)
	}
	if title != existingTitle {
		t.Fatalf("已有 title 被覆盖: %q", title)
	}
	if authorsJSON != `["已有作者"]` {
		t.Fatalf("已有 authors 被覆盖: %s", authorsJSON)
	}
	if subtitle != newSubtitle || publisher != newPublisher || seriesValue != series || seriesIndex != index {
		t.Fatalf("缺失字段未补写: %q %q %q %v", subtitle, publisher, seriesValue, seriesIndex)
	}
	if source != "mock" || fetchedAt == "" {
		t.Fatalf("来源记录缺失: %q %q", source, fetchedAt)
	}
}

func TestFillBookMetadataRefreshesFetchedAtWithoutCandidates(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	bookID := strings.Repeat("b", 32)
	insertBookWithMetadata(t, database, bookID)
	fetchedAt := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	if _, err := database.FillBookMetadata(ctx, bookID, MetadataFields{}, MetadataFillInfo{FetchedAt: fetchedAt}); err != nil {
		t.Fatalf("FillBookMetadata() error = %v", err)
	}
	var stored string
	if err := database.db.QueryRow(`SELECT metadata_fetched_at FROM book_metadata WHERE book_id = ?`, bookID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored == "" {
		t.Fatal("无候选时也应记录抓取时间")
	}
}

func TestFillBookDisplayTitleRespectsUserSet(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	bookID := strings.Repeat("c", 32)
	insertBookWithMetadata(t, database, bookID)
	if _, err := database.db.Exec(`UPDATE books SET display_title = 'fallback' WHERE id = ?`, bookID); err != nil {
		t.Fatal(err)
	}
	updated, err := database.FillBookDisplayTitle(ctx, bookID, "正式书名")
	if err != nil || !updated {
		t.Fatalf("未改名时应更新: %v %v", updated, err)
	}
	if updated, err := database.FillBookDisplayTitle(ctx, bookID, "正式书名"); err != nil || updated {
		t.Fatalf("同一显示书名不应再次计入补全: %v %v", updated, err)
	}
	// 模拟用户 PATCH：直接置 display_title_user_set，避免测试额外构造原件行。
	if _, err := database.db.Exec(`UPDATE books SET display_title = '用户书名', display_title_user_set = 1 WHERE id = ?`, bookID); err != nil {
		t.Fatal(err)
	}
	updated, err = database.FillBookDisplayTitle(ctx, bookID, "另一个抓取名")
	if err != nil {
		t.Fatal(err)
	}
	if updated {
		t.Fatal("用户改名后不应再被覆盖")
	}
	var title string
	if err := database.db.QueryRow(`SELECT display_title FROM books WHERE id = ?`, bookID).Scan(&title); err != nil {
		t.Fatal(err)
	}
	if title != "用户书名" {
		t.Fatalf("display_title = %q", title)
	}
}

func TestMetadataCacheRoundTripAndPrune(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	fetchedAt := time.Now().UTC()
	if err := database.PutMetadataCache(ctx, "title=dune", "google", `[{"title":"Dune"}]`, fetchedAt); err != nil {
		t.Fatal(err)
	}
	entry, ok, err := database.GetMetadataCache(ctx, "title=dune", "google", time.Hour)
	if err != nil || !ok {
		t.Fatalf("缓存命中 = %v err=%v", ok, err)
	}
	if entry.ResponseJSON != `[{"title":"Dune"}]` || entry.Source != "google" {
		t.Fatalf("缓存 = %+v", entry)
	}
	// 覆盖写入同一键不产生重复行。
	if err := database.PutMetadataCache(ctx, "title=dune", "google", `[{"title":"Dune 2"}]`, fetchedAt); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, database.db, "metadata_cache"); got != 1 {
		t.Fatalf("缓存行数 = %d", got)
	}
	// 过期后按未命中处理。
	if _, ok, err := database.GetMetadataCache(ctx, "title=dune", "google", time.Nanosecond); err != nil || ok {
		t.Fatalf("过期缓存不应命中: ok=%v err=%v", ok, err)
	}
	// Prune 只删除超过保留期的行。
	if _, err := database.PruneMetadataCache(ctx, time.Hour); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, database.db, "metadata_cache"); got != 1 {
		t.Fatalf("未过期缓存不应被删除: %d", got)
	}
	if _, err := database.PruneMetadataCache(ctx, time.Nanosecond); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, database.db, "metadata_cache"); got != 0 {
		t.Fatalf("过期缓存应被删除: %d", got)
	}
}

func TestMetadataProviderCRUD(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	authHeader := "Authorization"
	authValue := "Bearer token"
	provider, err := database.CreateMetadataProvider(ctx, MetadataProviderParams{
		ID: strings.Repeat("d", 32), Name: "custom", BaseURL: "https://example.com/api",
		AuthHeader: &authHeader, AuthValue: &authValue, Enabled: true, Priority: 5,
	})
	if err != nil {
		t.Fatalf("CreateMetadataProvider() error = %v", err)
	}
	if provider.AuthValue == nil || *provider.AuthValue != authValue {
		t.Fatalf("authValue 应可被服务端读取: %+v", provider)
	}
	if _, err := database.CreateMetadataProvider(ctx, MetadataProviderParams{
		ID: strings.Repeat("e", 32), Name: "custom", BaseURL: "https://example.com",
	}); err != ErrMetadataProviderNameTaken {
		t.Fatalf("重名应返回 ErrMetadataProviderNameTaken，得到 %v", err)
	}
	providers, err := database.ListMetadataProviders(ctx, true)
	if err != nil || len(providers) != 1 {
		t.Fatalf("List = %+v err=%v", providers, err)
	}
	if _, err := database.UpdateMetadataProvider(ctx, provider.ID, MetadataProviderParams{
		Name: "renamed", BaseURL: "https://example.com/api", Enabled: false, Priority: 9,
	}); err != nil {
		t.Fatal(err)
	}
	disabled, err := database.ListMetadataProviders(ctx, true)
	if err != nil || len(disabled) != 0 {
		t.Fatalf("禁用后不应出现在 enabledOnly 列表: %+v", disabled)
	}
	if err := database.DeleteMetadataProvider(ctx, provider.ID); err != nil {
		t.Fatal(err)
	}
	if err := database.DeleteMetadataProvider(ctx, provider.ID); err != ErrMetadataProviderNotFound {
		t.Fatalf("重复删除应返回 ErrMetadataProviderNotFound，得到 %v", err)
	}
}

func TestMetadataFieldPriorityRoundTrip(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	priority, err := database.GetMetadataFieldPriority(ctx)
	if err != nil || len(priority) != 0 {
		t.Fatalf("初始优先级 = %+v err=%v", priority, err)
	}
	if err := database.PutMetadataFieldPriority(ctx, map[string][]string{
		"title": {"openlibrary", "google"},
	}); err != nil {
		t.Fatal(err)
	}
	priority, err = database.GetMetadataFieldPriority(ctx)
	if err != nil || len(priority["title"]) != 2 || priority["title"][0] != "openlibrary" {
		t.Fatalf("优先级 = %+v err=%v", priority, err)
	}
}

func TestReindexKeepsFilledFieldsWhenExtractionMissesThem(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	ctx := context.Background()
	bookID := strings.Repeat("f", 32)
	insertBookWithMetadata(t, database, bookID)
	// 先用在线元数据补全 subtitle/publisher/series。
	subtitle := "在线副标题"
	publisher := "在线出版社"
	series := "在线系列"
	if _, err := database.FillBookMetadata(ctx, bookID, MetadataFields{
		Subtitle: &subtitle, Publisher: &publisher, Series: &series,
	}, MetadataFillInfo{MetadataSource: "mock", FetchedAt: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}

	// 模拟重索引：新任务成功但未提取这些可选字段。
	mustExec(t, database.db, `UPDATE books SET status = 'indexing', index_version = 1 WHERE id = ?`, bookID)
	mustExec(t, database.db, `
		INSERT INTO background_tasks (
			id, kind, book_id, state, attempt, revision, progress_phase, progress_completed,
			progress_total, error_retryable, cancellation_requested, created_at, updated_at, started_at, lease_until
		) VALUES (?, 'book.index', ?, 'running', 1, 1, 'queued', 0, NULL, 0, 0, ?, ?, ?, ?)`,
		strings.Repeat("1", 32), bookID, testTimestamp, testTimestamp, testTimestamp, "2099-01-01T00:00:00.000000000Z")
	title := "提取标题"
	if _, err := database.FinalizeBookIndexTask(ctx, strings.Repeat("1", 32), BookIndexData{
		Title: &title, ExtractionStatus: "ok",
	}); err != nil {
		t.Fatalf("FinalizeBookIndexTask() error = %v", err)
	}

	var gotSubtitle, gotPublisher, gotSeries string
	if err := database.db.QueryRow(`
		SELECT subtitle, publisher, series FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&gotSubtitle, &gotPublisher, &gotSeries); err != nil {
		t.Fatal(err)
	}
	if gotSubtitle != subtitle || gotPublisher != publisher || gotSeries != series {
		t.Fatalf("重索引清空了在线补写字段: %q %q %q", gotSubtitle, gotPublisher, gotSeries)
	}
}
