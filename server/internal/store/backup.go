package store

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"net/url"
	"path/filepath"
)

// Snapshot 在新路径生成独立数据库，不拷贝运行中的 WAL。
func (s *Store) Snapshot(ctx context.Context, destination string) error {
	_, err := s.db.ExecContext(ctx, "VACUUM INTO ?", destination)
	return err
}

type BackupBook struct {
	ID     string `json:"id"`
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Bytes  int64  `json:"bytes"`
}

func InspectSnapshot(ctx context.Context, file string) ([]BackupBook, error) {
	dsn := url.URL{Scheme: "file", Path: filepath.ToSlash(file), RawQuery: "mode=ro&immutable=1"}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	defer db.Close()
	versions, err := fs.Glob(migrationFiles, "migrations/*.sql")
	if err != nil {
		return nil, err
	}
	var count, first, latest int
	if err := db.QueryRowContext(ctx, "SELECT count(*),min(version),max(version) FROM schema_migrations").Scan(&count, &first, &latest); err != nil || first != 1 || count != latest || latest < 15 || latest > len(versions) {
		return nil, errors.New("备份数据库版本不兼容")
	}
	var check string
	if err := db.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&check); err != nil || check != "ok" {
		return nil, errors.New("数据库完整性检查失败")
	}
	var invalid int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM pragma_foreign_key_check").Scan(&invalid); err != nil || invalid != 0 {
		return nil, errors.New("数据库关联检查失败")
	}
	rows, err := db.QueryContext(ctx, `SELECT b.id, f.storage_rel_path, f.sha256, f.byte_size
 FROM books b LEFT JOIN book_files f ON b.id=f.book_id ORDER BY b.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []BackupBook{}
	for rows.Next() {
		var book BackupBook
		if err := rows.Scan(&book.ID, &book.Path, &book.SHA256, &book.Bytes); err != nil {
			return nil, err
		}
		items = append(items, book)
	}
	return items, rows.Err()
}

// InvalidateRestoredSessions 仅用于新建快照与恢复副本，禁止使备份时仍有效的旧设备重新登录。
func InvalidateRestoredSessions(ctx context.Context, file string) error {
	dsn := url.URL{Scheme: "file", Path: filepath.ToSlash(file), RawQuery: "mode=rw&_pragma=foreign_keys(1)&_pragma=secure_delete(1)"}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return err
	}
	defer db.Close()
	if _, err = db.ExecContext(ctx, "PRAGMA journal_mode=DELETE"); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "DELETE FROM sessions; DELETE FROM auth_contexts;"); err != nil {
		return err
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='reading_devices')").Scan(&exists); err != nil {
		return err
	}
	if exists {
		if _, err := tx.ExecContext(ctx, "DELETE FROM reading_devices"); err != nil {
			return err
		}
	}
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM pragma_table_info('content_privacy') WHERE name='siyuan_target')").Scan(&exists); err != nil {
		return err
	}
	if exists {
		if _, err := tx.ExecContext(ctx, "UPDATE content_privacy SET siyuan_target=''"); err != nil {
			return err
		}
	}
	var invalid int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM pragma_foreign_key_check").Scan(&invalid); err != nil || invalid != 0 {
		return errors.New("恢复数据关联检查失败")
	}
	return tx.Commit()
}
