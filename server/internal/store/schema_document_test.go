package store

import (
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func TestDocumentMigrationPreservesLibraryAndReadingData(t *testing.T) {
	legacy := rawTestDB(t, filepath.Join(t.TempDir(), "iread.db"))
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, file := range files {
		if file >= "migrations/0015" {
			continue
		}
		data, err := fs.ReadFile(migrationFiles, file)
		if err != nil {
			t.Fatal(err)
		}
		before[file] = &fstest.MapFile{Data: data}
	}
	if err := migrateFS(t.Context(), legacy, before); err != nil {
		t.Fatal(err)
	}
	type indexColumn struct {
		name      string
		desc      bool
		collation string
	}
	indexColumns := func(index string) []indexColumn {
		t.Helper()
		rows, err := legacy.Query(`SELECT name, "desc", coll FROM pragma_index_xinfo(?) WHERE "key" = 1 ORDER BY seqno`, index)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var columns []indexColumn
		for rows.Next() {
			var column indexColumn
			if err := rows.Scan(&column.name, &column.desc, &column.collation); err != nil {
				t.Fatal(err)
			}
			columns = append(columns, column)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		if len(columns) == 0 {
			t.Fatalf("missing index keys for %s", index)
		}
		return columns
	}
	legacyIndexes := make(map[string][]indexColumn)
	for _, index := range []string{
		"idx_books_created_id", "idx_books_updated_id", "idx_books_title_nocase_id",
		"idx_books_format_created_id", "idx_books_status_created_id",
	} {
		legacyIndexes[index] = indexColumns(index)
	}
	book, version := strings.Repeat("a", 32), strings.Repeat("b", 64)
	shelf := strings.Repeat("c", 32)
	insertBook(t, legacy, book)
	mustExec(t, legacy, `UPDATE books SET display_title_user_set=1, index_version=3, status='ready' WHERE id=?`, book)
	mustExec(t, legacy, `INSERT INTO book_files VALUES (?, '旧书.epub', 'epub', 'application/epub+zip', ?, 2048, 'old.epub', ?)`, book, version, testTimestamp)
	mustExec(t, legacy, `INSERT INTO book_metadata (book_id, extraction_status, updated_at) VALUES (?, 'ok', ?)`, book, testTimestamp)
	mustExec(t, legacy, `INSERT INTO collections (collection_id, name, created_at, updated_at) VALUES (?, '旧书架', ?, ?)`, shelf, testTimestamp, testTimestamp)
	mustExec(t, legacy, `INSERT INTO collection_books (collection_id, book_id, added_at) VALUES (?, ?, ?)`, shelf, book, testTimestamp)
	mustExec(t, legacy, `INSERT INTO reading_progress (book_id, file_version, format, locator_type, locator_payload, progress_percent, client_mutation_id, revision, updated_at) VALUES (?, ?, 'epub', 'epub-cfi', '{}', 35, 'previous-progress', 2, ?)`, book, version, testTimestamp)
	mustExec(t, legacy, `INSERT INTO reading_annotations (book_id, file_version, anchor_key, locator_type, locator_payload, rects, quote, highlighted, saved, note) VALUES (?, ?, 'anchor', 'epub-cfi', '{}', '[]', '选区', 1, 1, '旧笔记')`, book, version)
	mustExec(t, legacy, `INSERT INTO app_settings ("group", schema_version, value, revision, updated_at) VALUES ('appearance', 1, '{"themeMode":"dark"}', 2, ?)`, testTimestamp)
	if err := migrateFS(t.Context(), legacy, migrationFiles); err != nil {
		t.Fatal(err)
	}
	var legacyOrder int
	if err := legacy.QueryRow("SELECT count(*) FROM reading_entry_order WHERE created_at IS NULL AND annotation_id IS NOT NULL").Scan(&legacyOrder); err != nil || legacyOrder != 1 {
		t.Fatalf("旧书摘顺序未保留 %d, err=%v", legacyOrder, err)
	}
	var titleFlag int
	var sourceHash string
	if err := legacy.QueryRow(`SELECT display_title_user_set, sha256 FROM books JOIN book_files ON books.id=book_id WHERE books.id=? AND index_version=3`, book).Scan(&titleFlag, &sourceHash); err != nil || titleFlag != 1 || sourceHash != version {
		t.Fatalf("original identity and manual title = %d/%s, err=%v", titleFlag, sourceHash, err)
	}
	for _, table := range []string{"book_metadata", "collection_books", "reading_progress", "reading_annotations", "app_settings"} {
		if countRows(t, legacy, table) != 1 {
			t.Fatalf("existing row missing from %s", table)
		}
	}
	for index, want := range legacyIndexes {
		if got := indexColumns(index); !slices.Equal(got, want) {
			t.Errorf("index %s keys = %+v, want %+v", index, got, want)
		}
	}
	mustExec(t, legacy, `DELETE FROM reading_annotations WHERE book_id=?`, book)
	var note string
	if err := legacy.QueryRow(`SELECT note FROM reading_annotations WHERE book_id=? AND highlighted=0 AND saved=0`, book).Scan(&note); err != nil || note != "旧笔记" {
		t.Fatalf("restored note trigger = %q, err=%v", note, err)
	}
	document := strings.Repeat("d", 32)
	mustExec(t, legacy, `INSERT INTO books (id, display_title, format, status, created_at, updated_at) VALUES (?, '新文档', 'md', 'ready', ?, ?)`, document, testTimestamp, testTimestamp)
	mustExec(t, legacy, `INSERT INTO book_files VALUES (?, '新文档.markdown', 'markdown', 'text/markdown', ?, 128, 'new.markdown', ?)`, document, strings.Repeat("e", 64), testTimestamp)
	expectExecError(t, legacy, `INSERT INTO collection_books (collection_id, book_id, added_at) VALUES (?, ?, ?)`, shelf, strings.Repeat("f", 32), testTimestamp)
	mustExec(t, legacy, `DELETE FROM books WHERE id=?`, book)
	for _, table := range []string{"book_metadata", "collection_books", "reading_progress", "reading_annotations", "reading_entry_order"} {
		if countRows(t, legacy, table) != 0 {
			t.Fatalf("deleting old book did not cascade to %s", table)
		}
	}
	var integrity string
	if err := legacy.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("integrity check = %q, err=%v", integrity, err)
	}
}
