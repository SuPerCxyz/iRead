package store

import (
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestSchema0035UpgradeAndReadingLog(t *testing.T) {
	ctx := t.Context()
	db := rawTestDB(t, filepath.Join(t.TempDir(), "legacy.db"))
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	old := fstest.MapFS{}
	for _, file := range files {
		if file >= "migrations/0035" {
			continue
		}
		script, err := migrationFiles.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		old[file] = &fstest.MapFile{Data: script}
	}
	if err := migrateFS(ctx, db, old); err != nil {
		t.Fatal(err)
	}
	book := strings.Repeat("b", 32)
	insertReadingTestBook(t, db, readingTestBook{ID: book, Title: "跨月记录", CreatedAt: testTimestamp, ByteSize: 42})
	base := time.Date(2026, 11, 30, 15, 59, 0, 0, time.UTC)
	for i, v := range [][2]int{{0, 60}, {60, 60}, {120, 8}, {130, 60}, {180, 10}, {190, 20}} {
		start := base.Add(time.Duration(v[0]) * time.Second)
		mustExec(t, db, `INSERT INTO reading_sessions VALUES (?,?,'web',?,?,?,0,?)`, fmt.Sprintf("%032x", i+1), book, formatStoreTime(start), formatStoreTime(start.Add(time.Duration(v[1])*time.Second)), v[1], testTimestamp)
	}
	st := &Store{db: db}
	snapshot := filepath.Join(t.TempDir(), "before.db")
	if err := st.Snapshot(ctx, snapshot); err != nil {
		t.Fatal(err)
	}
	if _, err := InspectSnapshot(ctx, snapshot); err != nil {
		t.Fatal(err)
	}
	const path = "migrations/0035_reading_runs.sql"
	script, err := migrationFiles.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	old[path] = &fstest.MapFile{Data: append(script, []byte("INSERT INTO missing_table VALUES(1);")...)}
	if err := migrateFS(ctx, db, old); err == nil || migrationCount(t, db) != 34 || countRows(t, db, "reading_sessions") != 6 {
		t.Fatal("migration must roll back")
	}
	for _, target := range []*Store{st, {db: rawTestDB(t, snapshot)}} {
		if err := migrate(ctx, target.db); err != nil {
			t.Fatal(err)
		}
		if migrationCount(t, target.db) != expectedMigrationCount(t) || countRows(t, target.db, "reading_sessions") != 6 {
			t.Fatal("raw records lost")
		}
		got, err := target.ListBookReadingLog(ctx, book, LogOptions{Timezone: time.UTC, Order: "oldest"}, nil, 10)
		if err != nil || len(got.Sessions) != 4 || got.Sessions[0].DurationSeconds != 128 || got.Summary.TotalSeconds != 218 {
			t.Fatalf("legacy: %+v %v", got, err)
		}
		for _, entry := range got.Sessions {
			if entry.RunID != nil || entry.StartPage != nil || entry.EndPage != nil {
				t.Fatal("invented legacy data")
			}
		}
	}
}
