package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

// TestShelfMigrationUpgradesStageSixDatabase 模拟已应用 0001–0005 的旧库，
// 验证 0006 只新增表/列，既有书库与阅读器数据保持不变。
func TestShelfMigrationUpgradesStageSixDatabase(t *testing.T) {
	dir := t.TempDir()
	databasePath := filepath.Join(dir, "iread.db")
	legacy := rawTestDB(t, databasePath)
	ctx := context.Background()

	files := fstest.MapFS{}
	for _, name := range []string{
		"0001_init.sql", "0002_auth.sql", "0003_library.sql", "0004_reader.sql",
		"0005_upload_error_reason.sql",
	} {
		raw, err := migrationFiles.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatalf("读取迁移 %s 失败: %v", name, err)
		}
		files["migrations/"+name] = &fstest.MapFile{Data: raw}
	}
	if err := migrateFS(ctx, legacy, files); err != nil {
		t.Fatalf("应用 0001–0005 失败: %v", err)
	}
	bookID := strings.Repeat("a", 32)
	insertBook(t, legacy, bookID)
	mustExec(t, legacy, `
		INSERT INTO book_metadata (book_id, title, extraction_status, updated_at)
		VALUES (?, '旧书', 'ok', ?)`, bookID, testTimestamp)
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}

	database := openTestStore(t, dir)
	for _, table := range []string{"reading_sessions", "collections", "collection_books", "smart_scopes", "reading_goals"} {
		if !tableExists(t, database.db, table) {
			t.Fatalf("升级后缺少表 %s", table)
		}
	}
	for _, index := range []string{
		"idx_reading_sessions_started",
		"idx_reading_sessions_book_started",
		"idx_collections_sort_order",
		"idx_collection_books_book",
		"idx_book_metadata_series",
	} {
		if !indexExists(t, database.db, index) {
			t.Fatalf("升级后缺少索引 %s", index)
		}
	}
	// 既有行保留，且新列默认为 NULL。
	var title string
	var series *string
	if err := database.db.QueryRow(`SELECT title, series FROM book_metadata WHERE book_id = ?`, bookID).
		Scan(&title, &series); err != nil {
		t.Fatalf("升级后读取元数据失败: %v", err)
	}
	if title != "旧书" || series != nil {
		t.Fatalf("升级后元数据 = %q/%v", title, series)
	}
	if err := database.Check(ctx); err != nil {
		t.Fatalf("升级后 Check() error = %v", err)
	}
}

// TestShelfSchemaConstraints 验证 0005→0006 的枚举、数值边界与唯一约束。
func TestShelfSchemaConstraints(t *testing.T) {
	database := openTestStore(t, t.TempDir())
	db := database.db
	bookID := strings.Repeat("1", 32)
	insertBook(t, db, bookID)

	insertSession := `
		INSERT INTO reading_sessions (
			session_id, book_id, profile, started_at, ended_at, duration_seconds, pages_delta, created_at
		) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
	mustExec(t, db, insertSession, strings.Repeat("a", 32), bookID, "web",
		testTimestamp, testTimestamp, 60, testTimestamp)
	// 时长上限 1800 与下限 0。
	mustExec(t, db, insertSession, strings.Repeat("b", 32), bookID, "mobile",
		testTimestamp, testTimestamp, 1800, testTimestamp)
	mustExec(t, db, insertSession, strings.Repeat("c", 32), bookID, "web",
		testTimestamp, testTimestamp, 0, testTimestamp)
	// 非法枚举/越界/未知书籍。
	expectExecError(t, db, insertSession, strings.Repeat("d", 32), bookID, "tablet",
		testTimestamp, testTimestamp, 60, testTimestamp)
	expectExecError(t, db, insertSession, strings.Repeat("e", 32), bookID, "web",
		testTimestamp, testTimestamp, 1801, testTimestamp)
	expectExecError(t, db, insertSession, strings.Repeat("f", 32), bookID, "web",
		testTimestamp, testTimestamp, -1, testTimestamp)
	expectExecError(t, db, insertSession, strings.Repeat("g", 32), strings.Repeat("2", 32), "web",
		testTimestamp, testTimestamp, 60, testTimestamp)
	expectExecError(t, db, insertSession, "bad", bookID, "web",
		testTimestamp, testTimestamp, 60, testTimestamp)

	// 收藏名称长度 1–100、整数排序；级联删除。
	insertCollection := `
		INSERT INTO collections (collection_id, name, sort_order, created_at, updated_at)
		VALUES (?, ?, 0, ?, ?)`
	mustExec(t, db, insertCollection, strings.Repeat("c", 32), "科幻", testTimestamp, testTimestamp)
	expectExecError(t, db, insertCollection, strings.Repeat("d", 32), "", testTimestamp, testTimestamp)
	expectExecError(t, db, insertCollection, strings.Repeat("e", 32), strings.Repeat("名", 101), testTimestamp, testTimestamp)

	// collection_books 主键去重且级联。
	mustExec(t, db, `
		INSERT INTO collection_books (collection_id, book_id, position, added_at)
		VALUES (?, ?, 0, ?)`, strings.Repeat("c", 32), bookID, testTimestamp)
	expectExecError(t, db, `
		INSERT INTO collection_books (collection_id, book_id, position, added_at)
		VALUES (?, ?, 1, ?)`, strings.Repeat("c", 32), bookID, testTimestamp)
	mustExec(t, db, `DELETE FROM books WHERE id = ?`, bookID)
	if got := countRows(t, db, "collection_books"); got != 0 {
		t.Fatalf("删除书籍后 collection_books = %d，期望级联删除", got)
	}
	if got := countRows(t, db, "reading_sessions"); got != 0 {
		t.Fatalf("删除书籍后 reading_sessions = %d，期望级联删除全部", got)
	}
	mustExec(t, db, `DELETE FROM collections WHERE collection_id = ?`, strings.Repeat("c", 32))

	// 年度目标范围与主键。
	mustExec(t, db, `INSERT INTO reading_goals (year, target_books, updated_at) VALUES (2026, 0, ?)`, testTimestamp)
	expectExecError(t, db, `INSERT INTO reading_goals (year, target_books, updated_at) VALUES (2026, 1, ?)`, testTimestamp)
	expectExecError(t, db, `INSERT INTO reading_goals (year, target_books, updated_at) VALUES (1969, 1, ?)`, testTimestamp)
	expectExecError(t, db, `INSERT INTO reading_goals (year, target_books, updated_at) VALUES (2027, -1, ?)`, testTimestamp)
	expectExecError(t, db, `INSERT INTO reading_goals (year, target_books, updated_at) VALUES (2028, 100001, ?)`, testTimestamp)

	// smart_scopes 为本期预留表：仅保证结构可写。
	mustExec(t, db, `
		INSERT INTO smart_scopes (scope_id, name, rule_json, sort_order, created_at, updated_at)
		VALUES ('custom-1', '自定义', '{"rules":[]}', 0, ?, ?)`, testTimestamp, testTimestamp)
}
