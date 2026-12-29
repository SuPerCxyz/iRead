package store

import (
	"context"
	"database/sql"
	"errors"
)

var ErrDeviceProgress = errors.New("device position changed")

// DeviceExchange 将已预览的外部记录及本地版本绑定到同一事务。
type DeviceExchange struct {
	Owner, Document, Body, BookID, FileVersion string
	Revision, ResetRevision, IndexVersion      int64
}

func (e DeviceExchange) check(ctx context.Context, tx *sql.Tx) error {
	var ok bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM kosync_progress k JOIN reading_devices d ON k.owner_id=d.id
 JOIN active_books b ON b.id=? JOIN book_files f ON f.book_id=b.id
 WHERE k.owner_id=? AND d.kind='koreader' AND k.document=? AND k.body=?
 AND f.sha256=? AND b.index_version=? AND b.status='ready'
 AND NOT EXISTS(SELECT 1 FROM private_books WHERE book_id=b.id)
 AND (SELECT offline FROM content_privacy WHERE singleton=1)=0
 AND coalesce((SELECT revision FROM reading_progress WHERE book_id=b.id),0)=?
 AND coalesce((SELECT high_revision FROM reading_resets WHERE book_id=b.id),0)=?)`,
		e.BookID, e.Owner, e.Document, e.Body, e.FileVersion, e.IndexVersion, e.Revision, e.ResetRevision).Scan(&ok)
	if err != nil {
		return err
	}
	if !ok {
		return ErrDeviceProgress
	}
	return nil
}

func (s *Store) ResetRevision(ctx context.Context, bookID string) (int64, error) {
	var rev int64
	err := s.db.QueryRowContext(ctx, `SELECT coalesce((SELECT high_revision FROM reading_resets WHERE book_id=?),0)`, bookID).Scan(&rev)
	return rev, err
}

func (s *Store) PushKOProgress(ctx context.Context, e DeviceExchange, updated []byte, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := e.check(ctx, tx); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE kosync_progress SET body=?,updated_at=? WHERE owner_id=? AND document=?`, string(updated), now, e.Owner, e.Document); err != nil {
		return err
	}
	return tx.Commit()
}
