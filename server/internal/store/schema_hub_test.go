package store

import (
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestHubSchemaUpgradeAndRedirect(t *testing.T) {
	ctx := t.Context()
	db := rawTestDB(t, filepath.Join(t.TempDir(), "legacy.db"))
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	old := fstest.MapFS{}
	for _, path := range files {
		if path >= "migrations/0036" {
			continue
		}
		script, err := migrationFiles.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		old[path] = &fstest.MapFile{Data: script}
	}
	if err = migrateFS(ctx, db, old); err != nil {
		t.Fatal(err)
	}
	id := strings.Repeat("b", 32)
	insertBook(t, db, id)
	mustExec(t, db, "INSERT INTO content_access_log(action,allowed,created_at) VALUES('translation',1,?)", testTimestamp)
	if err = migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if countRows(t, db, "books") != 1 || countRows(t, db, "content_access_log") != 1 {
		t.Fatal("legacy rows lost")
	}
	s := &Store{db: db}
	p := Publication{Kind: "novel", URL: "https://example.com/novel", Title: "示例", Parts: []Part{{URL: "https://example.com/one", Title: "一"}}}
	key, e := s.SavePublication(ctx, p)
	if e != nil {
		t.Fatal(e)
	}
	list, e := s.Publications(ctx, key)
	if e != nil {
		t.Fatal(e)
	}
	p = list[0]
	if e = s.UpdatePart(ctx, p.FirstID, "read", "1", 1); e != nil {
		t.Fatal(e)
	}
	if e = s.UpdatePart(ctx, p.FirstID, "book", id, 1); e != nil {
		t.Fatal(e)
	}
	mustExec(t, db, "DELETE FROM books WHERE id=?", id)
	p.URL = "https://example.com/new"
	p.Parts = []Part{{URL: "https://example.com/1", Title: "一"}, {URL: "https://example.com/2", Title: "二"}}
	if _, e = s.SavePublication(ctx, p); e != nil {
		t.Fatal(e)
	}
	list, e = s.Publications(ctx, key)
	if e != nil || len(list) != 1 || list[0].Total != 2 || list[0].Unread != 1 || !list[0].Parts[0].Finished {
		t.Fatal(list, e)
	}
	if _, _, e = s.PublicationPart(ctx, p.FirstID); e == nil {
		t.Error("old source should be inactive")
	}
}
