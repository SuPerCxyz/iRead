package store

import (
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestSchema0033UpgradeAndRollback(t *testing.T) {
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
	// 直接构造 0033 的历史记录，验证重开和恢复不会依赖已下线的业务代码。
	mustExec(t, db, `BEGIN;
 INSERT INTO novel_sites VALUES('old',0);
 INSERT INTO novels(id,title,author,summary,source_id,updated_at,chapter_id,position)
 VALUES('n','灯塔','作者','','s','2026-01-01','c',0.75);
 INSERT INTO novel_sources(id,novel_id,site,url,title,author,partial,manual,checked_at)
 VALUES('s','n','old','https://example.invalid/','灯塔','作者',0,1,'2026-01-01');
 INSERT INTO novel_chapters VALUES('c','s','https://example.invalid/1','雨',1,0,1);
 INSERT INTO novel_text VALUES('c','雨停了。','hash',1);
 INSERT INTO novel_marks VALUES('m','c','note',0.75,'雨','下雨','yellow',1,'2026-01-01');
 COMMIT;`)
	if err := migrateFS(ctx, db, migrationFiles); err != nil {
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
	if err := restored.QueryRow(`SELECT t.body FROM novel_text t
 JOIN novel_chapters c ON c.id=t.chapter_id
 JOIN novel_sources s ON s.id=c.source_id
 JOIN novels n ON n.id=s.novel_id AND n.chapter_id=c.id AND n.source_id=s.id
 JOIN novel_sites a ON a.site=s.site
 JOIN novel_marks m ON m.chapter_id=c.id
 WHERE t.manual=1 AND a.enabled=0 AND n.position=0.75 AND m.note='下雨'`).Scan(&text); err != nil || text != "雨停了。" {
		t.Fatal("lost manual content", err)
	}
}
