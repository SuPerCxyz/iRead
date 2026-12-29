package store

import (
	"context"
	"database/sql"
	"errors"
)

type ContentAccess struct {
	BookID    *string `json:"bookId,omitempty"`
	Action    string  `json:"action"`
	Allowed   bool    `json:"allowed"`
	CreatedAt string  `json:"createdAt"`
}

func (s *Store) ContentPrivacy(ctx context.Context, bookID string) (bool, error) {
	var value bool
	if bookID == "" {
		err := s.db.QueryRowContext(ctx, "SELECT offline FROM content_privacy WHERE singleton=1").Scan(&value)
		return value, err
	}
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM private_books WHERE book_id=b.id) FROM books b WHERE id=?`, bookID).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrBookNotFound
	}
	return value, err
}

func (s *Store) SetContentPrivacy(ctx context.Context, bookID string, value bool) error {
	if bookID == "" {
		_, err := s.db.ExecContext(ctx, "UPDATE content_privacy SET offline=? WHERE singleton=1", value)
		return err
	}
	if _, err := s.ContentPrivacy(ctx, bookID); err != nil {
		return err
	}
	if value {
		_, err := s.db.ExecContext(ctx, "INSERT INTO private_books(book_id) VALUES(?) ON CONFLICT DO NOTHING", bookID)
		return err
	}
	_, err := s.db.ExecContext(ctx, "DELETE FROM private_books WHERE book_id=?", bookID)
	return err
}

// AuthorizeContentAccess 只记录权限决策，不记录正文、查询词、URL 或密钥。
// 旧翻译客户端缺少书籍上下文时，若有私密书则不能安全判断选区来源。
func (s *Store) AuthorizeContentAccess(ctx context.Context, bookID, action string) (bool, error) {
	var allowed bool
	err := s.db.QueryRowContext(ctx, `
 INSERT INTO content_access_log(book_id,action,allowed,created_at)
 SELECT nullif(?,''), ?, offline=0 AND NOT EXISTS(SELECT 1 FROM book_trash WHERE book_id=?) AND NOT EXISTS (
  SELECT 1 FROM private_books WHERE ?='' OR book_id=?
 ),? FROM content_privacy WHERE singleton=1
 RETURNING allowed`, bookID, action, bookID, bookID, bookID, formatStoreTime(s.nowUTC())).Scan(&allowed)
	return allowed, err
}

func (s *Store) ContentActivity(ctx context.Context) ([]ContentAccess, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT book_id, action,allowed,created_at FROM content_access_log ORDER BY id DESC LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []ContentAccess{}
	for rows.Next() {
		var item ContentAccess
		if err := rows.Scan(&item.BookID, &item.Action, &item.Allowed, &item.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (s *Store) SiyuanTarget(ctx context.Context) (string, error) {
	var target string
	err := s.db.QueryRowContext(ctx, "SELECT siyuan_target FROM content_privacy WHERE singleton=1").Scan(&target)
	return target, err
}
func (s *Store) SetSiyuanTarget(ctx context.Context, target string) error {
	_, err := s.db.ExecContext(ctx, "UPDATE content_privacy SET siyuan_target=? WHERE singleton=1", target)
	return err
}

// AuthorizeProviderTest 只用于固定测试词，不涉及任何书籍。单本隐私不影响此权限。
func (s *Store) AuthorizeProviderTest(ctx context.Context) (bool, error) {
	var allowed bool
	err := s.db.QueryRowContext(ctx, `INSERT INTO content_access_log(book_id,action,allowed,created_at)
 SELECT NULL,'metadata',offline=0,? FROM content_privacy WHERE singleton=1 RETURNING allowed`, formatStoreTime(s.nowUTC())).Scan(&allowed)
	return allowed, err
}
