package store

import (
	"context"
	"fmt"
)

// SetBookFavorite sets an explicit favorite state for an existing book.
func (s *Store) SetBookFavorite(ctx context.Context, bookID string, favorite bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM books WHERE id = ?)`, bookID).Scan(&exists); err != nil {
		return fmt.Errorf("store: 检查书籍失败: %w", err)
	}
	if !exists {
		return ErrBookNotFound
	}
	if favorite {
		_, err = tx.ExecContext(ctx, `INSERT INTO book_favorites (book_id) VALUES (?) ON CONFLICT (book_id) DO NOTHING`, bookID)
	} else {
		_, err = tx.ExecContext(ctx, `DELETE FROM book_favorites WHERE book_id = ?`, bookID)
	}
	if err != nil {
		return fmt.Errorf("store: 保存整书收藏失败: %w", err)
	}
	return tx.Commit()
}
