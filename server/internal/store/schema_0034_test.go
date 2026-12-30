package store

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"

	"iread/server/internal/auth"
)

func TestSchema0034UpgradeAndBackup(t *testing.T) {
	ctx := t.Context()
	db := rawTestDB(t, filepath.Join(t.TempDir(), "legacy.db"))
	files, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	old := fstest.MapFS{}
	for _, file := range files {
		if file >= "migrations/0034" {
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
	now := time.Now().UTC()
	id := auth.HashToken("existing")
	mustExec(t, db, `INSERT INTO users VALUES('admin','fixture','argon2id',?,?,?)`, testTimestamp, testTimestamp, testTimestamp)
	mustExec(t, db, `INSERT INTO sessions VALUES(?,'admin',?,?,?,?,?,?,NULL,'')`, id, auth.HashToken("csrf"), testTimestamp, testTimestamp, testTimestamp, formatAuthTime(now.Add(time.Hour)), formatAuthTime(now.Add(time.Hour)))
	mustExec(t, db, `INSERT INTO novel_sites VALUES('old',0)`)
	st := &Store{db: db}
	snapshot := func(version int) {
		t.Helper()
		file := filepath.Join(t.TempDir(), "snapshot.db")
		if err := st.Snapshot(ctx, file); err != nil {
			t.Fatal(err)
		}
		if err := InvalidateRestoredSessions(ctx, file); err != nil {
			t.Fatal(err)
		}
		if _, err := InspectSnapshot(ctx, file); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(file)
		if err != nil || bytes.Contains(raw, []byte("private-display-marker")) || bytes.Contains(raw, []byte("private-blob-marker")) {
			t.Fatal("快照残留资料", err)
		}
		copyDB := rawTestDB(t, file)
		if migrationCount(t, copyDB) != version || countRows(t, copyDB, "sessions") != 0 {
			t.Fatal("备份版本或会话不符")
		}
		if err := migrate(ctx, copyDB); err != nil {
			t.Fatal(err)
		}
		if countRows(t, copyDB, "session_profiles") != 0 || countRows(t, copyDB, "novel_sites") != 1 {
			t.Fatal("恢复副本资料或存量数据不符")
		}
	}
	snapshot(33)
	const filename = "migrations/0034_session_profiles.sql"
	body, err := migrationFiles.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	old[filename] = &fstest.MapFile{Data: append(body, []byte("INSERT INTO missing_table VALUES(1);")...)}
	if err := migrateFS(ctx, db, old); err == nil || tableExists(t, db, "session_profiles") || migrationCount(t, db) != 33 {
		t.Fatal("故障未回滚")
	}
	old[filename] = &fstest.MapFile{Data: body}
	if err := migrateFS(ctx, db, old); err != nil {
		t.Fatal(err)
	}
	if _, found, err := st.GetSession(ctx, id); err != nil || !found || countRows(t, db, "session_profiles") != 0 {
		t.Fatal("旧会话丢失或被猜测身份", err)
	}
	ctxID := auth.HashToken("new")
	if err := st.CreateAuthContext(ctx, AuthContextRecord{ID: ctxID, CSRFHash: auth.HashToken("csrf"), CreatedAt: now, ExpiresAt: now.Add(time.Minute)}); err != nil {
		t.Fatal(err)
	}
	fresh := SessionRecord{ID: auth.HashToken("next"), UserID: "admin", CSRFHash: auth.HashToken("new-csrf"), CreatedAt: now, LastSeenAt: now, CSRFExpiresAt: now.Add(time.Minute), IdleExpiresAt: now.Add(time.Hour), AbsoluteExpiresAt: now.Add(2 * time.Hour)}
	profile := SessionProfile{Name: "private-display-marker", Avatar: bytes.Repeat([]byte("private-blob-marker"), 3000)}
	if err := st.CreateOIDCSession(ctx, fresh, ctxID, profile); err != nil {
		t.Fatal(err)
	}
	snapshot(34)
	saved, err := st.GetSessionProfile(ctx, fresh.ID, now, true)
	if err != nil || saved.Name != profile.Name || !bytes.Equal(saved.Avatar, profile.Avatar) || countRows(t, db, "sessions") != 2 {
		t.Fatal("备份改变原会话", err)
	}
	if err := st.RevokeSession(ctx, fresh.ID, now); err != nil || countRows(t, db, "session_profiles") != 0 {
		t.Fatal("撤销未清理", err)
	}
}

func TestSessionProfileExpiry(t *testing.T) {
	ctx := t.Context()
	st := openTestStore(t, t.TempDir())
	now := time.Now().UTC()
	first := SessionRecord{ID: auth.HashToken("a"), UserID: "admin", CSRFHash: auth.HashToken("csrf"), CreatedAt: now, LastSeenAt: now, CSRFExpiresAt: now.Add(time.Minute), IdleExpiresAt: now.Add(time.Hour), AbsoluteExpiresAt: now.Add(2 * time.Hour)}
	if ok, err := st.CreateAdminSession(ctx, "fixture", now, first, ""); err != nil || !ok {
		t.Fatal(err)
	}
	other := first
	other.ID = auth.HashToken("b")
	other.IdleExpiresAt, other.AbsoluteExpiresAt = first.AbsoluteExpiresAt, first.IdleExpiresAt
	if err := st.CreateSession(ctx, other, "", ""); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{first.ID, other.ID} {
		if p, err := st.GetSessionProfile(ctx, id, now, false); err != nil || p.Method != "password" {
			t.Fatal("缺少密码登录方式", err)
		}
		if p, err := st.GetSessionProfile(ctx, id, first.IdleExpiresAt, false); err != nil || p.Method != "" {
			t.Fatal("过期资料可读", err)
		}
	}
	if err := st.DeleteExpiredSessionProfiles(ctx, first.IdleExpiresAt, first.ID); err != nil || countRows(t, st.db, "session_profiles") != 1 {
		t.Fatal("单会话清理失败", err)
	}
	if err := st.DeleteExpiredSessionProfiles(ctx, first.IdleExpiresAt, ""); err != nil || countRows(t, st.db, "session_profiles") != 0 {
		t.Fatal("定期清理失败", err)
	}
}
