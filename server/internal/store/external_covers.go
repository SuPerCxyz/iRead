package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// SaveExternalCover 在同一事务内替换封面引用与两份 JPEG，避免半写入。
func (s *Store) SaveExternalCover(ctx context.Context, bookID, resourceID, source string, fetchedAt time.Time, replace bool, grid, detail []byte) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `UPDATE book_metadata SET cover_resource_id=?,cover_source=?,metadata_fetched_at=?,updated_at=?
 WHERE book_id=? AND (? OR COALESCE(trim(cover_resource_id),'')='')`, resourceID, source, dbTime(fetchedAt), dbTime(s.nowUTC()), bookID, replace)
	if err != nil {
		return false, err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return false, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO external_covers(book_id,resource_id,grid,detail) VALUES(?,?,?,?)
 ON CONFLICT(book_id) DO UPDATE SET resource_id=excluded.resource_id,grid=excluded.grid,detail=excluded.detail`, bookID, resourceID, grid, detail)
	if err != nil {
		return false, err
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) ExternalCover(ctx context.Context, bookID, resourceID, variant string) ([]byte, error) {
	var data []byte
	err := s.db.QueryRowContext(ctx, `SELECT CASE WHEN ?='grid' THEN grid ELSE detail END FROM external_covers WHERE book_id=? AND resource_id=?`, variant, bookID, resourceID).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return data, err
}

type LegacyCover struct {
	BookID, ResourceID string
	Version            int64
}

func (s *Store) LegacyCovers(ctx context.Context) ([]LegacyCover, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT m.book_id,m.cover_resource_id,b.index_version FROM book_metadata m JOIN books b ON b.id=m.book_id
 WHERE m.cover_source<>'' AND m.cover_resource_id<>'' AND NOT EXISTS(SELECT 1 FROM external_covers WHERE book_id=m.book_id)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []LegacyCover
	for rows.Next() {
		var item LegacyCover
		if err := rows.Scan(&item.BookID, &item.ResourceID, &item.Version); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) PreserveLegacyCover(ctx context.Context, item LegacyCover, grid, detail []byte) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO external_covers(book_id,resource_id,grid,detail)
 SELECT book_id,cover_resource_id,?,? FROM book_metadata WHERE book_id=? AND cover_resource_id=?
 ON CONFLICT(book_id) DO NOTHING`, grid, detail, item.BookID, item.ResourceID)
	return err
}
