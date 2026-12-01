package store

import (
	"encoding/json"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestReadingCompletionLegacyAndCrossYear(t *testing.T) {
	path := filepath.Join(t.TempDir(), "iread.db")
	before := rawTestDB(t, path)
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	legacy := fstest.MapFS{}
	for _, file := range files {
		if file >= "migrations/0013" {
			continue
		}
		data, err := fs.ReadFile(migrationFiles, file)
		if err != nil {
			t.Fatal(err)
		}
		legacy[file] = &fstest.MapFile{Data: data}
	}
	if err := migrateFS(t.Context(), before, legacy); err != nil {
		t.Fatal(err)
	}
	book, untouched := strings.Repeat("a", 32), strings.Repeat("c", 32)
	version := strings.Repeat("b", 64)
	insertBook(t, before, book)
	insertBook(t, before, untouched)
	const oldPosition = `{"cfi":"epubcfi(/6/4!/6/1:49)"}`
	mustExec(t, before, `INSERT INTO book_files (book_id, original_file_name, extension, media_type, sha256, byte_size,
		storage_rel_path, created_at) VALUES (?, 'old.epub', 'epub', 'application/epub+zip', ?, 100, 'old.epub', ?)`, book, version, testTimestamp)
	mustExec(t, before, `INSERT INTO reading_progress (book_id,file_version,format,locator_type,locator_payload,progress_percent,
		client_mutation_id,revision,updated_at) VALUES (?,?,'epub','epub-cfi',?,100,'legacy-location',1,?)`, book, version, oldPosition, testTimestamp)
	if err := before.Close(); err != nil {
		t.Fatal(err)
	}
	database, err := Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if got := countRows(t, database.db, "reading_completions"); got != 1 {
		t.Fatalf("only real existing completed progress is migrated: %d", got)
	}
	var source string
	if err := database.db.QueryRow(`SELECT source FROM reading_completions WHERE book_id = ?`, book).Scan(&source); err != nil || source != "legacy" {
		t.Fatalf("old activity must be marked approximate: %q %v", source, err)
	}
	if len(files) != migrationCount(t, database.db) || countRows(t, database.db, "reading_sessions") != 0 {
		t.Fatal("upgrade must be complete and not invent reading sessions")
	}
	database.now = func() time.Time { return time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC) }
	countYear := func(year int, expected int64) {
		t.Helper()
		start := time.Date(year, 1, 1, 0, 0, 0, 0, time.FixedZone("fixture", 8*3600)).UTC()
		count, err := database.FinishedBooksBetween(t.Context(), start, start.AddDate(1, 0, 0))
		if err != nil || count != expected {
			t.Fatalf("annual distinct count %d: %d want %d, %v", year, count, expected, err)
		}
	}
	save := func(id string, revision, cycle int64, position string, percent float64, restart bool) ReadingProgress {
		t.Helper()
		result, _, err := database.PutReadingProgress(t.Context(), PutReadingProgressParams{
			BookID: book, FileVersion: version, Format: "epub", LocatorType: "epub-cfi", LocatorPayload: json.RawMessage(position),
			ProgressPercent: percent, BaseRevision: revision, RestartRevision: cycle, ClientMutationID: id, Restart: restart,
		})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	const first = `{"cfi":"epubcfi(/6/2!/4/1:0)"}`
	save("same-end-new-year", 1, 0, oldPosition, 100, false)
	countYear(2026, 1)
	countYear(2027, 0)
	start := save("opened-first-chapter", 2, 0, first, 0, true)
	countYear(2026, 1)
	countYear(2027, 0)
	if start.RestartRevision != 3 || string(start.LocatorPayload) != first {
		t.Fatalf("real restart position: %+v", start)
	}
	save("finished-again", 3, 3, oldPosition, 100, false)
	if _, err := database.SetManualBookCompletion(t.Context(), book, true); err != nil {
		t.Fatal(err)
	}
	countYear(2026, 1)
	countYear(2027, 1)
	if got := countRows(t, database.db, "reading_completions"); got != 3 {
		t.Fatalf("both natural and manual event evidence is retained independently: %d", got)
	}
}

func TestReadingRestartSinglePageRepeatedProgressStaysReading(t *testing.T) {
	database, err := Open(t.Context(), filepath.Join(t.TempDir(), "iread.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	book, version := strings.Repeat("a", 32), strings.Repeat("b", 64)
	insertBook(t, database.db, book)
	mustExec(t, database.db, `UPDATE books SET format='pdf' WHERE id=?`, book)
	mustExec(t, database.db, `INSERT INTO book_files (book_id, original_file_name, extension, media_type, sha256, byte_size,
		storage_rel_path, created_at) VALUES (?, 'one.pdf', 'pdf', 'application/pdf', ?, 100, 'one.pdf', ?)`, book, version, testTimestamp)
	mustExec(t, database.db, `INSERT INTO book_metadata(book_id,page_count,extraction_status,updated_at) VALUES(?,1,'ok',?)`, book, testTimestamp)
	input := PutReadingProgressParams{BookID: book, FileVersion: version, Format: "pdf", LocatorType: "pdf-page",
		LocatorPayload: json.RawMessage(`{"locatorVersion":1,"page":1,"pageOffset":0}`), ClientMutationID: "legacy-first-reading"}
	if _, _, err := database.PutReadingProgress(t.Context(), input); err != nil {
		t.Fatal(err)
	}
	input.BaseRevision, input.Restart, input.ClientMutationID = 1, true, "restart-real-head"
	if _, _, err := database.PutReadingProgress(t.Context(), input); err != nil {
		t.Fatal(err)
	}
	input.BaseRevision, input.Restart, input.RestartRevision, input.ClientMutationID = 2, false, 2, "immediately-exit"
	if result, _, err := database.PutReadingProgress(t.Context(), input); err != nil || result.Revision != 3 {
		t.Fatalf("same position repeated with new revision: %+v %v", result, err)
	}
	scope := func(key string, expected int64) {
		t.Helper()
		count, err := database.CountScope(t.Context(), key, time.Now())
		if err != nil || count != expected {
			t.Fatalf("smart shelf %s: got %d want %d, %v", key, count, expected, err)
		}
	}
	scope(ScopeReading, 1)
	scope(ScopeFinished, 0)
	if got := countRows(t, database.db, "reading_completions"); got != 1 {
		t.Fatalf("no automatic result just for same-page saving after restart: %d", got)
	}
	if state, err := database.SetManualBookCompletion(t.Context(), book, true); err != nil || !state.ManualFinished || !state.Finished {
		t.Fatalf("one-page reread remains manually completable: %+v %v", state, err)
	}
	scope(ScopeReading, 0)
	scope(ScopeFinished, 1)
}
