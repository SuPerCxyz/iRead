package store

import (
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestNovelUpgradeAndRollback(t *testing.T) {
	db := rawTestDB(t, filepath.Join(t.TempDir(), "old.db"))
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, file := range files {
		if file >= "migrations/0033" {
			continue
		}
		b, err := migrationFiles.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		before[file] = &fstest.MapFile{Data: b}
	}
	if err := migrateFS(t.Context(), db, before); err != nil {
		t.Fatal(err)
	}
	id := strings.Repeat("a", 32)
	insertBook(t, db, id)
	mustExec(t, db, `INSERT INTO book_files VALUES (?, '旧书.epub', 'epub', 'application/epub+zip', ?, 2048, 'old.epub', ?)`, id, strings.Repeat("1", 64), testTimestamp)
	mustExec(t, db, `INSERT INTO reading_annotations(book_id,file_version,anchor_key,locator_type,locator_payload,rects,quote,highlighted,saved,note,color)
 VALUES(?,?,'one','epub-cfi','{"spineIndex":0}','[]','原文',1,1,'旧笔记','pink')`, id, strings.Repeat("1", 64))
	const migration = "migrations/0033_online_novels.sql"
	body, err := migrationFiles.ReadFile(migration)
	if err != nil {
		t.Fatal(err)
	}
	before[migration] = &fstest.MapFile{Data: append(body, []byte("INSERT INTO missing_table VALUES (1);")...)}
	if err := migrateFS(t.Context(), db, before); err == nil {
		t.Fatal("invalid migration succeeded")
	}
	var cols, versions int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM sqlite_master WHERE name LIKE 'novel%' AND type='table'),max(version) FROM schema_migrations`).Scan(&cols, &versions); err != nil || cols != 0 || versions != 32 {
		t.Fatalf("partial migration %d %d: %v", cols, versions, err)
	}
	if err := migrateFS(t.Context(), db, migrationFiles); err != nil {
		t.Fatal(err)
	}
	var correct int
	if err := db.QueryRow(`SELECT COUNT(*) FROM reading_annotations a INNER JOIN reading_entry_order o ON o.annotation_id=a.id WHERE color='pink' AND a.quote='原文' AND a.note='旧笔记' AND a.saved=1 AND a.highlighted=1`).Scan(&correct); err != nil || correct != 1 {
		t.Fatalf("lost original %v", err)
	}

	ctx := t.Context()
	st := &Store{db: db}
	source := NovelCatalog{Site: "ixdzs8", Title: "灯塔", URL: "https://ixdzs8.com/read/123/", Manual: true, Chapters: []NovelEntry{{Title: "雨", URL: "https://ixdzs8.com/read/123/p1.html", Text: "雨停了。"}}}
	if _, err := st.ImportNovel(ctx, "", source, nil); err != nil {
		t.Fatal(err)
	}
	snapshot := filepath.Join(t.TempDir(), "snapshot.db")
	if err := st.Snapshot(ctx, snapshot); err != nil {
		t.Fatal(err)
	}
	if err := InvalidateRestoredSessions(ctx, snapshot); err != nil {
		t.Fatal(err)
	}
	originals, err := InspectSnapshot(ctx, snapshot)
	if err != nil || len(originals) != 1 || originals[0].ID != id {
		t.Fatal("file inventory changed", err)
	}
	restored := rawTestDB(t, snapshot)
	var text string
	if err := restored.QueryRow("SELECT body FROM novel_text WHERE manual=1").Scan(&text); err != nil || text != "雨停了。" {
		t.Fatal("lost manual content", err)
	}
}
