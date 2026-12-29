package store

import (
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestAnnotationColorUpgradeAndRollback(t *testing.T) {
	db := rawTestDB(t, filepath.Join(t.TempDir(), "old.db"))
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, file := range files {
		if file >= "migrations/0032" {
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
	mustExec(t, db, `INSERT INTO reading_annotations(book_id,file_version,anchor_key,locator_type,locator_payload,rects,quote,highlighted,saved,note)
 VALUES(?,?,'one','epub-cfi','{"spineIndex":0}','[]','原文',1,1,'旧笔记')`, id, strings.Repeat("1", 64))
	const migration = "migrations/0032_annotation_color.sql"
	body, err := migrationFiles.ReadFile(migration)
	if err != nil {
		t.Fatal(err)
	}
	before[migration] = &fstest.MapFile{Data: append(body, []byte("INSERT INTO missing_table VALUES (1);")...)}
	if err := migrateFS(t.Context(), db, before); err == nil {
		t.Fatal("invalid migration succeeded")
	}
	var cols, versions int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM pragma_table_info('reading_annotations') WHERE name='color'),max(version) FROM schema_migrations`).Scan(&cols, &versions); err != nil || cols != 0 || versions != 31 {
		t.Fatalf("partial migration %d %d: %v", cols, versions, err)
	}
	if err := migrateFS(t.Context(), db, migrationFiles); err != nil {
		t.Fatal(err)
	}
	var correct int
	if err := db.QueryRow(`SELECT COUNT(*) FROM reading_annotations a INNER JOIN reading_entry_order o ON o.annotation_id=a.id WHERE color='yellow' AND a.quote='原文' AND a.note='旧笔记' AND a.saved=1 AND a.highlighted=1`).Scan(&correct); err != nil || correct != 1 {
		t.Fatalf("lost original %v", err)
	}
	expectExecError(t, db, `UPDATE reading_annotations SET color='invalid'`)
	if err := db.QueryRow("SELECT COUNT(*) FROM pragma_foreign_key_check").Scan(&correct); err != nil || correct != 0 {
		t.Fatal("orphan rows", err)
	}
}
